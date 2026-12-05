import { useEffect, useRef, useState } from "react";
import { mediaTime, type MediaPreviewRequest, type MediaPreviewSource } from "../../packages/contracts/media";
import "./task-media.css";

export function TaskMediaPreview({ request, load, close }: {
  request: MediaPreviewRequest;
  load: (request: MediaPreviewRequest) => Promise<MediaPreviewSource>;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState<(Omit<MediaPreviewSource, "bytes"> & { url: string })>();
  const [error, setError] = useState("");
  const start = "startMs" in request ? request.startMs : undefined;
  useEffect(() => { ref.current?.showModal(); }, []);
  useEffect(() => {
    let disposed = false;
    let url: string | undefined;
    void load(request).then(({ bytes, ...meta }) => {
      if (disposed) return;
      const buffer = new Uint8Array(bytes).buffer;
      url = URL.createObjectURL(new Blob([buffer], { type: meta.mime }));
      setSource({ ...meta, url });
    }).catch((reason: unknown) => {
      if (!disposed) setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': Error: /, "") : "无法打开媒体原文件");
    });
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [load, request]);
  const seek = (element: HTMLMediaElement) => {
    if (start !== undefined && Number.isFinite(start)) {
      const time = Math.max(0, start / 1000);
      element.currentTime = Number.isFinite(element.duration) ? Math.min(time, element.duration) : time;
    }
  };
  const unsupported = () => setError("系统播放器无法解码此文件，可尝试导出为 H.264 MP4 或标准 MP3 后重试。");
  return <dialog ref={ref} className="task-media-preview" aria-label="媒体预览"
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><strong>{source?.name ?? "媒体预览"}</strong><button type="button" onClick={close} aria-label="关闭媒体预览">关闭</button></header>
    {error && <p role="alert">{error}</p>}
    {!error && !source && <p role="status">正在打开原文件…</p>}
    {source?.kind === "image" && <img src={source.url} alt={source.name} onError={unsupported} />}
    {source?.kind === "audio" && <audio src={source.url} controls preload="metadata"
      onLoadedMetadata={event => seek(event.currentTarget)} onError={unsupported} />}
    {source?.kind === "video" && <video src={source.url} controls preload="metadata"
      onLoadedMetadata={event => seek(event.currentTarget)} onError={unsupported} />}
    {start !== undefined && source?.kind !== "image" && source && <small>引用位置 {mediaTime(start)}</small>}
  </dialog>;
}
