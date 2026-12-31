import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";

test("learned memory page: no desc/note, persona visible, pagination works", async () => {
  test.setTimeout(180_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-memory-page-"));
  let app: ElectronApplication | undefined;
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await app.evaluate(({ ipcMain }) => {
      const items = Array.from({ length: 23 }, (_, index) => ({
        id: "m" + (index + 1),
        text: "记忆内容 " + (index + 1),
        createdAt: "2026-12-" + String((index % 28) + 1).padStart(2, "0"),
        source: "自动提取",
      }));
      ipcMain.removeHandler("learnedMemory");
      ipcMain.handle("learnedMemory", (_event: unknown, _projectId?: string, pageArg?: number) => {
        const p = typeof pageArg === "number" && pageArg >= 0 ? pageArg : 0;
        return {
          status: "ready",
          items: items.slice(p * 10, p * 10 + 10),
          total: items.length,
          page: p,
          pageSize: 10,
          persona: "# 用户画像\n\n- 偏好中文输出\n- 导出默认使用 Word",
          scenes: [{ path: "工作-教研协作.md", summary: "教研协作场景摘要" }],
        };
      });
    });
    await page.getByRole("button", { name: /测试用户/ }).click();
    await page.getByRole("menuitem", { name: "设置", exact: true }).click();
    await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "记忆", exact: true }).click();
    await expect(page.locator(".memory-page")).toBeVisible();
    await expect(page.locator(".memory-subhead")).toBeVisible({ timeout: 10_000 });

    await expect(page.getByText("从已完成的对话中整理个人偏好和项目经验")).toHaveCount(0);
    await expect(page.getByText("旧的场景与画像已暂停使用")).toHaveCount(0);
    await expect(page.locator(".memory-subhead em")).toHaveText("23 条");
    await expect(page.locator(".memory-row")).toHaveCount(10);
    await expect(page.locator(".memory-page-info")).toHaveText("第 1 / 3 页");
    await expect(page.getByRole("button", { name: "上一页" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "下一页" })).toBeEnabled();

    // 长期画像 / 场景恢复展示
    const persona = page.locator(".memory-details", { hasText: "长期画像" });
    await expect(persona).toBeVisible();
    await persona.locator("summary").click();
    await expect(persona.getByText("偏好中文输出")).toBeVisible();
    const scenes = page.locator(".memory-details", { hasText: "已整理的场景" });
    await scenes.locator("summary").click();
    await expect(scenes.getByText("教研协作场景摘要")).toBeVisible();

    // 分页交互
    await page.getByRole("button", { name: "下一页" }).click();
    await expect(page.locator(".memory-page-info")).toHaveText("第 2 / 3 页");
    await expect(page.locator(".memory-row").first()).toContainText("记忆内容 11");
    await expect(page.locator(".memory-row")).toHaveCount(10);
    await page.getByRole("button", { name: "下一页" }).click();
    await expect(page.locator(".memory-page-info")).toHaveText("第 3 / 3 页");
    await expect(page.locator(".memory-row")).toHaveCount(3);
    await expect(page.locator(".memory-row").last()).toContainText("记忆内容 23");
    await expect(page.getByRole("button", { name: "下一页" })).toBeDisabled();
    await page.getByRole("button", { name: "上一页" }).click();
    await expect(page.locator(".memory-page-info")).toHaveText("第 2 / 3 页");

    const metrics = await page.evaluate(() => {
      const head = document.querySelector(".settings-tab-memory, .memory-part + .memory-part .memory-part-head") as HTMLElement | null;
      const desc = document.querySelector(".memory-part-desc") as HTMLElement | null;
      const pager = document.querySelector(".memory-pagination") as HTMLElement | null;
      const info = document.querySelector(".memory-page-info") as HTMLElement | null;
      const btn = document.querySelector(".memory-pagination .settings-action-btn") as HTMLElement | null;
      return {
        descCount: document.querySelectorAll(".memory-part-desc").length,
        noteCount: document.querySelectorAll(".memory-desc, .settings-note").length,
        headBox: head ? getComputedStyle(head).marginBottom : null,
        pagerVisible: !!pager,
        infoFont: info ? getComputedStyle(info).fontSize + "/" + getComputedStyle(info).color : null,
        btnH: btn ? Math.round(btn.getBoundingClientRect().height) : null,
      };
    });
    console.log("MEMORY_PAGE " + JSON.stringify(metrics));
    await page.screenshot({ path: "C:/Users/w/AppData/Local/Temp/memory-page-after.png" });
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
