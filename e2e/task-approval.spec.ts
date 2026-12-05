import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

test("选择完全访问时确认，取消保留草稿，发送时不再询问", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-entry-approval-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const executablePath = process.env.STEPLUME_APPROVAL_TEST_EXE;
  const app = await electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : ["."]), "--user-data-dir=" + profile, "--disable-gpu"],
    env,
  });
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 800, height: 560 });
    const entry = page.locator(".entry");
    const button = entry.getByRole("button", { name: /^操作审批/ });
    await expect(button).toHaveCount(0);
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
    await expect(fullAccessDialog).toContainText("提示注入风险");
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
    await page.evaluate(() => window.desk.configure({
      provider: "custom", model: "fixture", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1:1/v1" } },
    }));

    await selectFullAccess();
    await expect(fullAccessDialog).toBeVisible();
    await fullAccessDialog.getByRole("button", { name: "允许完全访问" }).click();
    await expect(fullAccessDialog).toHaveCount(0);
    await expect(button).toHaveText("完全访问");
    expect(await page.evaluate(async () => (await window.desk.state()).runs)).toHaveLength(0);
    await entry.getByRole("button", { name: "开始工作" }).click();
    const task = () => page.evaluate(async () => (await window.desk.state()).runs.find(run => run.prompt === "处理验收示例"));
    await expect.poll(async () => (await task())?.approvalMode).toBe("full");
    await page.evaluate(async id => { if (id) await window.desk.cancel(id); }, (await task())?.id);
  } finally {
    await app.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
});
