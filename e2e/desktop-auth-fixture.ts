import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { _electron, expect, type ElectronApplication, type Page } from "@playwright/test";

type LaunchOptions = NonNullable<Parameters<typeof _electron.launch>[0]>;
type Attempt = { state: string; challenge: string; code: string; exchanged: boolean };

async function loginServer() {
  const attempts = new Map<string, Attempt>();
  const sessions = new Set<string>();
  let used = 0;
  const identity = () => ({ username: "测试用户", user_id: 1, tenant_id: 2, expires_at: Math.floor(Date.now() / 1000) + 3600 });
  const server = createServer(async (request, response) => {
    const path = request.url?.split("?")[0];
    const data = (value: unknown, status = 200) =>
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (path === "/api/v1/desktop-auth/session" || path === "/api/v1/desktop-auth/logout") {
      const token = request.headers.authorization?.split(" ")[1] ?? "";
      if (!sessions.has(token)) { data({}, 401); return; }
      if (path.endsWith("/logout")) {
        sessions.delete(token);
        response.writeHead(204).end();
      } else data(identity());
      return;
    }
    if (path === "/api/v1/desktop-auth/start" || path === "/api/v1/desktop-auth/exchange") {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      if (path.endsWith("/start")) {
        const id = "fixture." + randomBytes(16).toString("base64url") + ".login";
        attempts.set(id, { state: body.state, challenge: body.code_challenge,
          code: randomBytes(32).toString("base64url"), exchanged: false });
        data({ request: id });
        return;
      }
      const attempt = attempts.get(body.request);
      if (!attempt || attempt.exchanged || attempt.state !== body.state || attempt.code !== body.code ||
          attempt.challenge !== createHash("sha256").update(body.code_verifier).digest("base64url")) {
        data({}, 400);
        return;
      }
      attempt.exchanged = true;
      used++;
      const token = randomBytes(32).toString("base64url");
      sessions.add(token);
      data({ ...identity(), access_token: token });
      return;
    }
    if (path === "/api/v1/connector-market/config") { data({ disabled: [], approval_rules: {} }); return; }
    if (path === "/api/v1/connector-market") { data({ items: [], page: 1, page_size: 20, total: 0 }); return; }
    data({}, 404);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  const address = server.address();
  if (!address || typeof address === "string") throw Error("测试登录服务启动失败");
  const origin = "http://127.0.0.1:" + address.port;
  return {
    launchEnv: { STEPLUME_LOGIN_WEB_URL: origin + "/desktop/login", STEPLUME_LOGIN_API_URL: origin + "/api/v1" },
    callbackFor(url: string) {
      const attempt = attempts.get(new URL(url).searchParams.get("request") ?? "");
      if (!attempt) throw Error("浏览器没有收到有效的桌面登录请求");
      return "steplume://auth/callback?" + new URLSearchParams({ code: attempt.code, state: attempt.state });
    },
    used: () => used,
    revokeAll: () => sessions.clear(),
  };
}

let fixture: ReturnType<typeof loginServer> | undefined;
export function desktopAuthFixture() {
  return fixture ??= loginServer();
}

export async function launchLocked(options: LaunchOptions) {
  const service = await desktopAuthFixture();
  const app = await _electron.launch({ ...options, env: { ...(options.env ?? process.env), ...service.launchEnv } });
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url: string) => { Reflect.set(globalThis, "fixtureDesktopLoginUrl", url); };
  });
  return app;
}

export async function browserCallback(app: ElectronApplication, page: Page) {
  await app.evaluate(() => Reflect.set(globalThis, "fixtureDesktopLoginUrl", ""));
  await page.getByRole("button", { name: "在浏览器登录", exact: true }).click();
  await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "fixtureDesktopLoginUrl"))).toMatch(/\/desktop\/login\?request=/);
  const url = await app.evaluate(() => Reflect.get(globalThis, "fixtureDesktopLoginUrl") as string);
  return (await desktopAuthFixture()).callbackFor(url);
}

export async function deliverDesktopCallback(app: ElectronApplication, url: string) {
  await app.evaluate(({ app }, callback) => { app.emit("open-url", { preventDefault() {} }, callback); }, url);
}

export const electron = {
  async launch(options: LaunchOptions) {
    const app = await launchLocked(options);
    try {
      const page = await app.firstWindow();
      const login = page.getByRole("button", { name: "在浏览器登录", exact: true });
      const workspace = page.locator(".app-body");
      await expect(login.or(workspace).first()).toBeVisible({ timeout: 40_000 });
      if (await login.isVisible()) await deliverDesktopCallback(app, await browserCallback(app, page));
      await expect(workspace).toBeVisible({ timeout: 40_000 });
      return app;
    } catch (error) {
      await app.close().catch(() => undefined);
      throw error;
    }
  },
};
