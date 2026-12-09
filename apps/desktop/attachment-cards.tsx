/**
 * 附件卡片：草稿阶段与历史回显共用同一套样式。
 *
 * 只展示主进程给出的信息；图片缩略图按需读取副本字节，不把原文件路径带进界面。
 */

import { useEffect, useRef, useState } from "react";
import type { MediaPreviewRequest, MediaPreviewSource } from "../../packages/contracts/media";

export type AttachmentKind = "image" | "audio" | "video";

export interface AttachmentCard {
  /** 草稿里用来区分卡片；历史回显直接用附件 ID。 */
  key: string;
  id?: string;
  name: string;
  size: number;
  kind?: AttachmentKind;
  mime?: string;
  readable?: boolean;
  state: "adding" | "ready" | "error";
  error?: string;
}

function sizeText(bytes: number) {
  if (!bytes) return "";
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  return Math.max(1, Math.round(bytes / 1024)) + " KB";
}

type FileTone = "doc" | "sheet" | "slide" | "pdf" | "archive" | "image" | "audio" | "video" | "file";

/** 按扩展名给图标配色：Word 蓝、Excel 绿、PDF 红，其余按文件类别。 */
function fileTone(item: AttachmentCard): FileTone {
  const ext = /\.([a-z0-9]{1,6})$/i.exec(item.name)?.[1]?.toLowerCase() ?? "";
  if (["doc", "docx", "rtf", "odt", "wps"].includes(ext)) return "doc";
  if (["xls", "xlsx", "csv", "et"].includes(ext)) return "sheet";
  if (["ppt", "pptx", "dps"].includes(ext)) return "slide";
  if (ext === "pdf") return "pdf";
  if (["zip", "rar", "7z", "gz", "tar", "bz2"].includes(ext)) return "archive";
  if (item.kind === "image") return "image";
  if (item.kind === "audio") return "audio";
  if (item.kind === "video") return "video";
  return "file";
}

function FileGlyph(props: { item: AttachmentCard }) {
  const tone = fileTone(props.item);
  const page = (
    <>
      <path d="M4.3 2h4.4l3 3v9H4.3z" />
      <path d="M8.7 2v3.2h3" />
    </>
  );
  return (
    <span className={"attachment-glyph attachment-glyph-" + tone} aria-hidden="true">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25"
        strokeLinecap="round" strokeLinejoin="round">
        {tone === "archive" ? (
          <>
            <path d="M2.9 5.4h10.2v8.1H2.9z" />
            <path d="M2.4 3h11.2v2.4H2.4z" />
            <path d="M6.6 7.6h2.8" />
          </>
        ) : tone === "image" ? (
          <>
            <rect x="2.6" y="3" width="10.8" height="10" rx="1.4" />
            <circle cx="6" cy="6.4" r="1" />
            <path d="m3.2 11.4 3-2.8 2.2 2 1.6-1.2 2.3 2.1" />
          </>
        ) : tone === "audio" ? (
          <>
            <path d="M6.5 11.3V4.4l4.8-1.1v6.5" />
            <circle cx="5.4" cy="11.5" r="1.2" />
            <circle cx="10.2" cy="10.2" r="1.2" />
          </>
        ) : tone === "video" ? (
          <>
            <rect x="2.8" y="3.4" width="10.4" height="9.2" rx="1.4" />
            <path d="m6.8 6.1 3.1 1.9-3.1 1.9z" fill="currentColor" stroke="none" />
          </>
        ) : tone === "sheet" ? (
          <>
            {page}
            <path d="M5.9 8.1h4.6M5.9 10.2h4.6M8.2 8.1v4.2" />
          </>
        ) : (
          <>
            {page}
            <path d="M6.1 8.2h4.2M6.1 10.4h3" />
          </>
        )}
      </svg>
    </span>
  );
}

export function AttachmentCards(props: {
  items: AttachmentCard[];
  runId?: string;
  onRemove?: (key: string) => void;
  onPreview?: (item: AttachmentCard) => void;
  onSave?: (item: AttachmentCard) => void;
  /** 草稿卡片不展示文件大小，保持紧凑。 */
  showSize?: boolean;
  /** 图片缩略图：按附件 ID 读取副本。 */
  loadThumb?: (request: MediaPreviewRequest) => Promise<MediaPreviewSource>;
}) {
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const thumbsRef = useRef(thumbs);
  thumbsRef.current = thumbs;
  /** 已发起、尚未完成的缩略图请求，避免每次重渲染重复读取。 */
  const inflight = useRef(new Set<string>());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    for (const item of props.items) {
      if (!item.id || item.kind !== "image" || item.state !== "ready") continue;
      if (thumbs[item.id] || inflight.current.has(item.id) || !props.loadThumb) continue;
      const id = item.id;
      inflight.current.add(id);
      props
        .loadThumb({ attachmentId: id, ...(props.runId ? { runId: props.runId } : {}) })
        .then((source) => {
          inflight.current.delete(id);
          if (!mounted.current) return;
          const url = URL.createObjectURL(new Blob([new Uint8Array(source.bytes)], { type: source.mime }));
          setThumbs((current) => {
            if (current[id]) {
              URL.revokeObjectURL(url);
              return current;
            }
            return { ...current, [id]: url };
          });
        })
        .catch(() => {
          inflight.current.delete(id);
        });
    }
  }, [props.items, props.runId, props.loadThumb, thumbs]);

  useEffect(
    () => () => {
      for (const url of Object.values(thumbsRef.current)) URL.revokeObjectURL(url);
    },
    [],
  );

  // 卡片被移除后回收对应的缩略图地址
  useEffect(() => {
    const live = new Set(props.items.flatMap((item) => (item.id ? [item.id] : [])));
    setThumbs((current) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [id, url] of Object.entries(current)) {
        if (live.has(id)) next[id] = url;
        else {
          URL.revokeObjectURL(url);
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [props.items]);

  if (!props.items.length) return null;
  return (
    <ul className="attachment-cards" aria-label="本轮附件">
      {props.items.map((item) => {
        const thumb = item.id ? thumbs[item.id] : undefined;
        const media = item.kind === "image" || item.kind === "audio" || item.kind === "video";
        const note =
          item.state === "adding"
            ? "正在添加…"
            : item.state === "error"
              ? item.error || "添加失败"
              : item.readable === false
                ? "助手暂无法读取内容"
                : "";
        const meta = [props.showSize === false ? "" : sizeText(item.size), note].filter(Boolean).join(" · ");
        return (
          <li
            key={item.key}
            className="attachment-card"
            data-state={item.state}
            data-kind={item.kind ?? "file"}
          >
            {thumb ? (
              <img className="attachment-thumb" src={thumb} alt="" />
            ) : (
              <FileGlyph item={item} />
            )}
            <span className="attachment-body">
              <span className="attachment-name" title={item.name}>{item.name}</span>
              {meta && <span className="attachment-meta">{meta}</span>}
            </span>
            {item.state === "ready" && item.id && (
              <span className="attachment-actions">
                {media && props.onPreview && (
                  <button type="button" onClick={() => props.onPreview?.(item)}>
                    预览
                  </button>
                )}
                {props.onSave && (
                  <button type="button" onClick={() => props.onSave?.(item)}>
                    另存为
                  </button>
                )}
              </span>
            )}
            {props.onRemove && (
              <button
                type="button"
                className="attachment-remove"
                aria-label={"移除附件 " + item.name}
                title={item.state === "adding" ? "取消添加" : "移除附件"}
                onClick={() => props.onRemove?.(item.key)}
              >
                ×
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
