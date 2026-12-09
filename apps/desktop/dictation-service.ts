import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  DictationFailure,
  DictationRequest,
  DictationResult,
} from "../../packages/contracts/dictation";
import { ConnectorHttpError, type createConnectorService } from "./connector-service";

/** 与后端 `desktop_dictation` 的上限保持一致；超了不必上传。 */
export const dictationLimit = 8 * 1024 * 1024;

const suffixes: Record<string, string> = {
  "audio/webm": ".webm",
  "audio/ogg": ".ogg",
  "audio/mp4": ".m4a",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/mpeg": ".mp3",
};

export interface DictationServiceOptions {
  connection: ReturnType<typeof createConnectorService>;
  /** 临时录音的落盘目录，上传结束即删除。 */
  tempDir: string;
  /** 安全中心的外发规则：off 直接发，ask 先确认，block 拒绝。 */
  security: () => "off" | "ask" | "block";
  /** 向用户确认「录音要外发到当前 Steplume 服务」。 */
  confirm: () => Promise<boolean>;
}

function failure(id: string, code: DictationFailure, message: string): DictationResult {
  return { ok: false, id, code, message };
}

function httpFailure(error: ConnectorHttpError, id: string): DictationResult {
  const detail = error.message;
  switch (error.status) {
    case 401:
      return failure(id, "login", "Steplume 登录已失效，请重新登录");
    case 404:
      return failure(id, "service", "服务端尚未开通语音输入，请联系管理员");
    case 413:
      return failure(id, "too_large", detail || "录音过长，请分段录制");
    case 415:
      return failure(id, "format", detail || "录音格式不支持，请更新桌面端后重试");
    case 422:
      return failure(id, "empty", detail || "未识别到语音，请重新录制");
    case 429:
      return failure(id, "busy", detail || "语音识别服务正忙，请稍后重试");
    case 503:
      return failure(id, "service", detail || "语音识别服务暂时不可用，请稍后重试");
    default:
      return failure(id, "service", detail || "语音转写失败，请稍后重试");
  }
}

/** 桌面主进程的听写通道：收录音字节 → 临时文件 → Steplume 上传 → 纯文本。 */
export function createDictationService(options: DictationServiceOptions) {
  const pending = new Map<string, AbortController>();

  async function transcribe(request: DictationRequest): Promise<DictationResult> {
    const id = typeof request?.id === "string" ? request.id : "";
    if (!/^[a-z0-9-]{8,64}$/i.test(id))
      return failure(id, "format", "录音编号无效，请重新录制");
    if (pending.has(id))
      return failure(id, "busy", "这段录音正在转写，请稍候");

    const raw: unknown = request.bytes;
    const bytes =
      raw instanceof Uint8Array ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : undefined;
    if (!bytes?.length) return failure(id, "empty", "没有录到声音，请重新录制");
    if (bytes.length > dictationLimit) return failure(id, "too_large", "录音超过 8 MB，请分段录制");

    const owner = options.connection.owner();
    if (!owner) return failure(id, "login", "请先登录 Steplume 账号");

    const policy = options.security();
    if (policy === "block")
      return failure(id, "blocked", "安全中心已禁止把录音发送到外部服务");
    if (policy === "ask" && !(await options.confirm()))
      return failure(id, "cancelled", "");

    const controller = new AbortController();
    pending.set(id, controller);
    const suffix =
      suffixes[String(request.mime ?? "").split(";")[0].trim().toLowerCase()] ?? ".webm";
    const file = join(options.tempDir, "dictation-" + id + suffix);
    try {
      await writeFile(file, bytes, { mode: 0o600 });
      const body = await options.connection.authenticatedUpload<{ text?: unknown }>(
        "/desktop-dictation/transcribe?" +
          new URLSearchParams({ filename: "dictation" + suffix }),
        file,
        undefined,
        { signal: controller.signal, expectedOwner: owner },
      );
      if (controller.signal.aborted || options.connection.owner() !== owner)
        return failure(id, "cancelled", "");
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (!text) return failure(id, "empty", "未识别到语音，请重新录制");
      return { ok: true, id, text };
    } catch (error) {
      if (controller.signal.aborted) return failure(id, "cancelled", "");
      if (options.connection.owner() !== owner || (error instanceof Error && error.message.includes("账号已变化")))
        return failure(id, "login", "Steplume 账号已变化，请重新登录");
      if (error instanceof ConnectorHttpError) return httpFailure(error, id);
      return failure(
        id,
        "network",
        error instanceof Error && error.message ? error.message : "无法连接 Steplume 服务，请检查网络",
      );
    } finally {
      pending.delete(id);
      await unlink(file).catch(() => undefined);
    }
  }

  function cancel(id: string) {
    if (typeof id !== "string") return;
    pending.get(id)?.abort();
  }

  function cancelAll() {
    for (const controller of pending.values()) controller.abort();
    pending.clear();
  }

  return { transcribe, cancel, cancelAll, pending: () => pending.size };
}
