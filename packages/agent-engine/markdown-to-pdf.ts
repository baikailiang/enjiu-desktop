import {
  imagePlaceholder,
  safeLinkUrl,
  type MarkdownBlock,
  type MarkdownDocument,
  type MarkdownInline,
  type ResolvedMarkdownImage,
} from "./markdown-document";

function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderInline(nodes: MarkdownInline[], images: Map<string, ResolvedMarkdownImage>): string {
  return nodes.map(node => {
    switch (node.type) {
      case "text": return escapeHtml(node.value).replace(/\n/g, "<br>");
      case "break": return "<br>";
      case "strong": return `<strong>${renderInline(node.children, images)}</strong>`;
      case "emphasis": return `<em>${renderInline(node.children, images)}</em>`;
      case "delete": return `<del>${renderInline(node.children, images)}</del>`;
      case "inlineCode": return `<code>${escapeHtml(node.value)}</code>`;
      case "link": {
        const url = safeLinkUrl(node.url);
        const label = renderInline(node.children, images);
        return url ? `<a href="${escapeHtml(url)}">${label}</a>` : label;
      }
      case "image": {
        const resolved = images.get(node.url);
        const alt = escapeHtml(node.alt || "图片");
        if (!resolved) return `<span class="image-missing">${escapeHtml(imagePlaceholder(node.alt, node.url))}</span>`;
        return `<img class="md-image" src="data:${resolved.mime};base64,${resolved.data.toString("base64")}" alt="${alt}"${node.title ? ` title="${escapeHtml(node.title)}"` : ""}>`;
      }
    }
  }).join("");
}

function renderList(
  block: Extract<MarkdownBlock, { type: "list" }>,
  images: Map<string, ResolvedMarkdownImage>,
): string {
  const tag = block.ordered ? "ol" : "ul";
  const start = block.ordered && block.start && block.start !== 1 ? ` start="${block.start}"` : "";
  const items = block.items.map(item => {
    const parts: string[] = [];
    for (const child of item) {
      if (child.type === "paragraph") parts.push(renderInline(child.inlines, images));
      else if (child.type === "list") parts.push(renderList(child, images));
      else parts.push(renderBlock(child, images));
    }
    return `<li>${parts.join("")}</li>`;
  }).join("");
  return `<${tag}${start}>${items}</${tag}>`;
}

function renderBlock(block: MarkdownBlock, images: Map<string, ResolvedMarkdownImage>): string {
  switch (block.type) {
    case "heading": {
      const level = Math.min(6, Math.max(1, block.depth));
      return `<h${level}>${renderInline(block.inlines, images)}</h${level}>`;
    }
    case "paragraph":
      return `<p>${renderInline(block.inlines, images)}</p>`;
    case "blockquote":
      return `<blockquote>${block.blocks.map(child => renderBlock(child, images)).join("")}</blockquote>`;
    case "list":
      return renderList(block, images);
    case "code": {
      const language = block.language && /^[a-z0-9_+-]{1,30}$/i.test(block.language)
        ? ` class="language-${escapeHtml(block.language)}"` : "";
      return `<pre><code${language}>${escapeHtml(block.value)}</code></pre>`;
    }
    case "table": {
      const width = Math.max(block.header.length, ...block.rows.map(row => row.length), 1);
      const cell = (content: MarkdownInline[], tag: "th" | "td", index: number) => {
        const align = block.align?.[index];
        const cls = align === "center" ? ' class="align-center"'
          : align === "right" ? ' class="align-right"' : "";
        return `<${tag}${cls}>${renderInline(content, images)}</${tag}>`;
      };
      const header = Array.from({ length: width }, (_, index) =>
        cell(block.header[index] ?? [], "th", index)).join("");
      const rows = block.rows.map(row =>
        `<tr>${Array.from({ length: width }, (_, index) => cell(row[index] ?? [], "td", index)).join("")}</tr>`).join("");
      return `<div class="table-wrap"><table><thead><tr>${header}</tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    case "hr":
      return "<hr>";
  }
}

/** 只输出经过转义的安全 HTML；不执行 Markdown 内 HTML/脚本，也不请求外部图片。 */
export function renderMarkdownPdfHtml(
  document: MarkdownDocument,
  options: { images?: Map<string, ResolvedMarkdownImage> } = {},
) {
  const images = options.images ?? new Map<string, ResolvedMarkdownImage>();
  return document.blocks.map(block => renderBlock(block, images)).join("\n");
}
