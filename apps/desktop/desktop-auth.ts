import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { ConnectorAccount, DesktopAuthState } from "../../packages/contracts";
import type { DesktopLoginConfig } from "./school-config";
import { httpAllowed } from "./school-config";

declare const __STEPLUME_LOGIN_WEB_URL__: string;
declare const __STEPLUME_LOGIN_API_URL__: string;

export type DesktopCredentials = ConnectorAccount & { owner: string; token: string; expiresAt?: number };
type PendingLogin = { request: string; state: string; verifier: string; expiresAt: number; endpoint: string };
type Identity = { username: string; user_id: number; tenant_id: number; expires_at: number; access_token?: string };
type Storage<T> = { read: () => T | null; write: (value: T | null) => void };
const loginLifetime = 5 * 60_000;
const randomValue = /^[A-Za-z0-9_-]{43}$/;
const requestFormat = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

class LoginRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function trustedUrl(value: string, development: boolean) {
  const url = new URL(value);
  const local = development && url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  // 与学校配置同一套规则：测试环境开关开启时放行内网地址的 http，公网仍强制 HTTPS。
  const insecure = url.protocol === "http:" && httpAllowed(url.hostname);
  if ((!local && !insecure && url.protocol !== "https:") || url.username || url.password || url.search || url.hash)
    throw Error("桌面登录地址配置无效");
  return url;
}

export function desktopLoginConfig(development: boolean): DesktopLoginConfig {
  const builtWeb = typeof __STEPLUME_LOGIN_WEB_URL__ === "undefined" ? "" : __STEPLUME_LOGIN_WEB_URL__;
  const web = (development ? process.env.STEPLUME_LOGIN_WEB_URL : undefined) ||
    builtWeb ||
    (development ? "http://127.0.0.1:4000/desktop/login" : "");
  let sameOriginApi = "";
  try { if (web) sameOriginApi = new URL("/api/v1", web).href; } catch {}
  const endpoint = (development ? process.env.STEPLUME_LOGIN_API_URL : undefined) ||
    (typeof __STEPLUME_LOGIN_API_URL__ === "undefined" ? "" : __STEPLUME_LOGIN_API_URL__) ||
    (development && !process.env.STEPLUME_LOGIN_WEB_URL && !builtWeb
      ? "http://127.0.0.1:8000/api/v1" : sameOriginApi);
  return { web, endpoint, development, schoolName: "Steplume", configSource: "legacy" };
}

export function readLoginCallback(value: string, scheme: string) {
  try {
    if (value.length > 1024) return;
    const url = new URL(value);
    if (url.protocol !== scheme + ":" || url.host !== "auth" || url.pathname !== "/callback" ||
        url.username || url.password || url.hash || url.searchParams.getAll("code").length !== 1 ||
        url.searchParams.getAll("state").length !== 1 || [...url.searchParams].length !== 2) return;
    const code = url.searchParams.get("code")!;
    const state = url.searchParams.get("state")!;
    if (randomValue.test(code) && randomValue.test(state)) return { code, state };
  } catch {}
}

async function request<T>(endpoint: string, route: string, body?: object, token?: string): Promise<T> {
  const response = await fetch(endpoint + "/desktop-auth/" + route, {
    method: body ? "POST" : "GET",
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    const errors: Record<number, string> = { 400: "登录请求已失效，请重新登录", 401: "账号登录已失效，请重新登录",
      403: "账号当前无法登录桌面端", 404: "服务尚未部署桌面端登录接口", 409: "登录请求已经使用，请重新发起" };
    throw new LoginRequestError(response.status, errors[response.status] ?? "Steplume 登录服务暂时不可用，请重试");
  }
  return response.status === 204 ? undefined as T : response.json();
}

function credentials(endpoint: string, identity: Identity, token: string): DesktopCredentials {
  if (typeof identity.username !== "string" || !identity.username.trim() || !Number.isSafeInteger(identity.user_id) ||
      !Number.isSafeInteger(identity.tenant_id) || !Number.isSafeInteger(identity.expires_at) ||
      identity.expires_at * 1000 <= Date.now() || typeof token !== "string" || !token || token.length > 8192)
    throw Error("登录服务返回的账号信息无效");
  return { endpoint, username: identity.username, token, expiresAt: identity.expires_at * 1000,
    owner: createHash("sha256").update(JSON.stringify([endpoint, identity.tenant_id, identity.user_id])).digest("hex") };
}

export function createDesktopAuth(options: {
  config: DesktopLoginConfig;
  credentials: Storage<DesktopCredentials>;
  pending: Storage<PendingLogin>;
  open: (url: string) => Promise<void>;
  changed: (state: DesktopAuthState) => void;
  accountChanged: (previous: DesktopCredentials | null, next: DesktopCredentials | null) => void;
}) {
  let state: DesktopAuthState = {
    status: "checking",
    schoolName: options.config.schoolName,
    ...(options.config.configError ? { configError: options.config.configError } : {}),
  };
  let active: DesktopCredentials | null = null;
  let generation = 0;
  let verifying = false;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let sessionExpiry: ReturnType<typeof setTimeout> | undefined;

  function schoolHost() {
    try {
      return options.config.endpoint ? new URL(options.config.endpoint).host : undefined;
    } catch {
      return undefined;
    }
  }

  function publish(status: DesktopAuthState["status"], message?: string, extra?: { canRecheck?: boolean }) {
    state = {
      status,
      ...(active ? { account: { endpoint: active.endpoint, username: active.username } } : {}),
      schoolName: options.config.schoolName,
      ...(schoolHost() ? { schoolHost: schoolHost() } : {}),
      ...(options.config.configError ? { configError: options.config.configError } : {}),
      ...(extra?.canRecheck ? { canRecheck: true } : {}),
      message,
    };
    options.changed(state);
  }

  function activate(next: DesktopCredentials) {
    options.credentials.write(next);
    const previous = active;
    active = next;
    clearTimeout(sessionExpiry);
    sessionExpiry = setTimeout(() => {
      if (active === next && !current()) lock("登录已过期，请重新登录");
    }, Math.min(2_147_483_647, next.expiresAt! - Date.now()));
    sessionExpiry.unref();
    if (previous?.owner !== next.owner) options.accountChanged(previous, next);
    publish("signed-in");
  }

  function lock(message?: string, canRecheck = false) {
    generation++;
    clearTimeout(sessionExpiry);
    const previous = active;
    active = null;
    if (previous) options.accountChanged(previous, null);
    publish("signed-out", message, { canRecheck });
  }

  function clearPending() {
    clearTimeout(expiry);
    options.pending.write(null);
  }

  function scheduleExpiry(pending: PendingLogin) {
    clearTimeout(expiry);
    expiry = setTimeout(() => {
      if (options.pending.read()?.state !== pending.state || state.status !== "waiting") return;
      clearPending();
      lock();
    }, Math.max(0, pending.expiresAt - Date.now()));
    expiry.unref();
  }

  function endpoint(value: string) {
    const root = trustedUrl(value, options.config.development).href.replace(/\/$/, "");
    if (!root.endsWith("/api/v1")) throw Error("桌面登录 API 地址必须以 /api/v1 结尾");
    return root;
  }

  function explain(error: unknown) {
    if (error instanceof LoginRequestError) return error.message;
    return error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
      ? error.message : "无法访问 Steplume 登录服务，请检查网络后重试";
  }

  async function restore() {
    if (options.config.configError) { publish("signed-out"); return; }
    if (active || state.status === "exchanging" || state.status === "waiting") return;
    const attempt = ++generation;
    publish("checking");
    const pending = options.pending.read();
    if (pending && pending.expiresAt <= Date.now()) clearPending();
    const saved = options.credentials.read();
    if (!saved) { publish("signed-out"); return; }
    try {
      const root = endpoint(saved.endpoint);
      if (options.config.endpoint && root !== endpoint(options.config.endpoint))
        throw Error("当前服务地址已变化，请重新登录");
      const result = saved.expiresAt
        ? await request<Identity>(root, "session", undefined, saved.token)
        : await request<Identity>(root, "adopt", {}, saved.token);
      if (attempt === generation) activate(credentials(root, result, result.access_token ?? saved.token));
    } catch (error) {
      if (attempt !== generation) return;
      if (error instanceof LoginRequestError && [400, 401, 403].includes(error.status)) {
        lock(explain(error));
        options.credentials.write(null);
      } else lock(explain(error), true);
    }
  }

  async function start() {
    if (active || state.status === "checking" || state.status === "opening" || state.status === "exchanging") return;
    const attempt = ++generation;
    try {
      if (options.config.configError) throw Error(options.config.configError);
      if (!options.config.web || !options.config.endpoint) throw Error("此版本尚未配置网页登录地址，请联系部署管理员");
      const target = trustedUrl(options.config.web, options.config.development);
      const root = endpoint(options.config.endpoint);
      clearPending();
      publish("opening");
      const state = randomBytes(32).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");
      const { request: loginRequest } = await request<{ request: string }>(root, "start", {
        state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      });
      if (attempt !== generation) return;
      if (!requestFormat.test(loginRequest) || loginRequest.length > 2048) throw Error("登录服务返回的请求无效");
      const pending = { request: loginRequest, state, verifier, expiresAt: Date.now() + loginLifetime, endpoint: root };
      options.pending.write(pending);
      scheduleExpiry(pending);
      target.searchParams.set("request", loginRequest);
      try {
        await options.open(target.href);
      } catch {
        throw Error("无法打开浏览器，请检查系统默认浏览器设置后重试");
      }
      if (attempt !== generation) return;
      publish("waiting");
    } catch (error) {
      if (attempt !== generation) return;
      lock(explain(error));
      clearPending();
    }
  }

  async function complete(callback: { code: string; state: string }) {
    if (active || state.status === "exchanging") return;
    const pending = options.pending.read();
    if (!pending) return;
    if (!randomValue.test(pending.state) || !randomValue.test(callback.state) ||
        !timingSafeEqual(Buffer.from(pending.state), Buffer.from(callback.state))) {
      if (state.status === "waiting")
        publish("waiting", "登录回调与当前请求不匹配，请重新打开登录页面。");
      return;
    }
    if (pending.expiresAt <= Date.now()) {
      clearPending();
      lock("网页登录请求已过期，请重新发起");
      return;
    }
    const attempt = ++generation;
    publish("exchanging");
    try {
      const root = endpoint(pending.endpoint);
      if (root !== endpoint(options.config.endpoint)) throw Error("当前服务地址已变化，请重新登录");
      const result = await request<Identity>(root, "exchange", {
        request: pending.request, state: callback.state, code: callback.code, code_verifier: pending.verifier,
      });
      if (attempt !== generation) return;
      clearPending();
      activate(credentials(root, result, result.access_token ?? ""));
    } catch (error) {
      if (attempt !== generation) return;
      lock(explain(error));
      clearPending();
    }
  }

  function current() {
    return active && active.expiresAt! > Date.now() ? active : null;
  }

  async function verify() {
    const saved = active;
    if (!saved || verifying) return;
    if (!current()) { lock("登录已过期，请重新登录"); return; }
    verifying = true;
    try {
      const info = await request<Identity>(saved.endpoint, "session", undefined, saved.token);
      if (active === saved) {
        const next = credentials(saved.endpoint, info, saved.token);
        if (next.owner !== saved.owner || next.username !== saved.username || next.expiresAt !== saved.expiresAt) activate(next);
      }
    } catch (error) {
      if (active === saved && error instanceof LoginRequestError && [400, 401, 403].includes(error.status)) {
        lock(explain(error));
        options.credentials.write(null);
      }
    } finally {
      verifying = false;
    }
  }

  return {
    state: () => state, current, start, complete, restore, verify,
    republish() { publish(state.status, state.message, { canRecheck: state.canRecheck }); },
    cancel() {
      if (active || state.status === "exchanging") return;
      lock();
      clearPending();
    },
    async logout() {
      const saved = active ?? options.credentials.read();
      options.credentials.write(null);
      lock();
      clearPending();
      const attempt = generation;
      if (saved?.expiresAt) {
        try { await request<void>(saved.endpoint, "logout", {}, saved.token); }
        catch (error) {
          if (attempt === generation && (!(error instanceof LoginRequestError) || error.status !== 401))
            publish("signed-out", "已退出本机，暂未确认服务端会话撤销。");
        }
      }
    },
  };
}
