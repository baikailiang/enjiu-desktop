import { createPrivateKey, sign } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { browserCallback, deliverDesktopCallback, desktopAuthFixture, launchLocked } from "./desktop-auth-fixture";

const DEV_PRIVATE_KEY = "MC4CAQAwBQYDK2VwBCIEIPGD+HftpJZVVmjKZPl+ohgHP1YeTptQSgZBttSPO1UU";

function canonical(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return "{" + Object.keys(obj).filter(key => obj[key] !== undefined).sort()
      .map(key => JSON.stringify(key) + ":" + canonical(obj[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function signedSchoolConfig(serviceBaseUrl: string) {
  const payload = {
    format: "steplume-school-config-1",
    schoolName: "青松实验学校",
    tenantCode: "tenant-reload-test",
    serviceBaseUrl,
    updateUrl: serviceBaseUrl + "/steplume/updates",
    updateChannel: "tenant-reload-test",
    configVersion: 1,
    issuedAt: "2026-12-16T10:00:00Z",
  };
  const key = createPrivateKey({ key: Buffer.from(DEV_PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" });
  const value = sign(null, Buffer.from(canonical(payload), "utf8"), key).toString("base64url");
  return { payload, signature: { alg: "Ed25519", value } };
}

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
    await expect(page.getByText(/请在浏览器完成登录/)).toBeVisible();
    await expect(page.getByText(/登录请求 5 分钟内有效/)).toBeVisible();
    await expect(page.getByRole("button", { name: "检查登录状态" })).toHaveCount(0);
    const mismatched = new URL(callback);
    mismatched.searchParams.set("state", "w".repeat(43));
    await deliverDesktopCallback(app, mismatched.href);
    await expect(page.getByRole("alert")).toContainText(/登录回调与当前请求不匹配/);
    await expect(page.getByText(/请在浏览器完成登录/)).toBeVisible();
    expect(service.used()).toBe(previous);

    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByRole("heading", { name: "登录 Steplume" })).toBeVisible();
    const nextCallback = await browserCallback(app, page);
    await expect(page.getByText(/请在浏览器完成登录/)).toBeVisible();

    await app.close();
    app = await launch(nextCallback);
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
    await expect(page.getByRole("alert")).toContainText(/账号登录已失效/);
    await expect(page.getByRole("button", { name: "检查登录状态" })).toHaveCount(0);
    await expect(page.evaluate(() => window.desk.state())).rejects.toThrow(/请先登录/);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("学校配置无效时展示错误页，修复文件后可在应用内重新读取配置", async () => {
  test.setTimeout(120_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-config-reload-"));
  const configDir = await mkdtemp(join(tmpdir(), "steplume-config-file-"));
  const configPath = join(configDir, "school-config.json");
  const service = await desktopAuthFixture();
  const origin = new URL(service.launchEnv.STEPLUME_LOGIN_WEB_URL).origin;
  await writeFile(configPath, "{ invalid json");
  const env = { ...process.env, STEPLUME_SCHOOL_CONFIG_PATH: configPath };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: ElectronApplication | undefined;
  try {
    app = await launchLocked({
      args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env,
    });
    const page = await app.firstWindow();
    await expect(page.getByRole("heading", { name: "登录配置不可用" })).toBeVisible({ timeout: 40_000 });
    await expect(page.getByRole("alert")).toContainText(/学校配置/);
    await expect(page.getByRole("button", { name: "在浏览器登录" })).toHaveCount(0);
    await writeFile(configPath, JSON.stringify(signedSchoolConfig(origin)));
    await page.getByRole("button", { name: "重新读取配置" }).click();
    await expect(page.getByRole("heading", { name: "登录 青松实验学校" })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/学校服务：/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "在浏览器登录", exact: true })).toBeVisible();
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
    await rm(configDir, { recursive: true, force: true, maxRetries: 4 });
  }
});
