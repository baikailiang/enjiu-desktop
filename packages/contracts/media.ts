export const mediaFormats = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm",
} as const;

export const mediaExtensions = Object.keys(mediaFormats);
export const mediaSizeLimit = 32 * 1024 * 1024;
export const attachmentExtensions = ["txt", "md", "csv", "xlsx", "docx", "pdf", ...mediaExtensions];
export const attachmentFiles = new RegExp("\\.(" + attachmentExtensions.join("|") + ")$", "i");
export type MediaKind = "image" | "audio" | "video";

export function mediaFormat(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (!name.includes(".") || !Object.hasOwn(mediaFormats, ext)) return undefined;
  const mime = mediaFormats[ext as keyof typeof mediaFormats];
  return { mime, kind: mime.split("/")[0] as MediaKind };
}

export type MediaEvidence = {
  kind: "ocr" | "visual" | "speech";
  text: string;
  startMs: number | null;
  endMs: number | null;
  speaker: string | null;
};
export type MediaAnalysis = {
  durationMs: number | null;
  evidence: MediaEvidence[];
  warnings: string[];
  coverage: MediaEvidence["kind"][];
};
export type TaskMedia = {
  id: string;
  name: string;
  kind: MediaKind;
  analysis?: MediaAnalysis;
  error?: string;
};
export type MediaStatus = {
  name: string;
  state: "waiting" | "uploading" | "queued" | "processing" | "ready" | "failed";
  progress: number;
  message: string;
};
export type MediaPreviewRequest =
  | { ref: string }
  | { runId: string; mediaId: string; startMs?: number }
  /** 通用附件：草稿阶段只带附件 ID，历史回显再带 runId。 */
  | { attachmentId: string; runId?: string };
export type MediaPreviewSource = {
  name: string; mime: string; kind: MediaKind; bytes: Uint8Array;
};

export function mediaTime(ms: number) {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const part = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const rest = part(Math.floor(seconds / 60) % 60) + ":" + part(seconds % 60);
  return hours ? part(hours) + ":" + rest : rest;
}
