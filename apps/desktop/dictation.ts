import type { DictationFailure, DictationPermission } from "../../packages/contracts/dictation";
import { retryableDictation } from "../../packages/contracts/dictation";

/** 与后端 `MAX_SECONDS` 对齐：到点自动停止，避免录完才被拒。 */
export const maxRecordingMs = 120_000;

/** 桌面端可用的录音格式，按优先级挑选浏览器实际支持的那一个。 */
const preferredTypes = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];

export class DictationError extends Error {
  constructor(
    readonly code: DictationFailure,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "DictationError";
  }
}

export interface DictationClip {
  /** 本次录音编号：转写结果按它回传。 */
  id: string;
  mime: string;
  bytes: Uint8Array;
  durationMs: number;
}

export interface DictationSession {
  id: string;
  startedAt: number;
  /** 停止录音并收齐最后一段数据。 */
  stop(): Promise<DictationClip>;
  /** 放弃本次录音并立即释放麦克风。 */
  cancel(): void;
}

function release(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

function chosenType() {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
  return preferredTypes.find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
}

function newId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return "d-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
}

function mediaFailure(error: unknown, status: DictationPermission): DictationError {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    return status === "denied" || status === "restricted"
      ? new DictationError("permission", "系统未允许本应用使用麦克风，请在 Windows 设置的隐私与安全性中开启")
      : new DictationError("permission", "未获得麦克风权限，请在系统设置中允许后重试");
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError")
    return new DictationError("device", "没有检测到可用的麦克风");
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError")
    return new DictationError("device", "麦克风无法使用，可能被其他程序占用");
  return new DictationError("device", "麦克风启动失败，请检查设备后重试");
}

/**
 * 申请麦克风并开始录音。
 *
 * 先通过主进程确认系统权限状态并「上膛」——主窗口只在这之后的短时间内
 * 放行音频采集；录音结束、取消或页面卸载都会立刻停止音轨。
 */
export async function beginDictation(): Promise<DictationSession> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
    throw new DictationError("device", "当前系统不支持录音");

  let permission: DictationPermission = "unknown";
  try {
    permission = (await window.desk.dictationArm()).microphone;
  } catch {}
  if (permission === "denied" || permission === "restricted")
    throw new DictationError("permission", "系统未允许本应用使用麦克风，请在 Windows 设置的隐私与安全性中开启");

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    throw mediaFailure(error, permission);
  }

  const mime = chosenType();
  let recorder: MediaRecorder;
  try {
    recorder = mime
      ? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 64_000 })
      : new MediaRecorder(stream);
  } catch {
    release(stream);
    throw new DictationError("device", "无法开始录音，请检查麦克风后重试");
  }

  const id = newId();
  const startedAt = Date.now();
  const chunks: Blob[] = [];
  let settled: Promise<DictationClip> | undefined;
  const onPageHide = () => {
    try {
      recorder.stop();
    } catch {}
    release(stream);
  };
  window.addEventListener("pagehide", onPageHide, { once: true });
  const cleanup = () => {
    window.removeEventListener("pagehide", onPageHide);
    release(stream);
  };

  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size) chunks.push(event.data);
  };
  try {
    // 250ms 一片：停止时最后一片也能收齐，不用等整段缓冲
    recorder.start(250);
  } catch {
    cleanup();
    throw new DictationError("device", "无法开始录音，请检查麦克风后重试");
  }

  function stop(): Promise<DictationClip> {
    if (settled) return settled;
    settled = new Promise<DictationClip>((resolve, reject) => {
      const fail = () => {
        cleanup();
        reject(new DictationError("device", "录音没有保存成功，请重新录制"));
      };
      if (recorder.state === "inactive") {
        fail();
        return;
      }
      recorder.onstop = async () => {
        cleanup();
        const type = recorder.mimeType || chunks[0]?.type || "audio/webm";
        const blob = new Blob(chunks, { type });
        if (!blob.size) {
          reject(new DictationError("empty", "没有录到声音，请重新录制"));
          return;
        }
        resolve({
          id,
          mime: type,
          bytes: new Uint8Array(await blob.arrayBuffer()),
          durationMs: Math.max(0, Date.now() - startedAt),
        });
      };
      recorder.onerror = fail;
      try {
        recorder.stop();
      } catch {
        fail();
      }
    });
    return settled;
  }

  function cancel() {
    window.removeEventListener("pagehide", onPageHide);
    recorder.ondataavailable = null;
    recorder.onstop = null;
    recorder.onerror = null;
    try {
      if (recorder.state !== "inactive") recorder.stop();
    } catch {}
    release(stream);
  }

  return { id, startedAt, stop, cancel };
}

/** 把录好的音频交给主进程转写，返回要插入草稿的纯文本。 */
export async function requestDictation(clip: DictationClip, draft: string): Promise<string> {
  const result = await window.desk.dictationTranscribe({
    id: clip.id,
    draft,
    mime: clip.mime,
    bytes: clip.bytes,
  });
  if (result.ok) return result.text;
  throw new DictationError(result.code, result.message, retryableDictation(result.code));
}

export function formatDuration(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return total >= 60
    ? Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0")
    : "0:" + String(total).padStart(2, "0");
}

export function asDictationError(error: unknown): DictationError {
  return error instanceof DictationError
    ? error
    : new DictationError("service", "语音转写失败，请稍后重试", true);
}
