import { useEffect, useMemo, useRef, useState } from "react";
import type { FileViewerHandle, ViewerEvent } from "@file-viewer/react-full";
import FileViewer from "./file-viewer";
import { friendlyError } from "./feedback";
import { MaskIcon } from "./mask-icon";
import {
  installConversationPreviewStyles,
  isImagePreview,
  rememberPreviewFormat,
} from "./artifact-preview-conversation";
import "./artifact-preview.css";

/** 旧产物文件名带 uuid 后缀（如「Word 报告-02ce7280-….docx」），展示时去掉，保留扩展名。 */
function cleanArtifactName(name: string) {
  return name.replace(
    /-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[^.]+)?$/i,
    "$1",
  );
}

/**
 * 右侧文档预览：从资料库按 artifact 引用读取字节，复用资料库同一套 FileViewer 渲染。
 * 仅做展示，不修改文件内容；左侧边界可拖动调整宽度（通过 onResize 改上层栅格列宽）。
 */
export function ArtifactPreview({ id, title, format, dark, width, onResize, close, exportMarkdown, markdownExporting, conversationPreview = false }: {
  id: string;
  title: string;
  format?: string;
  dark: boolean;
  width?: number;
  onResize: (width: number) => void;
  close: () => void;
  exportMarkdown?: (id: string, format: "docx" | "pdf") => void;
  markdownExporting?: Set<string>;
  conversationPreview?: boolean;
}) {
  const [buffer, setBuffer] = useState<ArrayBuffer>();
  const [name, setName] = useState(title);
  const [error, setError] = useState("");
  const aside = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const viewer = useRef<FileViewerHandle | null>(null);
  const manualZoom = useRef(false);
  const pdfFrame = useRef<number | null>(null);
  const pdfRetry = useRef(0);
  const previewFormat = rememberPreviewFormat(format, name);
  const previewFormatRef = useRef(previewFormat);
  const syncPreviewRef = useRef<() => void>(() => undefined);
  const schedulePdfRef = useRef<() => void>(() => undefined);
  const viewerEventRef = useRef<(event: ViewerEvent) => void>(() => undefined);
  const loadCompleteRef = useRef<() => void>(() => undefined);
  previewFormatRef.current = previewFormat;

  useEffect(() => {
    let disposed = false;
    setBuffer(undefined);
    setError("");
    setName(cleanArtifactName(title));
    const apply = (bytes: Uint8Array, nextName?: string) => {
      if (disposed) return;
      const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      setBuffer(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer);
      if (nextName) setName(cleanArtifactName(nextName));
    };
    // 优先直接用库内内容渲染（文件被移动/删除也能看）；失败再回退到资料库文件
    void (window.desk.artifactBytes
      ? window.desk.artifactBytes(id).then(result => apply(result.buffer, result.name))
      : Promise.reject(new Error("fallback"))
    ).catch(() => window.desk.library.bytes("library:artifact:" + id)
      .then(result => apply(result.buffer, result.name))
    ).catch(reason => {
      if (!disposed) setError(friendlyError(reason, "无法读取该文档"));
    });
    return () => { disposed = true; };
  }, [id, title]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  useEffect(() => {
    manualZoom.current = false;
    pdfRetry.current = 0;
    if (conversationPreview) schedulePdfRef.current();
  }, [conversationPreview, previewFormat, buffer]);

  function cancelPdfFrame() {
    if (pdfFrame.current !== null) {
      cancelAnimationFrame(pdfFrame.current);
      pdfFrame.current = null;
    }
  }

  function correctPreviewFit() {
    if (!conversationPreview || manualZoom.current) return true;
    const handle = viewer.current;
    const root = body.current?.querySelector<HTMLElement>(".artifact-preview-viewer")?.shadowRoot;
    if (!handle || !root) return false;
    const state = handle.getViewState();
    const scale = Number(state?.scale ?? state?.zoom?.scale);
    if (!Number.isFinite(scale) || scale <= 0) return false;
    const format = previewFormatRef.current;
    if (format === "pdf") {
      const wrapper = root.querySelector<HTMLElement>(".pdf-wrapper");
      const page = root.querySelector<HTMLElement>(".pdfViewer .page");
      if (!wrapper || !page) return false;
      const pageContentWidth = page.clientWidth || (page.getBoundingClientRect().width - 18);
      const availableWidth = wrapper.clientWidth - 18;
      if (pageContentWidth <= 0 || availableWidth <= 0) return false;
      const rawTarget = scale * (availableWidth / pageContentWidth);
      // PDF 查看器把比例四舍五入到 0.01；向下取整避免页面超出视口产生横向滚动。
      const target = Math.min(3, Math.max(0.2, Math.floor(rawTarget * 100) / 100));
      if (Math.abs(target - scale) >= 0.002)
        void handle.applyViewState({ ...state, scale: target }, { source: "viewer", action: "fit" });
      return true;
    }
    if (format === "docx") {
      const fit = root.querySelector<HTMLElement>(".docx-fit-viewer");
      const page = root.querySelector<HTMLElement>(".docx-flow-frame > section.docx, .docx-page-frame > section.docx");
      if (!fit || !page) return false;
      const pageWidth = page.getBoundingClientRect().width;
      const availableWidth = fit.clientWidth;
      if (pageWidth <= 0 || availableWidth <= 0) return false;
      const target = Math.min(3, Math.max(0.24, scale * (availableWidth / pageWidth)));
      const panel = body.current?.closest(".artifact-preview");
      const visualPadding = (panel?.getBoundingClientRect().width ?? 440) < 440 ? 12 : 16;
      page.style.setProperty("--conversation-docx-padding", `${(visualPadding / target).toFixed(2)}px`);
      if (Math.abs(target - scale) >= 0.002)
        void handle.applyViewState({ ...state, scale: target }, { source: "viewer", action: "fit" });
      return true;
    }
    if (format === "png" || format === "jpeg" || format === "webp") {
      const imageViewer = root.querySelector<HTMLElement>(".image-viewer");
      const image = root.querySelector<HTMLImageElement>(".image-stage img");
      if (!imageViewer || !image || !image.naturalWidth || !image.naturalHeight) return false;
      const rotation = Number(state?.rotation ?? 0);
      const swapsAxes = Math.abs(rotation % 180) !== 0;
      const visualWidth = swapsAxes ? image.naturalHeight : image.naturalWidth;
      const visualHeight = swapsAxes ? image.naturalWidth : image.naturalHeight;
      const availableWidth = imageViewer.clientWidth;
      const availableHeight = imageViewer.clientHeight;
      if (availableWidth <= 0 || availableHeight <= 0) return false;
      const target = Math.min(1, availableWidth / visualWidth, availableHeight / visualHeight);
      if (Math.abs(target - scale) >= 0.002)
        void handle.applyViewState({ ...state, scale: target }, { source: "viewer", action: "fit" });
      return true;
    }
    return true;
  }

  schedulePdfRef.current = () => {
    if (!conversationPreview) return;
    const format = previewFormatRef.current;
    if (format !== "pdf" && format !== "docx" && format !== "png" && format !== "jpeg" && format !== "webp") return;
    cancelPdfFrame();
    pdfFrame.current = requestAnimationFrame(() => {
      pdfFrame.current = requestAnimationFrame(() => {
        pdfFrame.current = null;
        const ready = correctPreviewFit();
        if (!ready && pdfRetry.current < 300) {
          pdfRetry.current += 1;
          schedulePdfRef.current();
          return;
        }
        pdfRetry.current = 0;
      });
    });
  };

  viewerEventRef.current = (event) => {
    if (!conversationPreview || event.type !== "view-state-change") return;
    const { source, action } = event.payload;
    if (source === "user" && ["zoom-in", "zoom-out", "zoom-change"].includes(action)) {
      manualZoom.current = true;
      cancelPdfFrame();
      return;
    }
    if (action === "fit" || action === "zoom-reset") {
      manualZoom.current = false;
      schedulePdfRef.current();
      return;
    }
    if (action === "rotate-left" || action === "rotate-right" || action === "rotation-change") {
      schedulePdfRef.current();
    }
  };

  const onViewerEvent = useMemo(() => (event: ViewerEvent) => viewerEventRef.current(event), []);

  loadCompleteRef.current = () => {
    syncPreviewRef.current();
    schedulePdfRef.current();
  };

  const viewerOptions = useMemo(() => {
    const fit = !conversationPreview ? undefined
      : previewFormat === "docx" || previewFormat === "pdf"
        ? { mode: "width" as const, padding: 0, resize: "until-interaction" as const }
        : isImagePreview(previewFormat)
          ? { mode: "scale-down" as const, padding: 0, resize: "until-interaction" as const }
          : undefined;
    return {
      theme: dark ? "dark" as const : "light" as const,
      locale: "zh-CN" as const,
      toolbar: false as const,
      ...(conversationPreview ? {
        styleIsolation: "shadow" as const,
        ...(fit ? { fit } : {}),
        hooks: {
          onLoadComplete: () => { loadCompleteRef.current(); },
        },
      } : {}),
    };
  }, [conversationPreview, dark, previewFormat]);

  useEffect(() => {
    if (!conversationPreview) return;
    const bodyEl = body.current;
    if (!bodyEl) return;
    const targetBody = bodyEl;
    let cancelled = false;
    let attachedRoot: ShadowRoot | null = null;
    let styleCleanup: (() => void) | undefined;
    let resizeObserver: ResizeObserver | undefined;
    const observedNodes = new Set<Element>();

    function teardown() {
      resizeObserver?.disconnect();
      resizeObserver = undefined;
      observedNodes.clear();
      styleCleanup?.();
      styleCleanup = undefined;
      attachedRoot = null;
    }

    function observeContent(root: ShadowRoot) {
      const candidates = [
        root.querySelector<HTMLElement>(".file-viewer-web-content"),
        root.querySelector<HTMLElement>(".pdf-wrapper, .docx-fit-viewer, .image-viewer"),
      ];
      for (const node of candidates) {
        if (!node || observedNodes.has(node)) continue;
        if (!resizeObserver && typeof ResizeObserver !== "undefined") {
          resizeObserver = new ResizeObserver(() => {
            if (!cancelled) schedulePdfRef.current();
          });
        }
        observedNodes.add(node);
        resizeObserver?.observe(node);
      }
    }

    function sync() {
      if (cancelled) return;
      const host = targetBody.querySelector<HTMLElement>(".artifact-preview-viewer");
      const root = host?.shadowRoot ?? null;
      if (!root) {
        teardown();
        return;
      }
      if (root !== attachedRoot) {
        teardown();
        attachedRoot = root;
        styleCleanup = installConversationPreviewStyles(root);
        observeContent(root);
        schedulePdfRef.current();
        return;
      }
      observeContent(root);
    }

    syncPreviewRef.current = sync;
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(targetBody, { childList: true, subtree: true });
    return () => {
      cancelled = true;
      syncPreviewRef.current = () => undefined;
      observer.disconnect();
      teardown();
      cancelPdfFrame();
    };
  }, [conversationPreview, buffer, id]);

  // 向左拖动左侧边界可以放大预览区，查看完整内容
  function previewBounds() {
    const root = aside.current?.closest(".app-body") as HTMLElement | null;
    const total = (root ?? document.documentElement).getBoundingClientRect().width;
    const sidebar = root?.querySelector<HTMLElement>(":scope > .shell-sidebar");
    const sidebarWidth = sidebar && getComputedStyle(sidebar).display !== "none"
      ? sidebar.getBoundingClientRect().width
      : 0;
    const available = Math.max(0, total - sidebarWidth);
    if (available < 660) return { min: 0, max: Math.max(0, Math.round(available * 0.46)) };
    return { min: 300, max: Math.max(300, Math.floor(available - 360)) };
  }
  function clampPreviewWidth(value: number) {
    const { min, max } = previewBounds();
    if (max < min) return max;
    return Math.max(min, Math.min(max, Math.round(value)));
  }
  function beginResize(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = aside.current?.getBoundingClientRect().width ?? width ?? 480;
    const move = (e: PointerEvent) => {
      const next = startWidth + (startX - e.clientX);
      onResize(clampPreviewWidth(next));
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      document.body.classList.remove("resizing-artifact-preview");
    };
    document.body.classList.add("resizing-artifact-preview");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  return (
    <aside ref={aside} className="artifact-preview" aria-label={"预览 " + title}
      data-preview-scope={conversationPreview ? "conversation" : undefined}
      data-preview-format={conversationPreview ? previewFormat : undefined}>
      <div
        className="artifact-preview-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整预览宽度"
        title="拖动调整宽度"
        onPointerDown={beginResize}
      />
      <header>
        <strong title={name}>{name}</strong>
        {format === "md" && exportMarkdown && <div className="artifact-preview-actions">
          <button type="button" className="artifact-preview-export" disabled={markdownExporting?.has(id + ":docx")}
            onClick={() => exportMarkdown(id, "docx")}>导出Word</button>
          <button type="button" className="artifact-preview-export" disabled={markdownExporting?.has(id + ":pdf")}
            onClick={() => exportMarkdown(id, "pdf")}>导出PDF</button>
        </div>}
        <button type="button" className="artifact-preview-close" aria-label="关闭预览" title="关闭预览" onClick={close}>
          <MaskIcon icon="sidebar/panel-right" className="artifact-preview-close-icon" />
        </button>
      </header>
      <div className="artifact-preview-body" ref={body}>
        {error ? (
          <p role="alert" className="artifact-preview-note">{error}</p>
        ) : buffer ? (
          <FileViewer
            ref={viewer}
            className="artifact-preview-viewer"
            buffer={buffer}
            filename={name}
            options={viewerOptions}
            onEvent={conversationPreview ? onViewerEvent : undefined}
            style={{ width: "100%", height: "100%" }}
          />
        ) : (
          <p role="status" className="artifact-preview-note">正在打开…</p>
        )}
      </div>
    </aside>
  );
}
