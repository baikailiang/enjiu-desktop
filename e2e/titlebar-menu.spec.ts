import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";

test("主窗口标题栏左上角提供编辑、帮助、关于菜单", async () => {
  test.setTimeout(60_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-titlebar-menu-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    const chrome = await page.evaluate(() => {
      const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
      const titlebar = style(".app-titlebar");
      const sidebar = style(".shell-sidebar");
      const body = style(".app-body");
      const content = style(".shell-content");
      return {
        titlebarBg: titlebar.backgroundColor,
        sidebarBg: sidebar.backgroundColor,
        bodyBg: body.backgroundColor,
        contentRadius: content.borderTopLeftRadius,
        bodyBorderTop: body.borderTopWidth,
        sidebarBorderRight: sidebar.borderRightWidth,
      };
    });
    expect(chrome.titlebarBg).toBe("rgb(245, 245, 245)");
    expect(chrome.sidebarBg).toBe(chrome.titlebarBg);
    expect(chrome.bodyBg).toBe(chrome.titlebarBg);
    expect(chrome.contentRadius).toBe("16px");
    expect(chrome.bodyBorderTop).toBe("0px");
    expect(chrome.sidebarBorderRight).toBe("0px");
    const titlebar = page.locator(".app-titlebar");
    const menus = titlebar.locator(".app-titlebar-menus button");
    await expect(menus).toHaveText(["编辑", "帮助", "关于"]);
    const titlebarBox = await titlebar.boundingBox();
    const menuBox = await titlebar.locator(".app-titlebar-menus").boundingBox();
    const buttonBoxes = await menus.evaluateAll(items => items.map(item => {
      const rect = item.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }));
    expect(titlebarBox).toBeTruthy();
    expect(menuBox).toBeTruthy();
    expect(titlebarBox!.height).toBe(40);
    expect(menuBox!.x - titlebarBox!.x).toBeLessThanOrEqual(14);
    expect(menuBox!.y - titlebarBox!.y).toBeLessThan(14);
    for (const box of buttonBoxes) {
      expect(box.y).toBeGreaterThanOrEqual(titlebarBox!.y);
      expect(box.y + box.height).toBeLessThanOrEqual(titlebarBox!.y + 40);
    }
    const width = await page.evaluate(() => window.innerWidth);
    expect(buttonBoxes.at(-1)!.x + buttonBoxes.at(-1)!.width).toBeLessThan(width - 120);

    await app.evaluate(({ Menu }) => {
      const original = Menu.prototype.popup;
      Reflect.set(globalThis, "__titlebarNativeMenu", original);
      Menu.prototype.popup = function (options: { x?: number; y?: number; window?: unknown }) {
        const items = (this as unknown as { items?: Array<{ label?: string }> }).items ?? [];
        Reflect.set(globalThis, "__titlebarLastMenuInstance", this);
        Reflect.set(globalThis, "__titlebarLastMenu", {
          labels: items.map(item => item.label).filter(Boolean),
          x: options.x,
          y: options.y,
          hasWindow: Boolean(options.window),
        });
      };
    });
    await menus.filter({ hasText: "编辑" }).click();
    await expect.poll(() => app!.evaluate(() => Reflect.get(globalThis, "__titlebarLastMenu"))).toEqual({
      labels: ["撤销", "重做", "剪切", "复制", "粘贴", "全选"],
      x: buttonBoxes[0].x,
      y: Math.round(buttonBoxes[0].y + buttonBoxes[0].height + 4),
      hasWindow: true,
    });
    await app.evaluate(({ shell }) => {
      shell.openExternal = async (url: string) => {
        Reflect.set(globalThis, "__titlebarHelpUrl", url);
      };
    });
    await menus.filter({ hasText: "帮助" }).click();
    await expect.poll(() => app!.evaluate(() => Reflect.get(globalThis, "__titlebarLastMenu"))).toEqual({
      labels: ["帮助助手"],
      x: buttonBoxes[1].x,
      y: Math.round(buttonBoxes[1].y + buttonBoxes[1].height + 4),
      hasWindow: true,
    });
    await app.evaluate(() => {
      const menu = Reflect.get(globalThis, "__titlebarLastMenuInstance") as
        { items?: Array<{ label?: string; click?: (...args: unknown[]) => void }> };
      menu.items?.find(item => item.label === "帮助助手")?.click?.();
    });
    await expect.poll(() => app!.evaluate(() => Reflect.get(globalThis, "__titlebarHelpUrl")))
      .toBe("https://www.longrace.cn/mind/help");

    const appVersion = await app.evaluate(({ app: electronApp }) => electronApp.getVersion());
    await menus.filter({ hasText: "关于" }).click();
    await expect.poll(() => app!.evaluate(() => Reflect.get(globalThis, "__titlebarLastMenu"))).toEqual({
      labels: ["检查更新", "版本号 v" + appVersion],
      x: buttonBoxes[2].x,
      y: Math.round(buttonBoxes[2].y + buttonBoxes[2].height + 4),
      hasWindow: true,
    });
    await app.evaluate(() => {
      const menu = Reflect.get(globalThis, "__titlebarLastMenuInstance") as
        { items?: Array<{ label?: string; click?: (...args: unknown[]) => void }> };
      menu.items?.find(item => item.label === "检查更新")?.click?.();
    });
    await expect(page.getByRole("dialog", { name: "软件更新" })).toBeVisible();
    await expect(page.getByText("当前版本 v" + appVersion)).toBeVisible();
    await page.getByRole("dialog", { name: "软件更新" }).getByRole("button", { name: "关闭", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "软件更新" })).toHaveCount(0);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
