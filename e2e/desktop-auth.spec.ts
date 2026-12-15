import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { browserCallback, deliverDesktopCallback, desktopAuthFixture, launchLocked } from "./desktop-auth-fixture";

test("桌面端未登录时禁止访问，浏览器回跳支持冷启动，退出和服务端撤销会锁回登录页", async () => {
  test.setTimeout(120_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-browser-login-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const launch = (callback?: string) => launchLocked({
    args: [".", "--user-data-dir=" + profile, "--disable-gpu", ...(callback ? [callback] : [])], env,
  });
  let app: ElectronApplication | undefined;
  try {
    const service = await desktopAuthFixture();
    const previous = service.used();
    app = await launch();
    let page = await app.firstWindow();
    await expect(page.getByRole("heading", { name: "登录 Steplume" })).toBeVisible({ timeout: 40_000 });
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await expect(page.locator(".app-body")).toHaveCount(0);
    await expect(page.evaluate(() => window.desk.state())).rejects.toThrow(/请先登录/);
    await expect(page.evaluate(() => window.desk.submitTask({
      requestId: crypto.randomUUID(), prompt: "未登录任务", mode: "ask", bases: [],
    }))).rejects.toThrow(/请先登录/);

    const callback = await browserCallback(app, page);
    const mismatched = new URL(callback);
    mismatched.searchParams.set("state", "w".repeat(43));
    await deliverDesktopCallback(app, mismatched.href);
    await expect(page.getByText(/请在浏览器完成登录/)).toBeVisible();
    expect(service.used()).toBe(previous);

    await app.close();
    app = await launch(callback);
    page = await app.firstWindow();
    await expect(page.locator(".app-body")).toBeVisible({ timeout: 40_000 });
    expect(service.used()).toBe(previous + 1);
    await deliverDesktopCallback(app, callback);
    expect(service.used()).toBe(previous + 1);
    await page.getByRole("button", { name: /测试用户/ }).click();
    await page.getByRole("menuitem", { name: "设置", exact: true }).click();
    await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "连接", exact: true }).click();
    await expect(page.getByText("模型连接", { exact: true })).toBeVisible();
    await expect(page.locator(".settings-page input[autocomplete=username], .settings-page input[autocomplete=current-password]")).toHaveCount(0);
    await page.getByRole("button", { name: "返回应用" }).click();
    await page.getByRole("button", { name: /测试用户/ }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await expect(page.getByRole("heading", { name: "登录 Steplume" })).toBeVisible();
    await expect(page.evaluate(() => window.desk.state())).rejects.toThrow(/请先登录/);

    await deliverDesktopCallback(app, await browserCallback(app, page));
    await expect(page.locator(".app-body")).toBeVisible({ timeout: 40_000 });
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await expect(page.locator(".app-body")).toBeVisible({ timeout: 40_000 });
    service.revokeAll();
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await expect(page.getByRole("heading", { name: "登录 Steplume" })).toBeVisible({ timeout: 40_000 });
    await expect(page.evaluate(() => window.desk.state())).rejects.toThrow(/请先登录/);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
