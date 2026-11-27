import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type {
  UpdatePhase,
  UpdateSignature,
  UpdateState,
} from "../contracts";

export interface ReleaseNotice {
  version: string;
  channel: string;
}

export type UpdateEvent =
  | { type: "disabled"; reason: string }
  | { type: "checking" }
  | { type: "up-to-date"; at: number }
  | { type: "available"; version: string; notes?: string }
  | {
      type: "downloading";
      percent?: number;
      transferred?: number;
      total?: number;
      bytesPerSecond?: number;
    }
  | { type: "verifying" }
  | {
      type: "downloaded";
      version: string;
      notes?: string;
      at: number;
      signature: UpdateSignature;
    }
  | { type: "scheduled" }
  | { type: "unscheduled" }
  | { type: "installing" }
  | { type: "error"; message: string; at: number };

export function createUpdateState(
  currentVersion: string,
  phase: UpdatePhase = "idle",
  reason?: string,
): UpdateState {
  return { phase, currentVersion, ...(reason ? { reason } : {}) };
}

export function reduce(state: UpdateState, event: UpdateEvent): UpdateState {
  switch (event.type) {
    case "disabled":
      return { ...state, phase: "disabled", reason: event.reason, error: undefined };
    case "checking":
      return {
        ...state,
        phase: "checking",
        error: undefined,
        reason: undefined,
        checkedAt: Date.now(),
      };
    case "up-to-date":
      return {
        ...state,
        phase: "up-to-date",
        version: undefined,
        notes: undefined,
        progress: undefined,
        error: undefined,
        checkedAt: event.at,
      };
    case "available":
      return {
        ...state,
        phase: "available",
        version: event.version,
        notes: event.notes,
        progress: 0,
        error: undefined,
        checkedAt: Date.now(),
      };
    case "downloading":
      return {
        ...state,
        phase: "downloading",
        progress: event.percent ?? state.progress ?? 0,
        transferred: event.transferred,
        total: event.total,
        bytesPerSecond: event.bytesPerSecond,
        error: undefined,
      };
    case "verifying":
      return { ...state, phase: "verifying", progress: 100, error: undefined };
    case "downloaded":
      return {
        ...state,
        phase: "ready",
        version: event.version,
        notes: event.notes ?? state.notes,
        progress: 100,
        bytesPerSecond: undefined,
        checkedAt: event.at,
        signature: event.signature,
        error: undefined,
      };
    case "scheduled":
      return state.phase === "ready"
        ? { ...state, phase: "scheduled", error: undefined }
        : state;
    case "unscheduled":
      return state.phase === "scheduled"
        ? { ...state, phase: "ready" }
        : state;
    case "installing":
      return ["ready", "scheduled"].includes(state.phase)
        ? {
            ...state,
            phase: "installing",
            progress: 100,
            bytesPerSecond: undefined,
            error: undefined,
          }
        : state;
    case "error":
      return {
        ...state,
        phase: "error",
        error: event.message,
        bytesPerSecond: undefined,
        checkedAt: event.at,
      };
  }
}

export function describeUpdateError(error: unknown): string {
  const raw =
    error instanceof Error
      ? `${(error as Error & { code?: string }).code ?? ""} ${error.message}`
      : String(error ?? "");
  const text = raw.toLowerCase();
  if (
    text.includes("invalid_signature") ||
    text.includes("not signed by the application owner") ||
    text.includes("签名")
  )
    return "安装包签名校验失败，已保留当前版本。请联系管理员重新发布。";
  if (
    text.includes("sha512") ||
    text.includes("checksum") ||
    text.includes("hash mismatch")
  )
    return "安装包校验失败，已保留当前版本。请重试下载。";
  if (
    text.includes("enospc") ||
    text.includes("no space") ||
    text.includes("disk full")
  )
    return "磁盘空间不足，无法保存更新。请清理空间后重试。";
  if (
    text.includes("enotfound") ||
    text.includes("econnrefused") ||
    text.includes("econnreset") ||
    text.includes("etimedout") ||
    text.includes("err_internet_disconnected") ||
    text.includes("net::") ||
    text.includes("network")
  )
    return "网络不可用，检查更新失败。请检查网络后重试。";
  if (
    text.includes("channel_file_not_found") ||
    text.includes(" 404") ||
    text.includes("status code 404")
  )
    return "未找到更新清单，请稍后重试。";
  if (text.includes("eacces") || text.includes("eperm"))
    return "没有权限写入更新缓存或安装目录，请联系管理员。";
  return "更新暂时失败，已保留当前版本。请稍后重试。";
}

export function progressPercent(transferred: number, total: number): number {
  if (!Number.isFinite(transferred) || !Number.isFinite(total) || total <= 0)
    return 0;
  return Math.max(0, Math.min(100, Math.floor((transferred * 100) / total)));
}

export function nextCheckDelay(
  intervalMs: number,
  random: () => number = Math.random,
): number {
  const value = Math.max(0, Math.min(0.999999, random()));
  return Math.round(intervalMs * (0.9 + value * 0.2));
}

export async function sha512Base64(file: string): Promise<string> {
  const hash = createHash("sha512");
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve());
  });
  return hash.digest("base64");
}

export function checksumMatches(actual: string, expected: string): boolean {
  const normalize = (value: string) => {
    const text = value.trim();
    if (/^[0-9a-f]{128}$/i.test(text))
      return Buffer.from(text, "hex").toString("base64");
    return text;
  };
  return normalize(actual) === normalize(expected);
}

export function parseSignatureJson(raw: string): {
  status?: string;
  subject?: string;
} {
  try {
    const value = JSON.parse(raw.trim()) as Record<string, unknown>;
    if (!value || typeof value !== "object") return {};
    return {
      status:
        typeof value.Status === "string" ? value.Status.trim() : undefined,
      subject:
        typeof value.Subject === "string" ? value.Subject.trim() : undefined,
    };
  } catch {
    return {};
  }
}

export function publisherMatches(
  expected: string[],
  status: string | undefined,
  subject: string | undefined,
): { ok: boolean; missing?: string[] } {
  const names = expected.map((x) => x.trim()).filter(Boolean);
  if (!names.length) return { ok: true };
  if (!status || status.toLowerCase() !== "valid")
    return { ok: false, missing: names };
  const text = (subject ?? "").toLowerCase();
  const missing = names.filter((name) => !text.includes(name.toLowerCase()));
  return missing.length ? { ok: false, missing } : { ok: true };
}

export function isAllowedUpdateUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.protocol === "https:") return true;
    return (
      url.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

function cleanNotes(value: string): string {
  const text = value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>\s*<p[^>]*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.slice(0, 8000);
}

export function normalizeNotes(value: unknown): string | undefined {
  let text = "";
  if (typeof value === "string") text = value;
  else if (Array.isArray(value))
    text = value
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && "note" in item) {
          const note = (item as { note?: unknown }).note;
          return typeof note === "string" ? note : "";
        }
        return "";
      })
      .filter(Boolean)
      .join("\n\n");
  const cleaned = cleanNotes(text);
  return cleaned || undefined;
}

const versionPattern = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export function parseReleaseNotice(
  data: string,
  channel: string,
): ReleaseNotice | undefined {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const version =
    typeof row.version === "string" ? row.version.trim() : "";
  const noticeChannel =
    typeof row.channel === "string" && row.channel.trim()
      ? row.channel.trim()
      : "latest";
  if (!versionPattern.test(version) || noticeChannel !== channel)
    return undefined;
  return { version, channel: noticeChannel };
}

export function createSseParser(
  onEvent: (event: string, data: string) => void,
): (chunk: string) => void {
  let buffer = "";
  return (chunk: string) => {
    buffer += chunk;
    if (buffer.length > 1_000_000) buffer = buffer.slice(-100_000);
    for (;;) {
      const boundary = /\r?\n\r?\n/.exec(buffer);
      if (!boundary) break;
      const block = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary[0].length);
      let event = "message";
      const data: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (!line || line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        let payload = colon < 0 ? "" : line.slice(colon + 1);
        if (payload.startsWith(" ")) payload = payload.slice(1);
        if (field === "event") event = payload;
        else if (field === "data") data.push(payload);
      }
      if (data.length) onEvent(event, data.join("\n"));
    }
  };
}