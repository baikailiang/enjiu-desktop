import { setTimeout as delay } from "node:timers/promises";
import type {
  CollabApi, CollabMember, CollabProject, CollabProjectDetails, CollabSnapshot,
  CollabThread, CollabWatchEvent, CollabProjectFile, CollabProjectFiles,
  CollabRepository, CollabRepoJob, CollabRepoJobInput,
} from "../../packages/contracts/collab";
import { ConnectorHttpError, type createConnectorService } from "./connector-service";

function resourceId(id: string) {
  if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) throw Error("协作资源编号无效");
  return id;
}

function integer(id: number, min = 1) {
  if (!Number.isSafeInteger(id) || id < min) throw Error("编号无效");
  return id;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function createCollabClient(
  account: ReturnType<typeof createConnectorService>,
  emit: (token: string, event: CollabWatchEvent) => void,
) {
  const json = account.authenticatedJson;
  const empty = account.authenticatedVoid;
  let watch: { token: string; controller: AbortController } | undefined;
  const projectPath = (id: string) => "/collab/projects/" + resourceId(id);
  const threadPath = (id: string) => "/collab/threads/" + resourceId(id);
  const repoJobs = (id: string) => threadPath(id) + "/repository-jobs";
  const repoJob = (thread: string, id: string) => repoJobs(thread) + "/" + resourceId(id);
  const request = (method: "POST" | "PUT" | "PATCH", body: object): RequestInit => ({
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });

  function disconnect() {
    watch?.controller.abort();
    watch = undefined;
  }

  async function stream(id: string, token: string, signal: AbortSignal) {
    let cursor = "";
    let backoff = 500;
    const owner = account.owner();
    const notify = (event: CollabWatchEvent) => {
      if (!signal.aborted && account.owner() === owner) emit(token, event);
    };
    while (!signal.aborted && account.owner() === owner) {
      notify({ type: "connecting" });
      const attempt = new AbortController();
      const streamSignal = AbortSignal.any([signal, attempt.signal]);
      let idle: NodeJS.Timeout | undefined;
      try {
        const headers: Record<string, string> = { Accept: "text/event-stream" };
        if (cursor) headers["Last-Event-ID"] = cursor;
        const response = await account.authenticatedStream(
          threadPath(id) + "/events", { headers, signal: streamSignal },
        );
        if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream"))
          throw Error("协作事件服务未返回实时数据");
        notify({ type: "connected" });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        const refreshIdle = () => {
          if (idle) clearTimeout(idle);
          idle = setTimeout(() => attempt.abort(), 40_000);
        };
        refreshIdle();
        try {
          while (!signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            refreshIdle();
            backoff = 500;
            buffer += decoder.decode(value, { stream: true });
            if (buffer.length > 8 * 1024 * 1024) throw Error("协作事件数据超出上限");
            for (let separator = /\r?\n\r?\n/.exec(buffer); separator; separator = /\r?\n\r?\n/.exec(buffer)) {
              const lines = buffer.slice(0, separator.index).split(/\r?\n/);
              buffer = buffer.slice(separator.index + separator[0].length);
              const event = lines.find(line => line.startsWith("event:"))?.slice(6).trim();
              if (event === "revoked") {
                notify({ type: "revoked" });
                return;
              }
              if (event === "auth_expired") {
                notify({ type: "error", message: "Steplume 登录已失效，请重新登录" });
                return;
              }
              if (event === "snapshot") {
                const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart());
                const snapshot = JSON.parse(data.join("\n")) as CollabSnapshot;
                if (snapshot.thread.id !== id) throw Error("协作事件与任务不匹配");
                cursor = lines.find(line => line.startsWith("id:"))?.slice(3).trim() ?? "";
                notify({ type: "snapshot", snapshot });
              }
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ConnectorHttpError) {
          if (error.status === 403 || error.status === 404) {
            notify({ type: "revoked" });
            return;
          }
          if (error.status === 401) {
            notify({ type: "error", message: errorMessage(error) });
            return;
          }
        }
      } finally {
        attempt.abort();
        if (idle) clearTimeout(idle);
      }
      try {
        await delay(backoff, undefined, { signal });
      } catch {
        return;
      }
      backoff = Math.min(backoff * 2, 8_000);
    }
  }

  return {
    disconnect,
    async listProjects() {
      return (await json<{ items: CollabProject[] }>("/collab/projects")).items;
    },
    createProject: (name: string) => json<CollabProject>("/collab/projects", request("POST", { name })),
    getProject: (id: string) => json<CollabProjectDetails>(projectPath(id)),
    setMember: (id: string, username: string, role: string) =>
      json<CollabMember>(projectPath(id) + "/members", request("PUT", { username, role })),
    removeMember: (id: string, member: number) =>
      empty(projectPath(id) + "/members/" + integer(member), { method: "DELETE" }),
    createThread: (id: string, title: string) =>
      json<CollabThread>(projectPath(id) + "/threads", request("POST", { title })),
    getThread: (id: string, before?: number) =>
      json<CollabSnapshot>(threadPath(id) + (before === undefined ? "" : "?before=" + integer(before, 0))),
    sendMessage: (id: string, text: string, requestId: string, fileIds: string[] = []) =>
      json<{ id: number }>(threadPath(id) + "/messages", request("POST", { text, client_request_id: requestId, file_ids: fileIds })),
    publishLocalTeam: (id: string, text: string, result: string, requestId: string) =>
      json<{ id: number }>(threadPath(id) + "/local-team-results", request("POST", { text, result, client_request_id: requestId })),
    reply: (id: string, turn: number, input: Parameters<CollabApi["reply"]>[2]) =>
      empty(threadPath(id) + "/turns/" + integer(turn) + "/input", request("POST", input)),
    updateCard: (id: string, input: Parameters<CollabApi["updateCard"]>[1]) =>
      json<CollabThread>(threadPath(id) + "/card", request("PATCH", input)),
    stopTurn: (id: string, turn: number) =>
      json<{ id: number }>(threadPath(id) + "/turns/" + integer(turn) + "/stop", { method: "POST" }),
    retryTurn: (id: string, turn: number, requestId: string) =>
      json<{ id: number }>(threadPath(id) + "/turns/" + integer(turn) + "/retry",
        request("POST", { client_request_id: requestId })),
    fetchArtifact: (id: string, artifact: number) => account.authenticatedBinary(
      threadPath(id) + "/artifacts/" + integer(artifact), "文件超过 32 MB",
    ),
    listProjectFiles: (id: string, query = "", offset = 0) => {
      if (typeof query !== "string") throw Error("搜索关键词无效");
      const params = new URLSearchParams({ q: query.trim().slice(0, 180), offset: String(integer(offset, 0)) });
      return json<CollabProjectFiles>(projectPath(id) + "/files?" + params);
    },
    async uploadProjectFile(id: string, name: string, requestId: string, bytes: number,
      body: ReadableStream<Uint8Array>, signal: AbortSignal) {
      const params = new URLSearchParams({ name, client_request_id: requestId });
      const init: RequestInit & { duplex: "half" } = {
        method: "POST", headers: { "content-type": "application/octet-stream", "content-length": String(bytes) },
        body, signal, duplex: "half",
      };
      const response = await account.authenticatedStream(projectPath(id) + "/files?" + params, init, 5 * 60_000);
      return await response.json() as CollabProjectFile;
    },
    fetchProjectFile: (project: string, file: string) => account.authenticatedBinary(
      projectPath(project) + "/files/" + resourceId(file) + "/content", "文件超过 32 MB",
    ),
    getProjectFile: (project: string, file: string) => json<CollabProjectFile>(projectPath(project) + "/files/" + resourceId(file)),
    removeProjectFile: (project: string, file: string) =>
      empty(projectPath(project) + "/files/" + resourceId(file), { method: "DELETE" }),
    archiveArtifact: (thread: string, artifact: number) => json<CollabProjectFile>(
      threadPath(thread) + "/artifacts/" + integer(artifact) + "/archive", { method: "POST" },
    ),
    getRepository: (project: string) => json<CollabRepository>(projectPath(project) + "/repository"),
    bindRepository: (project: string, repository: string, branch: string) => json<CollabRepository>(
      projectPath(project) + "/repository", request("PUT", { repository, branch }),
    ),
    listRepoJobs: (thread: string) => json<{ items: CollabRepoJob[] }>(repoJobs(thread)),
    startRepoJob: (thread: string, input: CollabRepoJobInput) => json<CollabRepoJob>(repoJobs(thread), request("POST", input)),
    getRepoJob: (thread: string, id: string) => json<CollabRepoJob>(repoJob(thread, id)),
    cancelRepoJob: (thread: string, id: string) => empty(repoJob(thread, id) + "/cancel", { method: "POST" }),
    fetchRepoPatch: (thread: string, id: string) => account.authenticatedBinary(repoJob(thread, id) + "/patch"),
    publishRepoJob: (thread: string, id: string, digest: string) => json<CollabRepoJob>(
      repoJob(thread, id) + "/draft-pr", request("POST", { patch_digest: digest }),
    ),
    subscribe(id: string, token: string) {
      resourceId(id);
      if (typeof token !== "string" || !/^[a-f0-9-]{36}$/.test(token)) throw Error("订阅编号无效");
      disconnect();
      const controller = new AbortController();
      watch = { token, controller };
      void stream(id, token, controller.signal).finally(() => {
        if (watch?.controller === controller) watch = undefined;
      });
    },
    unsubscribe(token: string) {
      if (watch?.token === token) disconnect();
    },
  };
}
