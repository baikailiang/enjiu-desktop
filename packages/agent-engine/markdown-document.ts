import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";

export type MarkdownInline =
  | { type: "text"; value: string }
  | { type: "break" }
  | { type: "strong"; children: MarkdownInline[] }
  | { type: "emphasis"; children: MarkdownInline[] }
  | { type: "delete"; children: MarkdownInline[] }
  | { type: "inlineCode"; value: string }
  | { type: "link"; url: string; title?: string; children: MarkdownInline[] }
  | { type: "image"; url: string; alt: string; title?: string };

export type MarkdownBlock =
  | { type: "heading"; depth: 1 | 2 | 3 | 4 | 5 | 6; inlines: MarkdownInline[] }
  | { type: "paragraph"; inlines: MarkdownInline[] }
  | { type: "list"; ordered: boolean; start?: number; items: MarkdownBlock[][] }
  | { type: "blockquote"; blocks: MarkdownBlock[] }
  | { type: "code"; language?: string; value: string }
  | { type: "table"; align?: Array<"left" | "center" | "right" | null>; header: MarkdownInline[][]; rows: MarkdownInline[][][] }
  | { type: "hr" };

export interface MarkdownDocument {
  blocks: MarkdownBlock[];
  title?: string;
  plainText: string;
}

export interface ResolvedMarkdownImage {
  data: Buffer;
  mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  width?: number;
  height?: number;
}

export type MarkdownImageResolver = (
  url: string,
  alt: string,
) => Promise<ResolvedMarkdownImage | undefined> | ResolvedMarkdownImage | undefined;

const parser = unified().use(remarkParse).use(remarkGfm);

function stringifyInline(nodes: MarkdownInline[]): string {
  return nodes.map(node => {
    switch (node.type) {
      case "text": return node.value;
      case "break": return "\n";
      case "strong":
      case "emphasis":
      case "delete":
      case "link": return stringifyInline(node.children);
      case "inlineCode": return node.value;
      case "image": return node.alt || "";
    }
  }).join("");
}

function toInlines(nodes: any[]): MarkdownInline[] {
  const result: MarkdownInline[] = [];
  for (const node of nodes ?? []) {
    if (!node || typeof node !== "object") continue;
    switch (node.type) {
      case "text": {
        const parts = String(node.value ?? "").split(/(\r?\n)/);
        for (const part of parts) {
          if (!part) continue;
          if (part === "\n" || part === "\r\n") result.push({ type: "break" });
          else result.push({ type: "text", value: part });
        }
        break;
      }
      case "break":
        result.push({ type: "break" });
        break;
      case "strong":
        result.push({ type: "strong", children: toInlines(node.children) });
        break;
      case "emphasis":
        result.push({ type: "emphasis", children: toInlines(node.children) });
        break;
      case "delete":
        result.push({ type: "delete", children: toInlines(node.children) });
        break;
      case "inlineCode":
        result.push({ type: "inlineCode", value: String(node.value ?? "") });
        break;
      case "link":
        result.push({
          type: "link", url: String(node.url ?? ""),
          ...(node.title ? { title: String(node.title) } : {}),
          children: toInlines(node.children),
        });
        break;
      case "linkReference":
        result.push({
          type: "link", url: "",
          children: toInlines(node.children),
        });
        break;
      case "image":
        result.push({
          type: "image", url: String(node.url ?? ""), alt: String(node.alt ?? ""),
          ...(node.title ? { title: String(node.title) } : {}),
        });
        break;
      case "imageReference":
        result.push({ type: "image", url: "", alt: String(node.alt ?? "") });
        break;
      case "html":
        result.push({ type: "text", value: String(node.value ?? "") });
        break;
      default:
        if (Array.isArray(node.children)) result.push(...toInlines(node.children));
        else if (typeof node.value === "string") result.push({ type: "text", value: node.value });
    }
  }
  return result;
}

function toBlocks(nodes: any[]): MarkdownBlock[] {
  const result: MarkdownBlock[] = [];
  for (const node of nodes ?? []) {
    if (!node || typeof node !== "object") continue;
    switch (node.type) {
      case "heading": {
        const depth = Math.min(6, Math.max(1, Number(node.depth) || 1)) as 1 | 2 | 3 | 4 | 5 | 6;
        result.push({ type: "heading", depth, inlines: toInlines(node.children) });
        break;
      }
      case "paragraph":
        result.push({ type: "paragraph", inlines: toInlines(node.children) });
        break;
      case "list":
        result.push({
          type: "list",
          ordered: Boolean(node.ordered),
          ...(typeof node.start === "number" ? { start: node.start } : {}),
          items: (node.children ?? []).map((item: any) => toBlocks(item.children ?? [])),
        });
        break;
      case "blockquote":
        result.push({ type: "blockquote", blocks: toBlocks(node.children) });
        break;
      case "code":
        result.push({
          type: "code",
          ...(typeof node.lang === "string" && node.lang ? { language: node.lang } : {}),
          value: String(node.value ?? ""),
        });
        break;
      case "table": {
        const rows = (node.children ?? []).map((row: any) =>
          (row.children ?? []).map((cell: any) => toInlines(cell.children ?? [])));
        if (!rows.length) break;
        const align = Array.isArray(node.align) ? node.align : undefined;
        result.push({
          type: "table",
          ...(align ? { align } : {}),
          header: rows[0] ?? [],
          rows: rows.slice(1),
        });
        break;
      }
      case "thematicBreak":
        result.push({ type: "hr" });
        break;
      case "html":
        result.push({ type: "paragraph", inlines: [{ type: "text", value: String(node.value ?? "") }] });
        break;
      case "definition":
        break;
      default:
        if (Array.isArray(node.children)) result.push(...toBlocks(node.children));
        else if (typeof node.value === "string" && String(node.value).trim())
          result.push({ type: "paragraph", inlines: [{ type: "text", value: String(node.value) }] });
    }
  }
  return result;
}

function blockText(block: MarkdownBlock): string {
  switch (block.type) {
    case "heading":
    case "paragraph": return stringifyInline(block.inlines);
    case "list": return block.items.map(item => item.map(blockText).join("\n")).join("\n");
    case "blockquote": return block.blocks.map(blockText).join("\n");
    case "code": return block.value;
    case "table": return [block.header, ...block.rows].map(row => row.map(stringifyInline).join("\t")).join("\n");
    case "hr": return "";
  }
}

function hasVisibleContent(blocks: MarkdownBlock[]): boolean {
  for (const block of blocks) {
    if (block.type === "table") return true;
    if (block.type === "hr") return true;
    if (block.type === "code") { if (block.value.trim()) return true; continue; }
    if (block.type === "list") { if (hasVisibleContent(block.items.flat())) return true; continue; }
    if (block.type === "blockquote") { if (hasVisibleContent(block.blocks)) return true; continue; }
    if (blockText(block).trim()) return true;
  }
  return false;
}

export function parseMarkdownDocument(markdown: string): MarkdownDocument {
  const source = String(markdown ?? "").replace(/\r\n?/g, "\n");
  if (!source.trim()) throw Error("文档正文为空");
  const tree = parser.parse(source) as any;
  const blocks = toBlocks(tree.children ?? []);
  if (!hasVisibleContent(blocks)) throw Error("文档没有可导出的正文内容");
  const firstHeading = blocks.find((block): block is Extract<MarkdownBlock, { type: "heading" }> =>
    block.type === "heading");
  const title = firstHeading ? stringifyInline(firstHeading.inlines).trim() || undefined : undefined;
  const plainText = blocks.map(blockText).join("\n\n").trim();
  return { blocks, ...(title ? { title } : {}), plainText };
}

export function stringifyMarkdownInlines(nodes: MarkdownInline[]): string {
  return stringifyInline(nodes);
}

export function safeLinkUrl(url: string) {
  const value = url.trim();
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    if (["http:", "https:", "mailto:"].includes(parsed.protocol)) return value;
  } catch {}
  return undefined;
}

export function imagePlaceholder(alt: string, url: string) {
  const label = alt.trim() || "图片";
  const target = url.trim();
  if (!target) return "[" + label + "无法显示]";
  const short = target.length > 120 ? target.slice(0, 117) + "..." : target;
  return "[" + label + "无法显示：" + short + "]";
}

export function parseDataImageUrl(url: string): ResolvedMarkdownImage | undefined {
  const match = /^data:(image\/(?:png|jpeg|jpg|gif|webp));base64,([\s\S]+)$/i.exec(url.trim());
  if (!match) return undefined;
  const rawMime = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(rawMime)) return undefined;
  const cleaned = match[2].replace(/\s+/g, "");
  if (!cleaned || cleaned.length > 16 * 1024 * 1024 || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) return undefined;
  const data = Buffer.from(cleaned, "base64");
  if (!data.length || data.length > 8 * 1024 * 1024) return undefined;
  return { data, mime: rawMime as ResolvedMarkdownImage["mime"], ...imageDimensions(data) };
}

export function imageDimensions(data: Buffer): { width?: number; height?: number } {
  try {
    if (data.length > 24 && data.toString("ascii", 1, 4) === "PNG") {
      return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
    }
    if (data.length > 10 && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) {
      return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
    }
    if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < data.length) {
        if (data[offset] !== 0xff) { offset++; continue; }
        const marker = data[offset + 1];
        const size = data.readUInt16BE(offset + 2);
        if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker))
          return { width: data.readUInt16BE(offset + 7), height: data.readUInt16BE(offset + 5) };
        if (size < 2) break;
        offset += 2 + size;
      }
    }
    if (data.length > 30 && data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP") {
      const chunk = data.toString("ascii", 12, 16);
      if (chunk === "VP8X") {
        return {
          width: 1 + data.readUIntLE(24, 3),
          height: 1 + data.readUIntLE(27, 3),
        };
      }
    }
  } catch {}
  return {};
}

function forEachImage(blocks: MarkdownBlock[], callback: (image: Extract<MarkdownInline, { type: "image" }>) => void) {
  const visitInlines = (inlines: MarkdownInline[]) => {
    for (const node of inlines) {
      if (node.type === "image") callback(node);
      else if ("children" in node) visitInlines(node.children);
    }
  };
  for (const block of blocks) {
    if (block.type === "heading" || block.type === "paragraph") visitInlines(block.inlines);
    else if (block.type === "list") for (const item of block.items) forEachImage(item, callback);
    else if (block.type === "blockquote") forEachImage(block.blocks, callback);
    else if (block.type === "table") {
      for (const row of [block.header, ...block.rows]) for (const cell of row) visitInlines(cell);
    }
  }
}

export async function resolveMarkdownImages(document: MarkdownDocument, resolver?: MarkdownImageResolver) {
  const images = new Map<string, ResolvedMarkdownImage>();
  const warnings: string[] = [];
  const pending: Array<{ url: string; alt: string }> = [];
  forEachImage(document.blocks, image => {
    if (!image.url || images.has(image.url) || pending.some(item => item.url === image.url)) return;
    pending.push({ url: image.url, alt: image.alt });
  });
  for (const item of pending) {
    let resolved: ResolvedMarkdownImage | undefined;
    const data = parseDataImageUrl(item.url);
    if (data) resolved = data;
    else if (resolver) {
      try { resolved = await resolver(item.url, item.alt); } catch { resolved = undefined; }
    }
    if (resolved?.data?.length) images.set(item.url, resolved);
    else warnings.push("图片「" + (item.alt.trim() || item.url.slice(0, 80)) + "」无法显示，导出文件中已保留说明。");
  }
  return { images, warnings };
}
