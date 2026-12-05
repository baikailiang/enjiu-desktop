import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { ConnectorAccount } from "../../packages/contracts";

type Credentials = ConnectorAccount & { token: string; owner: string };
function apiRoot(value: string) {
  const url = new URL(value.trim());
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search ||
      !url.pathname.replace(/\/$/, "").endsWith("/api/v1"))
    throw Error("请输入 Steplume 服务的 HTTPS API 地址（以 /api/v1 结尾）");
  return url.href.replace(/\/$/, "");
}

export class ConnectorHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function fetchResponse(root: string, path: string, options: RequestInit, stream = false, handshakeMs = 30_000) {
  let response: Response;
  const handshake = stream ? new AbortController() : undefined;
  const timer = handshake && setTimeout(
    () => handshake.abort(new DOMException("请求超时", "TimeoutError")), handshakeMs,
  );
  try {
    const timeout = handshake?.signal ?? AbortSignal.timeout(30_000);
    response = await fetch(root + path, {
      ...options,
      redirect: "error",
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof Error && error.name === "TimeoutError")
      throw Error("连接器服务请求超时");
    throw Error("无法访问 Steplume 连接器服务，请检查服务地址和网络");
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    if (response.status === 401)
      throw new ConnectorHttpError(path === "/auth/login" ? "用户名或密码错误" : "Steplume 登录已失效，请重新登录", 401);
    const message = typeof body?.detail === "string" ? body.detail : body?.detail?.message;
    throw new ConnectorHttpError(
      typeof message === "string" ? message : "Steplume 服务暂时不可用（" + response.status + "）", response.status,
    );
  }
  return response;
}
async function json<T>(root: string, path: string, options: RequestInit) {
  const response = await fetchResponse(root, path, options);
  const body = await response.json().catch(() => undefined);
  if (body === undefined) throw Error("服务返回格式异常");
  return body as T;
}

export function createConnectorService(
  getAccount: () => Credentials | null,
  saveAccount: (account: Credentials | null) => void,
) {
  function account() {
    const current = getAccount();
    return current && { endpoint: current.endpoint, username: current.username };
  }

  async function authorized(path: string, options: RequestInit = {}, stream = false, handshakeMs?: number) {
    const current = getAccount();
    if (!current) throw Error("请先登录 Steplume 账号");
    const headers = new Headers(options.headers);
    headers.set("Authorization", "Bearer " + current.token);
    const response = await fetchResponse(current.endpoint, path, { ...options, headers }, stream, handshakeMs);
    if (current.owner !== getAccount()?.owner) throw Error("Steplume 账号已变化，请重新操作");
    return response;
  }

  return {
    account,
    async authenticatedJson<T>(path: string, init?: RequestInit): Promise<T> {
      const response = await authorized(path, init);
      if (response.status === 204) return undefined as T;
      return response.json() as Promise<T>;
    },
    async authenticatedVoid(path: string, init: RequestInit) {
      await authorized(path, init);
    },
    async authenticatedUpload<T>(
      path: string,
      filePath: string,
      onProgress?: (loaded: number, total: number) => void,
      options?: { signal?: AbortSignal; expectedOwner?: string },
    ): Promise<T> {
      const current = getAccount();
      if (!current) throw Error("请先登录 Steplume 账号");
      const info = await lstat(filePath);
      options?.signal?.throwIfAborted();
      if (current.owner !== getAccount()?.owner || (options?.expectedOwner && current.owner !== options.expectedOwner))
        throw Error("Steplume 账号已变化，请重新操作");
      if (!info.isFile() || info.isSymbolicLink()) throw Error("要上传的文件不可用，请重新选择");
      if (info.size > 32 * 1024 * 1024) throw Error("文件不能超过 32 MB，请重新选择");
      const url = new URL(current.endpoint + path);
      const client = url.protocol === "https:" ? httpsRequest : httpRequest;
      const body = await new Promise<T>((resolve, reject) => {
        const request = client(
          url,
          {
            method: "POST",
            signal: options?.signal,
            headers: {
              Authorization: "Bearer " + current.token,
              "Content-Type": "application/octet-stream",
              "Content-Length": String(info.size),
            },
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
            response.on("error", reject);
            response.on("end", () => {
              const text = Buffer.concat(chunks).toString("utf8");
              let parsed: unknown;
              try {
                parsed = text ? JSON.parse(text) : undefined;
              } catch {
                parsed = undefined;
              }
              const status = response.statusCode ?? 0;
              if (status < 200 || status >= 300) {
                const detail = (parsed as { detail?: unknown } | undefined)?.detail;
                reject(new ConnectorHttpError(
                  status === 401
                    ? "Steplume 登录已失效，请重新登录"
                    : typeof detail === "string" ? detail : "Steplume 服务暂时不可用（" + status + "）",
                  status,
                ));
                return;
              }
              if (parsed === undefined) {
                reject(Error("服务返回格式异常"));
                return;
              }
              resolve(parsed as T);
            });
          },
        );
        request.setTimeout(5 * 60_000, () => request.destroy(Error("上传超时，请重试")));
        request.on("error", (error) =>
          reject(error instanceof Error ? error : Error("无法访问 Steplume 连接器服务，请检查服务地址和网络")),
        );
        const stream = createReadStream(filePath);
        let loaded = 0;
        stream.on("data", (chunk) => {
          loaded += chunk.length;
          onProgress?.(loaded, info.size);
        });
        stream.on("error", error => request.destroy(error));
        request.on("error", () => stream.destroy());
        request.on("close", () => stream.destroy());
        stream.pipe(request);
      });
      if (current.owner !== getAccount()?.owner) throw Error("Steplume 账号已变化，请重新操作");
      return body;
    },
    authenticatedStream(path: string, init: RequestInit, handshakeMs?: number) {
      return authorized(path, init, true, handshakeMs);
    },
    async authenticatedBinary(path: string, limitMessage = "文件超过 32 MB，请在网页版知识库下载") {
      const response = await authorized(path);
      const limit = 32 * 1024 * 1024;
      const reader = response.body?.getReader();
      if (!reader) throw Error("文件无法读取");
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.length;
          if (bytes > limit) throw Error(limitMessage);
          chunks.push(value);
        }
      } finally { await reader.cancel().catch(() => {}); }
      return { bytes: Buffer.concat(chunks, bytes), type: response.headers.get("content-type")?.split(";")[0] ?? "" };
    },
    owner: () => getAccount()?.owner,
    async login(endpoint: string, username: string, password: string) {
      if (typeof endpoint !== "string" || typeof username !== "string" || typeof password !== "string" ||
          username.length > 256 || !username.trim() || !password || password.length > 4096)
        throw Error("请填写服务地址、用户名和密码");
      const root = apiRoot(endpoint);
      const body = await json<{ access_token: string }>(root, "/auth/login", {
        method: "POST", body: new URLSearchParams({ username: username.trim(), password }),
      });
      if (typeof body.access_token !== "string" || !body.access_token)
        throw Error("登录服务未返回有效会话");
      const identity = await json<{ user_id: number; tenant_id: number }>(root, "/org/context", {
        headers: { Authorization: "Bearer " + body.access_token },
      });
      if (!Number.isSafeInteger(identity.user_id) || !Number.isSafeInteger(identity.tenant_id))
        throw Error("Steplume 服务未返回有效账号身份");
      const owner = createHash("sha256")
        .update(JSON.stringify([root, identity.tenant_id, identity.user_id])).digest("hex");
      saveAccount({ endpoint: root, username: username.trim(), token: body.access_token, owner });
    },
    logout() { saveAccount(null); },
  };
}
