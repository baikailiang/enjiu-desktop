import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { createDesktopAuth, type DesktopCredentials } from "../apps/desktop/desktop-auth";
import type { DesktopAuthState } from "../packages/contracts";

type Pending = { request: string; state: string; verifier: string; expiresAt: number; endpoint: string };
type Attempt = { state: string; challenge: string; code: string };
type Fixture = { origin: string; close: () => Promise<void>; failSession: (value: boolean) => void; codeFor: (request: string) => string };

async function loginServer(): Promise<Fixture> {
  const attempts = new Map<string, Attempt>();
  const sessions = new Set<string>();
  let failSession = false;
  const identity = () => ({ username: "测试用户", user_id: 1, tenant_id: 2, expires_at: Math.floor(Date.now() / 1000) + 3600 });
  const server = createServer(async (request, response) => {
    const path = request.url?.split("?")[0];
    const json = (value: unknown, status = 200) =>
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (path === "/api/v1/desktop-auth/session") {
      if (failSession) { json({}, 500); return; }
      const token = request.headers.authorization?.split(" ")[1] ?? "";
      if (!sessions.has(token)) { json({}, 401); return; }
      json(identity());
      return;
    }
    if (path === "/api/v1/desktop-auth/start" || path === "/api/v1/desktop-auth/exchange") {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      if (path.endsWith("/start")) {
        const id = "fixture." + randomBytes(16).toString("base64url") + ".login";
        attempts.set(id, { state: body.state, challenge: body.code_challenge, code: randomBytes(32).toString("base64url") });
        json({ request: id });
        return;
      }
      const attempt = attempts.get(body.request);
      if (!attempt || attempt.state !== body.state || attempt.code !== body.code ||
          attempt.challenge !== createHash("sha256").update(body.code_verifier).digest("base64url")) {
        json({}, 400);
        return;
      }
      const token = randomBytes(32).toString("base64url");
      sessions.add(token);
      json({ ...identity(), access_token: token });
      return;
    }
    json({}, 404);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  const address = server.address();
  if (!address || typeof address === "string") throw Error("测试登录服务启动失败");
  return {
    origin: "http://127.0.0.1:" + address.port,
    failSession: value => { failSession = value; },
    codeFor: request => attempts.get(request)?.code ?? "",
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

function setup(origin: string, options: { open?: (url: string) => Promise<void> } = {}) {
  let storedCredentials: DesktopCredentials | null = null;
  let storedPending: Pending | null = null;
  const changed: DesktopAuthState[] = [];
  const opened: string[] = [];
  const auth = createDesktopAuth({
    config: {
      web: origin + "/desktop/login",
      endpoint: origin + "/api/v1",
      development: true,
      schoolName: "青松实验学校",
    },
    credentials: {
      read: () => storedCredentials,
      write: value => { storedCredentials = value; },
    },
    pending: {
      read: () => storedPending,
      write: value => { storedPending = value; },
    },
    open: async url => {
      opened.push(url);
      if (options.open) await options.open(url);
    },
    changed: state => { changed.push({ ...state }); },
    accountChanged: () => undefined,
  });
  return {
    auth,
    changed,
    opened,
    pending: () => storedPending,
    credentials: () => storedCredentials,
    setCredentials: (value: DesktopCredentials | null) => { storedCredentials = value; },
    setPending: (value: Pending | null) => { storedPending = value; },
  };
}

async function waitFor(predicate: () => boolean, timeout = 2000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeout) throw Error("等待状态超时");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test("打开浏览器期间保持 opening 状态，回调不匹配保留等待，取消与过期回到登录页", async () => {
  const service = await loginServer();
  try {
    let releaseOpen!: () => void;
    const openBlocked = new Promise<void>(resolve => { releaseOpen = resolve; });
    let openStarted!: () => void;
    const openEntered = new Promise<void>(resolve => { openStarted = resolve; });
    const { auth, changed, pending } = setup(service.origin, {
      open: async () => { openStarted(); await openBlocked; },
    });
    await auth.restore();
    const starting = auth.start();
    await openEntered;
    assert.equal(auth.state().status, "opening");
    assert.ok(changed.some(state => state.status === "opening"));
    releaseOpen();
    await starting;
    assert.equal(auth.state().status, "waiting");
    assert.equal(auth.state().schoolHost, new URL(service.origin).host);
    assert.equal(pending()?.request.startsWith("fixture."), true);

    await auth.complete({ code: "c".repeat(43), state: "w".repeat(43) });
    assert.equal(auth.state().status, "waiting");
    assert.match(auth.state().message || "", /登录回调与当前请求不匹配/);
    assert.notEqual(pending(), null);

    auth.cancel();
    assert.equal(auth.state().status, "signed-out");
    assert.equal(pending(), null);

    await auth.start();
    assert.equal(auth.state().status, "waiting");
    const active = pending();
    assert.ok(active);
    active.expiresAt = Date.now() - 1;
    await auth.complete({ code: "c".repeat(43), state: active.state });
    assert.equal(auth.state().status, "signed-out");
    assert.match(auth.state().message || "", /网页登录请求已过期/);
    assert.equal(pending(), null);
  } finally {
    await service.close();
  }
});

test("默认启动不会恢复旧登录请求的等待状态或超时提示，冷启动回调仍可完成登录", async () => {
  const service = await loginServer();
  try {
    const first = setup(service.origin);
    await first.auth.restore();
    await first.auth.start();
    const active = first.pending();
    assert.ok(active);
    const restarted = setup(service.origin);
    restarted.setPending(active);
    await restarted.auth.restore();
    assert.equal(restarted.auth.state().status, "signed-out");
    assert.equal(restarted.auth.state().message, undefined);
    assert.notEqual(restarted.pending(), null);
    await restarted.auth.complete({ code: service.codeFor(active.request), state: active.state });
    assert.equal(restarted.auth.state().status, "signed-in");
  } finally {
    await service.close();
  }
});

test("无法打开浏览器时提示并清理登录请求", async () => {
  const service = await loginServer();
  try {
    const { auth, pending } = setup(service.origin, {
      open: async () => { throw Error("spawn failed"); },
    });
    await auth.restore();
    await auth.start();
    assert.equal(auth.state().status, "signed-out");
    assert.match(auth.state().message || "", /无法打开浏览器/);
    assert.equal(auth.state().configError, undefined);
    assert.equal(pending(), null);
  } finally {
    await service.close();
  }
});

test("登录成功后保存凭据，网络异常恢复登录可重新检查", async () => {
  const service = await loginServer();
  try {
    const first = setup(service.origin);
    await first.auth.restore();
    await first.auth.start();
    const active = first.pending();
    assert.ok(active);
    const url = first.opened[0];
    assert.match(url, /\/desktop\/login\?request=/);
    await first.auth.complete({ code: service.codeFor(active.request), state: active.state });
    assert.equal(first.auth.state().status, "signed-in");
    assert.equal(first.auth.state().account?.username, "测试用户");
    assert.equal(first.pending(), null);
    const saved = first.credentials();
    assert.ok(saved);

    const restored = setup(service.origin);
    restored.setCredentials(saved);
    service.failSession(true);
    await restored.auth.restore();
    assert.equal(restored.auth.state().status, "signed-out");
    assert.equal(restored.auth.state().canRecheck, true);
    assert.match(restored.auth.state().message || "", /暂时不可用/);
    service.failSession(false);
    await restored.auth.restore();
    assert.equal(restored.auth.state().status, "signed-in");
    await waitFor(() => restored.auth.state().canRecheck === undefined);
  } finally {
    await service.close();
  }
});
