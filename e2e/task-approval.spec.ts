import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";

test("审批档位按会话保留，切换会话和重启后按各自的选择提交", async () => {
  test.setTimeout(150_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-entry-approval-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const executablePath = process.env.STEPLUME_APPROVAL_TEST_EXE;
  const launch = () => electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : ["."]), "--user-data-dir=" + profile, "--disable-gpu"],
    env,
  });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 800, height: 560 });
    const entry = page.locator(".entry");
    const button = entry.getByRole("button", { name: /^操作审批/ });
    await expect(button).toHaveText("每次询问");
    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    await expect(button).toHaveText("每次询问");
    await button.click();
    const menu = page.getByRole("menu", { name: "操作审批" });
    await expect(menu.getByRole("menuitemradio")).toHaveCount(3);

    const box = await menu.boundingBox();
    const trigger = await button.boundingBox();
    expect(box).not.toBeNull();
    expect(trigger).not.toBeNull();
    expect(box!.y + box!.height).toBeLessThan(trigger!.y);
    expect(box!.x + box!.width).toBeLessThanOrEqual(800);

    await menu.getByRole("menuitemradio", { name: /自动审批/ }).click();
    await expect(button).toHaveText("自动审批");
    await expect(button).toBeFocused();
    await button.press("ArrowDown");
    await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(/自动审批/);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(button).toBeFocused();

    const editor = entry.getByRole("textbox");
    await editor.fill("处理验收示例");
    const selectFullAccess = async () => {
      await button.click();
      await menu.getByRole("menuitemradio", { name: /完全访问/ }).click();
    };
    const fullAccessDialog = page.locator("dialog.full-access-dialog");
    await selectFullAccess();
    await expect(fullAccessDialog).toBeVisible();
    await expect(fullAccessDialog).toContainText("允许完全访问？");
    await expect(fullAccessDialog).toContainText("文件和文件夹");
    await expect(fullAccessDialog).toContainText("终端命令");
    await expect(fullAccessDialog).toContainText("互联网和已连接的应用");
    await expect(fullAccessDialog).toContainText("直接终端命令只保留调用记录");
    await expect(fullAccessDialog).not.toContainText("Windows 用户权限");
    await expect(fullAccessDialog).not.toContainText("24 小时");
    await fullAccessDialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(fullAccessDialog).toHaveCount(0);
    await expect(button).toHaveText("自动审批");
    await expect(editor).toHaveText("处理验收示例");
    expect(await page.evaluate(async () => (await window.desk.state()).runs)).toHaveLength(0);
    await expect(page.evaluate(() => window.desk.submitTask({
      requestId: crypto.randomUUID(), mode: "do", approvalMode: "full", prompt: "未经确认", bases: [],
    }))).rejects.toThrow(/重新选择「完全访问」/);

    await selectFullAccess();
    await fullAccessDialog.getByRole("button", { name: "允许完全访问" }).click();
    await expect(button).toHaveText("完全访问");
    await entry.getByRole("button", { name: "开始工作" }).click();
    await expect(page.getByRole("alert")).toContainText("尚未配置模型 API Key");
    await expect(button).toHaveText("完全访问");
    await expect(editor).toHaveText("处理验收示例");

    await page.evaluate(() => window.desk.configure({
      provider: "custom", model: "fixture", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1:1/v1" } },
    }));
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("classifyCapabilityIntent");
      ipcMain.handle("classifyCapabilityIntent", () => new Promise(resolve => {
        Reflect.set(globalThis, "finishApprovalClassification", () => resolve({ action: "normal", confidence: 1 }));
      }));
    });
    async function finishClassification(expected: string) {
      await expect.poll(() => app.evaluate(() => typeof Reflect.get(globalThis, "finishApprovalClassification"))).toBe("function");
      const shown = page.locator(".session .task-approval-trigger");
      await expect(shown).toHaveText(expected);
      await expect(shown).toBeDisabled();
      await app.evaluate(() => {
        Reflect.get(globalThis, "finishApprovalClassification")();
        Reflect.deleteProperty(globalThis, "finishApprovalClassification");
      });
    }

    // 档位已确认过：再次发送直接签发本轮授权，不再弹确认框。
    await entry.getByRole("button", { name: "开始工作" }).click();
    await finishClassification("完全访问");
    const task = (prompt: string) => page.evaluate(async message =>
      (await window.desk.state()).runs.find(run => run.prompt === message), prompt);
    async function checkRun(prompt: string, approvalMode: "full" | "auto" | "always") {
      await expect.poll(async () => (await task(prompt))?.approvalMode).toBe(approvalMode);
      await page.evaluate(async id => { if (id) await window.desk.cancel(id); }, (await task(prompt))?.id);
    }
    await checkRun("处理验收示例", "full");
    await expect(fullAccessDialog).toHaveCount(0);
    await expect(page.locator(".session .task-approval-trigger")).toHaveText("完全访问");
    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    await expect(button).toHaveText("每次询问");
    await button.click();
    await menu.getByRole("menuitemradio", { name: /自动审批/ }).click();
    await editor.fill("处理另一份材料");
    await entry.getByRole("button", { name: "开始工作" }).click();
    await finishClassification("自动审批");
    await checkRun("处理另一份材料", "auto");
    await expect(fullAccessDialog).toHaveCount(0);

    const follow = page.locator(".session .task-composer");
    const sessionApproval = follow.locator(".task-approval-trigger");
    await page.locator(".recent-list").getByText("处理验收示例", { exact: true }).click();
    await expect(sessionApproval).toHaveText("完全访问");
    await follow.getByRole("textbox").fill("补充核对第一份材料");
    await follow.getByRole("button", { name: "开始工作", exact: true }).click();
    await finishClassification("完全访问");
    await checkRun("补充核对第一份材料", "full");
    await expect(fullAccessDialog).toHaveCount(0);

    await page.locator(".recent-list").getByText("处理另一份材料", { exact: true }).click();
    await expect(sessionApproval).toHaveText("自动审批");
    await expect(sessionApproval).toBeEnabled();
    await sessionApproval.click();
    await menu.getByRole("menuitemradio", { name: /每次询问/ }).click();
    await follow.getByRole("textbox").fill("补充核对第二份材料");
    await follow.getByRole("button", { name: "开始工作", exact: true }).click();
    await finishClassification("每次询问");
    await checkRun("补充核对第二份材料", "always");

    // 最新选择会持久化，即使用户切换档位后暂时没有发送新消息。
    await expect(sessionApproval).toBeEnabled();
    await sessionApproval.click();
    await menu.getByRole("menuitemradio", { name: /自动审批/ }).click();
    await expect(sessionApproval).toHaveText("自动审批");
    await page.evaluate(() => localStorage.setItem("steplume-task-approval-mode", "full"));
    await app.close();
    app = await launch();
    const reopened = await app.firstWindow();
    await reopened.getByRole("button", { name: "新建任务", exact: true }).click();
    const reopenedButton = reopened.locator(".entry .task-approval-trigger");
    await expect(reopenedButton).toHaveText("每次询问");
    await expect(reopened.evaluate(() => window.desk.submitTask({
      requestId: crypto.randomUUID(), mode: "do", approvalMode: "full", prompt: "重启后未经确认", bases: [],
    }))).rejects.toThrow(/重新选择「完全访问」/);
    await reopened.locator(".recent-list").getByText("处理验收示例", { exact: true }).click();
    await expect(reopened.locator(".session .task-approval-trigger")).toHaveText("完全访问");
    await reopened.locator(".recent-list").getByText("处理另一份材料", { exact: true }).click();
    await expect(reopened.locator(".session .task-approval-trigger")).toHaveText("自动审批");
    expect(await reopened.evaluate(async () => (await window.desk.state()).runs
      .find(run => run.prompt === "补充核对第二份材料")?.approvalMode)).toBe("always");
  } finally {
    await app.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
});
