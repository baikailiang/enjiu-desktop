const PREVIEW_FORMAT_ALIASES: Record<string, string> = {
  md: "md",
  markdown: "md",
  docx: "docx",
  pdf: "pdf",
  pptx: "pptx",
  xlsx: "xlsx",
  csv: "csv",
  png: "png",
  jpg: "jpeg",
  jpeg: "jpeg",
  webp: "webp",
};

function extensionOf(name: string) {
  const match = /\.([a-z0-9]+)$/i.exec(name.trim());
  return match ? match[1].toLowerCase() : "";
}

/** 仅用于会话预览的展示分支：已知格式归一（jpg→jpeg），未知格式保持空。 */
export function rememberPreviewFormat(format?: string, filename?: string) {
  const fromFormat = (format ?? "").trim().toLowerCase();
  if (fromFormat) return PREVIEW_FORMAT_ALIASES[fromFormat];
  const fromName = extensionOf(filename ?? "");
  return fromName ? PREVIEW_FORMAT_ALIASES[fromName] : undefined;
}

export function isImagePreview(format?: string, name?: string) {
  const normalized = rememberPreviewFormat(format, name);
  return normalized === "png" || normalized === "jpeg" || normalized === "webp";
}

export const CONVERSATION_PREVIEW_CSS = `
.file-viewer-web-shell {
  background: var(--preview-panel, #fff);
  color: var(--preview-ink, #1f2124);
  font-family: var(--preview-font, "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif);
}
.file-viewer-web-content,
.file-render {
  background: var(--preview-panel, #fff);
}
.file-render .file-viewer-render-error,
.file-render .file-viewer-render-error * {
  font-family: var(--preview-font, "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif);
}

/* Markdown：沿用聊天与任务正文排版，去掉查看器的灰色画布和白色文档卡片。 */
.file-render .markdown-viewer {
  margin: 0 !important;
  padding: 0 !important;
  background: var(--preview-panel, #fff) !important;
  overflow: auto !important;
}
.file-render .markdown-viewer .markdown-body {
  box-sizing: border-box !important;
  display: flow-root !important;
  width: 100% !important;
  max-width: none !important;
  min-width: 0 !important;
  min-height: 100% !important;
  margin: 0 !important;
  padding: var(--preview-reading-start, 16px) !important;
  border: 0 !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  background: var(--preview-panel, #fff) !important;
  color: var(--preview-body-ink, #333) !important;
  --bgColor-default: var(--preview-panel, #fff);
  --bgColor-muted: var(--preview-soft, #f5f6f7);
  --bgColor-neutral-muted: #818b981f;
  --borderColor-default: var(--preview-line, #e7e7e9);
  --borderColor-muted: var(--preview-line, #e7e7e9);
  --fgColor-default: var(--preview-body-ink, #333);
  --fgColor-muted: var(--preview-muted, #6b6d73);
  --fgColor-accent: var(--preview-link, #235fa5);
  font-family: var(--preview-font, "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif) !important;
  font-size: calc(var(--markdown-font-size, 16px) * 0.875) !important;
  font-weight: 400 !important;
  line-height: calc(var(--markdown-font-size, 16px) * 1.25) !important;
  letter-spacing: 0 !important;
}
.file-render .markdown-viewer .markdown-body > :first-child {
  margin-block-start: 0 !important;
}
.file-render .markdown-viewer .markdown-body > :last-child {
  margin-block-end: 0 !important;
}
.file-render .markdown-body :is(h1, h2, h3, h4, h5, h6) {
  margin: 24px 0 10px !important;
  padding: 0 !important;
  border: 0 !important;
  color: var(--preview-body-ink, #333) !important;
  font-family: inherit !important;
  font-weight: 600 !important;
  line-height: 1.35 !important;
}
.file-render .markdown-body :is(h1, h2) {
  font-size: calc(var(--markdown-font-size, 16px) * 1.125) !important;
}
.file-render .markdown-body :is(h3, h4, h5, h6) {
  font-size: calc(var(--markdown-font-size, 16px) * 1) !important;
}
.file-render .markdown-body > :is(h1, h2):first-child {
  margin: 0 0 20px !important;
  font-weight: 700 !important;
  line-height: calc(var(--markdown-font-size, 16px) * 1.4375) !important;
}
.file-render .markdown-body > p {
  margin: 0 0 20px !important;
}
.file-render .markdown-body > p:last-child {
  margin-bottom: 0 !important;
}
.file-render .markdown-body > :is(ul, ol) {
  margin: 0 0 16px !important;
  padding-inline-start: 1.5em !important;
  color: var(--preview-list-ink, #666) !important;
  font-size: calc(var(--markdown-font-size, 16px) * 0.875) !important;
  line-height: calc(var(--markdown-font-size, 16px) * 1.5) !important;
}
.file-render .markdown-body > :is(ul, ol):last-child {
  margin-bottom: 0 !important;
}
.file-render .markdown-body li + li {
  margin-top: 4px;
}
.file-render .markdown-body li > :is(ul, ol) {
  margin: 4px 0 0 !important;
}
.file-render .markdown-body li > p {
  margin: 0 0 8px !important;
}
.file-render .markdown-body blockquote {
  margin: 0 0 20px !important;
  padding: 0 0 0 12px !important;
  border-left: 3px solid var(--preview-line, #e7e7e9) !important;
  color: var(--preview-muted, #6b6d73) !important;
}
.file-render .markdown-body a {
  color: var(--preview-link, #235fa5) !important;
}
.file-render .markdown-body hr {
  border: 0 !important;
  border-top: 1px solid var(--preview-line, #e7e7e9) !important;
}
.file-render .markdown-body img {
  max-width: 100% !important;
  height: auto !important;
}
.file-render .markdown-body table {
  color: var(--preview-body-ink, #333) !important;
  font-size: calc(var(--markdown-font-size, 16px) * 0.875) !important;
  line-height: calc(var(--markdown-font-size, 16px) * 1.375) !important;
}
.file-render .markdown-body :is(th, td) {
  padding: 6px 10px !important;
  border: 1px solid var(--preview-line, #e7e7e9) !important;
}
.file-render .markdown-body th {
  background: var(--preview-soft, #f5f6f7) !important;
  font-weight: 600 !important;
}
.file-render .markdown-body tr {
  border-color: var(--preview-line, #e7e7e9) !important;
  background: var(--preview-panel, #fff) !important;
}
.file-render .markdown-body tr:nth-child(2n) {
  background: var(--preview-soft, #f5f6f7) !important;
}
.file-render .markdown-body code,
.file-render .markdown-body pre {
  font-family: var(--preview-mono, Consolas, "Cascadia Mono", "Microsoft YaHei", monospace) !important;
}
.file-render .markdown-body :not(pre) > code {
  padding: 1px 4px !important;
  border-radius: 4px !important;
  background: var(--preview-code-bg, #f6f7f8) !important;
  color: var(--preview-body-ink, #333) !important;
  font-size: calc(var(--markdown-font-size, 16px) * 0.8125) !important;
  line-height: calc(var(--markdown-font-size, 16px) * 1.375) !important;
}
.file-render .markdown-body pre {
  margin: 0 0 16px !important;
  padding: 12px 14px !important;
  border-radius: 8px !important;
  background: var(--preview-code-bg, #f6f7f8) !important;
  color: var(--preview-body-ink, #333) !important;
  font-size: calc(var(--markdown-font-size, 16px) * 0.8125) !important;
  line-height: calc(var(--markdown-font-size, 16px) * 1.375) !important;
  overflow: auto !important;
}
.file-render .markdown-body pre code {
  padding: 0 !important;
  background: transparent !important;
  font-size: 1em !important;
  line-height: inherit !important;
}

/* Word / OpenDocument：保留纸张、页边距和正常页间隔，去掉画布外层内边距、阴影和末页额外底距。 */
.file-render.docx-fit-viewer {
  background: var(--preview-panel, #fff) !important;
}
.file-render.docx-fit-viewer .docx-wrapper {
  padding: 0 !important;
  background: var(--preview-panel, #fff) !important;
}
.file-render.docx-fit-viewer .docx-page-frame,
.file-render.docx-fit-viewer .docx-flow-frame {
  box-shadow: none !important;
}
.file-render.docx-fit-viewer .docx-page-frame:last-child,
.file-render.docx-fit-viewer .docx-flow-frame:last-child {
  margin-bottom: 0 !important;
}
.file-render.docx-fit-viewer .docx-page-frame > section.docx,
.file-render.docx-fit-viewer .docx-flow-frame > section.docx {
  box-shadow: none !important;
}
/* 会话预览侧栏较窄：页边距与 Markdown 预览保持一致（16px，窄栏 12px）。 */
.file-render.docx-fit-viewer .docx-page-frame > section.docx,
.file-render.docx-fit-viewer .docx-flow-frame > section.docx {
  padding: var(--conversation-docx-padding, 16px) !important;
  --docx-page-padding-left: var(--conversation-docx-padding, 16px) !important;
  --docx-page-padding-top: var(--conversation-docx-padding, 16px) !important;
}
.file-render.docx-fit-viewer .docx-page-frame > section.docx article > :first-child,
.file-render.docx-fit-viewer .docx-flow-frame > section.docx article > :first-child {
  margin-top: 0 !important;
}
.file-render .odf-viewer,
.file-render .flyfish-rtf-viewer {
  padding: 0 !important;
  background: var(--preview-panel, #fff) !important;
}
.file-render .odf-page,
.file-render .flyfish-rtf-paper {
  box-shadow: none !important;
}
.file-render .odf-viewer > .odf-page:last-child,
.file-render .flyfish-rtf-viewer > .flyfish-rtf-paper:last-child {
  margin-bottom: 0 !important;
}

/* PDF：去掉 .pdfViewer 外围内边距和灰色底板，不漏改画布、文字层与批注层。 */
.file-render .pdf-shell,
.file-render .pdf-wrapper {
  background: var(--preview-panel, #fff) !important;
}
.file-render .pdf-shell .pdfViewer {
  padding: 0 !important;
}
.file-render .pdf-shell .pdf-toolbar {
  flex-wrap: wrap;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}
.file-render .pdf-shell .pdfViewer .page {
  box-sizing: content-box !important;
}

/* PowerPoint：去掉外壳内边距，去掉预览器给幻灯片加的外投影，保留页间分隔。 */
.file-render .pptx-viewer-shell {
  padding: 0 !important;
  background: var(--preview-panel, #fff) !important;
  color: var(--preview-ink, #1f2124) !important;
  font-family: var(--preview-font, "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif) !important;
}
.file-render .flyfish-pptx-content .slide {
  box-shadow: none !important;
}

/* Excel / CSV：表格主体已贴边，保留原始单元格绘制，只统一公共外壳。 */
.file-render .excel-wrapper {
  background: var(--preview-panel, #fff) !important;
  color: var(--preview-ink, #1f2124) !important;
}
.file-render .excel-wrapper .toolbar {
  font-family: var(--preview-font, "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif) !important;
}

/* 图片：去掉舞台内边距和图片阴影，适配计算由查看器 fit 接口负责。 */
.file-render .image-viewer {
  background: var(--preview-panel, #fff) !important;
}
.file-render .image-stage {
  padding: 0 !important;
}
.file-render .image-stage img {
  box-shadow: none !important;
}
`;

export function installConversationPreviewStyles(root: ShadowRoot) {
  const marker = root.querySelector<HTMLStyleElement>("style[data-artifact-preview-conversation]");
  if (marker) return () => marker.remove();
  const sheetCtor = (root.ownerDocument.defaultView as typeof window | null)?.CSSStyleSheet;
  if ("adoptedStyleSheets" in root && sheetCtor && typeof sheetCtor.prototype.replaceSync === "function") {
    const sheet = new sheetCtor();
    sheet.replaceSync(CONVERSATION_PREVIEW_CSS);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    return () => {
      root.adoptedStyleSheets = root.adoptedStyleSheets.filter(item => item !== sheet);
    };
  }
  const style = root.ownerDocument.createElement("style");
  style.dataset.artifactPreviewConversation = "true";
  style.textContent = CONVERSATION_PREVIEW_CSS;
  root.appendChild(style);
  return () => style.remove();
}
