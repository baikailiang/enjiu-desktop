import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import type { MediaAnalysis, MediaKind, MediaStatus, TaskMedia } from "../../packages/contracts/media";
import type { createConnectorService } from "./connector-service";
import { ConnectorHttpError } from "./connector-service";

export type MediaInput = { id: string; name: string; path: string; kind: MediaKind };
type RemoteStatus = {
  id: string; kind: MediaKind; state: "queued" | "processing" | "ready" | "failed" | "cancelled";
  progress: number; message: string; result?: MediaAnalysis;
};

export async function prepareTaskMedia(
  files: MediaInput[], owner: string, connection: ReturnType<typeof createConnectorService>,
  signal: AbortSignal, onStatus: (id: string, status: MediaStatus) => void,
  remember: (id: string, file: MediaInput) => Promise<void>,
): Promise<TaskMedia[]> {
  const items = files.map(file => ({ file, id: randomUUID().replaceAll("-", "") }));
  for (const { id, file } of items)
    onStatus(id, { name: file.name, state: "waiting", progress: 0, message: "等待上传" });
  async function processFile(file: MediaInput, id: string): Promise<TaskMedia> {
    const base = { id, name: file.name, kind: file.kind };
    const path = "/desktop-media/" + id;
    let lastStatus: MediaStatus | undefined;
    const report = (state: MediaStatus["state"], progress: number, message: string) => {
      if (lastStatus?.state === state && lastStatus.progress === progress && lastStatus.message === message) return;
      lastStatus = { name: file.name, state, progress, message };
      onStatus(id, lastStatus);
    };
    const cancel = () => {
      if (connection.owner() === owner)
        void connection.authenticatedVoid(path, { method: "DELETE" }).catch(() => {});
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await remember(id, file);
      signal.throwIfAborted();
      report("uploading", 0, "正在上传");
      let last = 0;
      let status = await connection.authenticatedUpload<RemoteStatus>(
        path + "?" + new URLSearchParams({ filename: file.name }),
        file.path,
        (loaded, total) => {
          const percent = total > 0 ? Math.floor(100 * loaded / total) : 100;
          if (percent >= last + 5 || percent === 100) {
            last = percent;
            report("uploading", percent, "正在上传");
          }
        },
        { signal, expectedOwner: owner },
      );
      while (status.state === "queued" || status.state === "processing") {
        report(status.state, status.progress, status.message);
        await delay(1500, undefined, { signal });
        if (connection.owner() !== owner) throw Error("Steplume 账号已变化");
        try {
          status = await connection.authenticatedJson<RemoteStatus>(path, { signal });
        } catch (error) {
          if (error instanceof ConnectorHttpError || signal.aborted || connection.owner() !== owner) throw error;
          await delay(3000, undefined, { signal });
        }
      }
      if (status.id !== id || status.kind !== file.kind) throw Error("媒体解析返回了无效标识");
      if (status.state !== "ready" || !status.result?.evidence.length) throw Error(status.message || "未解析到可用内容");
      const warning = status.result.warnings.join("；");
      report("ready", 100, warning ? "解析完成 · " + warning : status.message);
      return { ...base, analysis: status.result };
    } catch (error) {
      signal.throwIfAborted();
      const message = error instanceof ConnectorHttpError && error.status === 404
        ? "服务端尚未开通媒体解析，请联系管理员"
        : error instanceof Error ? error.message : "媒体解析失败";
      report("failed", 0, message);
      cancel();
      return { ...base, error: message };
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  // Limit simultaneous uploads for the task while preserving attachment order.
  const groups = [items.filter((_, index) => index % 2 === 0), items.filter((_, index) => index % 2 === 1)];
  const lanes = await Promise.allSettled(groups.map(async group => {
    const files = [];
    for (const { file, id } of group) {
      signal.throwIfAborted();
      files.push(await processFile(file, id));
    }
    return files;
  }));
  const results = lanes.flatMap(lane => {
    if (lane.status === "rejected") throw lane.reason;
    return lane.value;
  });
  return items.map(({ id }) => results.find(file => file.id === id)!);
}
