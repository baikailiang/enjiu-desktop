import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";

test("侧栏切换任务和聊天时布局独立，缩放和调整窗口保留当前草稿", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-entry-layout-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({
      args: [".", "--user-data-dir=" + profile, "--disable-gpu"],
      env,
    });
    const page = await app.firstWindow();
    const entry = page.locator(".entry");
    const editor = entry.getByRole("textbox");
    const nav = page.getByRole("navigation", { name: "主导航" });
    const draft = "调整窗口时保留这段内容";
    await expect(entry.locator(".task-example")).toHaveCount(3);
    await editor.fill(draft);

    // 在相同的 CSS 视口下改变实际缩放，覆盖边框按设备像素取整的情况。
    const cdp = await page.context().newCDPSession(page);
    for (const [width, height, zoom] of [[800, 560, 0.9], [800, 560, 1.25], [1600, 1000, 1]]) {
      await app.evaluate(({ BrowserWindow }, factor) => {
        BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor);
      }, zoom);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: Math.round(width * zoom), height: Math.round(height * zoom), deviceScaleFactor: 1, mobile: false,
      });
      await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
      await expect(editor).toHaveText(draft);
      const layout = await entry.evaluate(async root => {
        await document.fonts.ready;
        await root.querySelector<HTMLImageElement>(".task-hero-art")!.decode();
        await Promise.all(root.closest(".app-body")!.getAnimations().map(animation => animation.finished));
        const buttons = Array.from(root.querySelectorAll(".task-category"), el => el.getBoundingClientRect());
        const art = root.querySelector(".task-hero-art")!.getBoundingClientRect();
        const card = root.querySelector(".docard")!.getBoundingClientRect();
        const chips = Array.from(root.querySelectorAll(".task-example"), el => el.getBoundingClientRect());
        return {
          rows: buttons.map(button => Math.round(button.top - buttons[0].top)),
          clearOfPet: buttons.every(button => button.right <= art.left),
          right: card.right - art.right,
          gap: chips[0].top - card.bottom,
          overflow: Math.max(root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight),
          lastBottom: chips[2].bottom,
        };
      });
      expect(layout.rows).toEqual(width === 800 ? [0, 0, 0, 41, 41] : [0, 0, 0, 0, 0]);
      expect(layout.clearOfPet).toBe(true);
      expect(Math.abs(layout.right - (width === 800 ? 12 : 39))).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.gap - (width === 800 ? 53 : 79))).toBeLessThanOrEqual(1);
      expect(layout.overflow).toBeLessThanOrEqual(1);
      expect(layout.lastBottom).toBeLessThanOrEqual(height);
    }

    await page.locator(".account-card").click();
    const accountMenu = page.getByRole("menu", { name: "用户菜单" });
    await expect(accountMenu).toBeVisible();
    await expect(accountMenu.getByRole("menuitemcheckbox", { name: /深色模式|浅色模式/ })).toHaveCount(0);
    await expect(accountMenu.getByText(/深色模式|浅色模式/)).toHaveCount(0);
    await expect(accountMenu.getByRole("menuitem", { name: /设置/ })).toBeVisible();
    await expect(accountMenu.getByRole("menuitem", { name: "切换账号" })).toHaveCount(0);
    await expect(accountMenu.getByRole("menuitem", { name: "退出登录" })).toBeVisible();
    await page.locator(".account-backdrop").click();
    await expect(editor).toHaveText(draft);
    await nav.getByRole("button", { name: "新建聊天", exact: true }).click();
    await expect(entry.locator('.task-composer[data-mode="ask"]')).toBeVisible();
    await expect(entry.locator(".task-hero-art, .task-examples")).toHaveCount(0);
    await expect(editor).toBeEmpty();
    const chatLayout = await entry.evaluate(root => {
      const area = root.getBoundingClientRect();
      const content = root.querySelector(".entry-core")!.getBoundingClientRect();
      return {
        offset: (content.left - area.left) - (area.right - content.right),
        width: content.width,
        top: content.top - area.top,
      };
    });
    expect(Math.abs(chatLayout.offset)).toBeLessThanOrEqual(1);
    expect(chatLayout.width).toBeLessThanOrEqual(790);
    expect(chatLayout.top).toBeGreaterThan(0);

    await nav.getByRole("button", { name: "新建任务", exact: true }).click();
    await expect(entry.locator(".task-hero-art")).toBeVisible();
    await expect(entry.locator(".task-example")).toHaveCount(3);
    await entry.getByRole("button", { name: "备课设计" }).click();
    await expect(editor).toHaveText("帮我根据课程标准生成一份教学设计");
    await entry.locator(".task-example").last().click();
    await expect(editor).toHaveText("检查培养方案的学时安排");
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
