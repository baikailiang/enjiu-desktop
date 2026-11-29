import { createHash } from "node:crypto";
import type {
  ConnectorAccount,
  ConnectorDocument,
  ConnectorInfo,
  ConnectorSelection,
} from "../../packages/contracts";

type Credentials = ConnectorAccount & { token: string; owner: string };
type DocumentInfo = Pick<ConnectorDocument, "path" | "repository" | "version"> & { id: string };

export interface PreparedConnector {
  owner: string;
  selectionKey: string;
  tools: string[];
  documents: DocumentInfo[];
  call: (tool: string, document: string, signal: AbortSignal) => Promise<unknown>;
}

function apiRoot(value: string) {
  const url = new URL(value.trim());
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search ||
      !url.pathname.replace(/\/$/, "").endsWith("/api/v1"))
    throw Error("请输入恩久服务的 HTTPS API 地址（以 /api/v1 结尾）");
  return url.href.replace(/\/$/, "");
}

async function fetchResponse(root: string, path: string, options: RequestInit) {
  let response: Response;
  try {
    const timeout = AbortSignal.timeout(30_000);
    response = await fetch(root + path, {
      ...options,
      redirect: "error",
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof Error && error.name === "TimeoutError")
      throw Error("连接器服务请求超时");
    throw Error("无法访问恩久连接器服务，请检查服务地址和网络");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    if (response.status === 401)
      throw Error(path === "/auth/login" ? "用户名或密码错误" : "恩久登录已失效，请重新登录");
    const message = typeof body?.detail === "string" ? body.detail : body?.detail?.message;
    throw Error(typeof message === "string" ? message : "恩久服务暂时不可用（" + response.status + "）");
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
  openExternal: (url: string) => Promise<void>,
) {
  async function request<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal) {
    const account = getAccount();
    if (!account) throw Error("请先登录恩久账号");
    return json<T>(account.endpoint, "/desktop-connectors" + path, {
      method,
      headers: { Authorization: "Bearer " + account.token, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  }

  function account() {
    const current = getAccount();
    return current && { endpoint: current.endpoint, username: current.username };
  }

  async function authorized(path: string, options: RequestInit = {}) {
    const current = getAccount();
    if (!current) throw Error("请先登录恩久账号");
    const headers = new Headers(options.headers);
    headers.set("Authorization", "Bearer " + current.token);
    const response = await fetchResponse(current.endpoint, path, { ...options, headers });
    if (current.owner !== getAccount()?.owner) throw Error("恩久账号已变化，请重新操作");
    return response;
  }

  return {
    account,
    async authenticatedJson<T>(path: string, init?: RequestInit): Promise<T> {
      return (await authorized(path, init)).json() as Promise<T>;
    },
    async authenticatedBinary(path: string) {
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
          if (bytes > limit) throw Error("文件超过 32 MB，请在网页版知识库下载");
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
        throw Error("恩久服务未返回有效账号身份");
      const owner = createHash("sha256")
        .update(JSON.stringify([root, identity.tenant_id, identity.user_id])).digest("hex");
      saveAccount({ endpoint: root, username: username.trim(), token: body.access_token, owner });
    },
    logout() { saveAccount(null); },
    catalog: () => request<ConnectorInfo[]>("/catalog"),
    async authorize() {
      const attempt = await request<{ id: string; url: string }>("/github/authorize", "POST");
      const url = new URL(attempt.url);
      if (url.origin !== "https://github.com" || url.pathname !== "/login/oauth/authorize" ||
          url.username || url.password || url.hash) throw Error("GitHub 授权地址无效");
      await openExternal(url.href);
      return attempt.id;
    },
    attempt: (id: string) => request<{ status: string }>("/attempts/" + encodeURIComponent(id)),
    disconnect: () => request<{
      upstreamRevoked: boolean;
      status?: "revoking" | "revoke_failed";
      error?: string;
      stale?: boolean;
    }>("/github/binding", "DELETE"),
    test: (id: string) => request<{ account: string }>("/bindings/" + encodeURIComponent(id) + "/test", "POST"),
    repositories: (id: string) => request<string[]>("/bindings/" + encodeURIComponent(id) + "/repositories"),
    document: (id: string, repository: string) => request<ConnectorDocument>(
      "/bindings/" + encodeURIComponent(id) + "/document", "POST", { repository },
    ),
    async prepare(selection: ConnectorSelection): Promise<PreparedConnector> {
      if (!selection || typeof selection.bindingId !== "string" || typeof selection.browse !== "boolean" ||
          !Array.isArray(selection.sources) || selection.sources.length > 8 ||
          selection.sources.some((source) => typeof source !== "string" || source.length > 2400))
        throw Error("连接器授权选择无效");
      const session = getAccount();
      const { grant, documents } = await request<{ grant: string; documents: DocumentInfo[] }>(
        "/task-grants", "POST", selection,
      );
      const tools = [
        ...(selection.browse ? ["github_list_repositories"] : []),
        ...(documents.length ? ["github_read_document"] : []),
      ];
      if (!session) throw Error("请先登录恩久账号");
      const selectionKey = createHash("sha256").update(JSON.stringify(selection)).digest("hex");
      return { owner: session.owner, selectionKey, tools, documents, call(tool, document, signal) {
        const current = getAccount();
        if (!session || current?.token !== session.token || current.endpoint !== session.endpoint)
          throw Error("恩久登录已经变化，请重新运行任务");
        return request("/calls", "POST", { grant, tool, document }, signal);
      } };
    },
  };
}
