import { inflateSync } from "node:zlib";
import { existsSync } from "node:fs";
import { lstat } from "node:fs/promises";
import JSZip from "jszip";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { browseDirectory, openMaterial, type MaterialRead, type MaterialVisibility } from "./files";
import { readWorkbook } from "./office";

const MAX_BYTES = 8 * 1024 * 1024;

function pdfAssets(kind: "cmaps" | "standard_fonts") {
  const base = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(base, "pdfjs", kind),
    join(base, "..", "node_modules", "pdfjs-dist", kind),
    join(base, "..", "..", "node_modules", "pdfjs-dist", kind),
  ];
  const path = candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
  const normalized = path.replace(/\\/g, "/");
  return normalized.endsWith("/") ? normalized : normalized + "/";
}

async function readBytes(root: string, relative: string, extension: RegExp, beforeRead?: MaterialRead) {
  const file = await openMaterial(root, relative, extension, beforeRead);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw Error("资料不是文件");
    if (stat.size > MAX_BYTES) throw Error("资料大小上限为 8 MiB");
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!read.bytesRead) throw Error("资料读取不完整");
      offset += read.bytesRead;
    }
    return bytes;
  } finally {
    await file.close();
  }
}

function decodeXml(value: string) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&");
}

export async function readDocxBlocks(root: string, relative: string, beforeRead?: MaterialRead) {
  const bytes = await readBytes(root, relative, /\.docx$/i, beforeRead);
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("word/document.xml")?.async("string");
  if (!xml) throw Error("Word 文件缺少正文内容");
  const paragraphs = xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
  const blocks: Array<{ index: number; type: "heading" | "paragraph"; text: string; level?: number }> = [];
  let chars = 0;
  for (const paragraph of paragraphs) {
    const runs = paragraph.match(/<w:t\b[^>]*>[\s\S]*?<\/w:t>/g) ?? [];
    const text = runs
      .map((run) => decodeXml(run.replace(/^<w:t\b[^>]*>/, "").replace(/<\/w:t>$/, "")))
      .join("")
      .trim();
    if (!text) continue;
    const title = /<w:pStyle\b[^>]*w:val="Title"/.test(paragraph);
    const style = paragraph.match(/<w:pStyle\b[^>]*w:val="(?:Heading|heading)(\d)"/);
    const outline = paragraph.match(/<w:outlineLvl\b[^>]*w:val="([0-5])"/);
    const level = title
      ? 0
      : style
        ? Math.min(6, Math.max(1, Number(style[1]) || 1))
        : outline ? Math.min(6, Number(outline[1]) + 1) : undefined;
    chars += text.length;
    if (chars > 90000) break;
    blocks.push({
      index: blocks.length + 1,
      type: level === undefined ? "paragraph" : "heading",
      text,
      ...(level === undefined ? {} : { level }),
    });
  }
  if (!blocks.length) throw Error("Word 文件没有可读取的文字（可能只有图片或扫描内容）");
  return {
    source: relative,
    kind: "docx",
    blocks,
    truncated: chars > 90000,
    note: chars > 90000 ? "正文超过 9 万字符，已截断；可用 block 参数读取后续段落" : undefined,
  };
}

function pdfLiteral(value: string) {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = value[++i];
    if (next === undefined) break;
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "b") out += "\b";
    else if (next === "f") out += "\f";
    else if (next === "(" || next === ")" || next === "\\") out += next;
    else if (/[0-7]/.test(next)) {
      let octal = next;
      while (octal.length < 3 && /[0-7]/.test(value[i + 1] ?? "")) octal += value[++i];
      out += String.fromCharCode(parseInt(octal, 8));
    } else if (next === "\n") {
    } else out += next;
  }
  return out;
}

function pdfString(raw: string, hex: boolean) {
  if (!hex) return pdfLiteral(raw);
  const clean = raw.replace(/[^0-9a-fA-F]/g, "");
  if (clean.length % 2) return "";
  const bytes = Buffer.from(clean, "hex");
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2));
    swapped.swap16();
    return swapped.toString("utf16le");
  }
  return bytes.toString("latin1");
}

function extractPdfText(content: string) {
  const lines: string[] = [];
  for (const block of content.match(/BT[\s\S]*?ET/g) ?? []) {
    let line = "";
    const tokens = block.match(/\((?:\\[\s\S]|[^\\()])*\)|<[0-9a-fA-F\s]+>|T\*|Td|TD|Tj|TJ|'|"/g) ?? [];
    for (const token of tokens) {
      if (token.startsWith("(")) line += pdfString(token.slice(1, -1), false);
      else if (token.startsWith("<")) line += pdfString(token.slice(1, -1), true);
      else if (token === "T*" || token === "Td" || token === "TD" || token === "'" || token === '"') {
        if (line.trim()) lines.push(line.trim());
        line = "";
      }
    }
    if (line.trim()) lines.push(line.trim());
  }
  return lines.join("\n");
}

function decodeStream(dict: string, raw: Buffer) {
  if (/\/Filter\b[^/]*\/FlateDecode/.test(dict)) {
    try {
      return inflateSync(raw).toString("latin1");
    } catch {
      return "";
    }
  }
  return raw.toString("latin1");
}

function readLegacyPdfPages(bytes: Buffer, relative: string, page?: number) {
  const text = bytes.toString("latin1");
  if (/\/Encrypt\b/.test(text))
    throw Error("PDF 已加密，暂不能读取；请先解除密码或导出为文本后重试");
  const streams = new Map<number, string>();
  const objects = new Map<string, string>();
  for (const match of text.matchAll(/(\d+)\s+0\s+obj([\s\S]*?)endobj/g))
    objects.set(match[1], match[2]);
  for (const [id, body] of objects) {
    const stream = /stream\r?\n([\s\S]*?)endstream/.exec(body);
    if (!stream) continue;
    const raw = Buffer.from(stream[1], "latin1");
    streams.set(Number(id), decodeStream(body.slice(0, body.indexOf("stream")), raw));
  }
  const pageTexts: string[] = [];
  for (const [id, body] of objects) {
    if (!/\/Type\s*\/Page(?![s])/.test(body)) continue;
    const contents = /\/Contents\s*(\[[^\]]*\]|\d+\s+0\s+R)/.exec(body)?.[1] ?? "";
    const refs = [...contents.matchAll(/(\d+)\s+0\s+R/g)].map((m) => Number(m[1]));
    const merged = refs.map((ref) => streams.get(ref) ?? "").join("\n");
    const value = extractPdfText(merged).trim();
    pageTexts.push(value);
  }
  if (!pageTexts.some(Boolean)) {
    const fallback = [...streams.values()].map(extractPdfText).join("\n").trim();
    if (fallback) {
      pageTexts.length = 0;
      pageTexts.push(fallback);
    }
  }
  if (!pageTexts.some(Boolean))
    throw Error("未找到可提取的文本；这可能是扫描版 PDF，请提供文字版或先转成可复制文本");
  return pdfPageResult(relative, pageTexts.length, page === undefined
    ? pageTexts.slice(0, 40).map((text, index) => ({ page: index + 1, text }))
    : [{ page, text: pageTexts[validatePdfPage(page, pageTexts.length) - 1] }], page);
}

function validatePdfPage(page: number, count: number) {
  if (!Number.isSafeInteger(page) || page < 1 || page > count) throw Error(`PDF 页码超出范围：${page}（共 ${count} 页）`);
  return page;
}

function pdfPageResult(relative: string, count: number, raw: Array<{ page: number; text: string }>, page?: number) {
  let chars = 0;
  const pages = raw.map(({ page: number, text }) => {
    const clipped = text.slice(0, Math.min(12000, 60000 - chars));
    chars += clipped.length;
    return { page: number, text: clipped, truncated: clipped.length < text.length };
  });
  const morePages = page === undefined && count > 40;
  const truncated = morePages || pages.some(item => item.truncated);
  return {
    source: relative,
    kind: "pdf",
    pages,
    pageCount: count,
    truncated,
    note: morePages ? "PDF 超过 40 页，仅返回前 40 页；可用 page 参数读取指定页"
      : truncated ? "PDF 文字已截断；可用 page 参数读取指定页" : undefined,
  };
}

export async function readPdfPages(root: string, relative: string, page?: number, beforeRead?: MaterialRead) {
  const bytes = await readBytes(root, relative, /\.pdf$/i, beforeRead);
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: Uint8Array.from(bytes),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
    cMapUrl: pdfAssets("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: pdfAssets("standard_fonts"),
  });
  try {
    const pdf = await task.promise;
    const numbers = page === undefined ? Array.from({ length: Math.min(pdf.numPages, 40) }, (_, index) => index + 1)
      : [validatePdfPage(page, pdf.numPages)];
    const pages: Array<{ page: number; text: string }> = [];
    for (const number of numbers) {
      const pdfPage = await pdf.getPage(number);
      const content = await pdfPage.getTextContent();
      const text = content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("").trim();
      pages.push({ page: number, text });
      pdfPage.cleanup();
    }
    if (page === undefined && !pages.some(item => item.text) && pdf.numPages <= 40)
      throw Error("未找到可提取的文本；这可能是扫描版 PDF，请提供文字版或先转成可复制文本");
    return pdfPageResult(relative, pdf.numPages, pages, page);
  } catch (error) {
    if (error instanceof Error && error.name === "PasswordException")
      throw Error("PDF 已加密，暂不能读取；请先解除密码或导出为文本后重试");
    if (error instanceof Error && error.name === "InvalidPDFException") return readLegacyPdfPages(bytes, relative, page);
    throw error;
  } finally {
    await task.destroy();
  }
}

export function readPdfPage(root: string, relative: string, page: number, beforeRead?: MaterialRead) {
  return readPdfPages(root, relative, page, beforeRead);
}

export function searchLocation(text: string, query: string) {
  const index = text.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return undefined;
  const start = Math.max(0, index - 40);
  return text.slice(start, Math.min(text.length, index + query.length + 60)).replace(/\s+/g, " ");
}

export async function extractSearchText(
  root: string,
  relative: string,
  extension: string,
  excel: boolean,
  beforeRead?: MaterialRead,
) {
  if (/\.(md|txt|csv)$/i.test(extension)) {
    const bytes = await readBytes(root, relative, /\.(md|txt|csv)$/i, beforeRead);
    return bytes.toString("utf8");
  }
  if (/\.docx$/i.test(extension)) {
    const doc = await readDocxBlocks(root, relative, beforeRead);
    return doc.blocks.map((block) => block.text).join("\n");
  }
  if (/\.pdf$/i.test(extension)) {
    const pdf = await readPdfPages(root, relative, undefined, beforeRead);
    return pdf.pages.map((page) => "第 " + page.page + " 页\n" + page.text).join("\n");
  }
  if (/\.xlsx$/i.test(extension) && excel) {
    const book = await readWorkbook(root, relative, beforeRead);
    return book
      .map((sheet) => sheet.sheet + "\n" + sheet.rows.map((row) => row.join(" ")).join("\n"))
      .join("\n");
  }
  return "";
}

export function grantLocation(path: string) {
  return { root: dirname(path), relative: basename(path) };
}

export async function searchFiles(
  sources: Array<{ label: string; name?: string; root: string }>,
  grants: Array<{ id: string; name: string; path: string }>,
  query: string,
  page: number,
  excel: boolean,
  visible?: MaterialVisibility,
  filter?: (name: string, at: number) => boolean,
  size = 20,
  verifySource?: MaterialRead,
) {
  const keyword = query.trim();
  if (!keyword && !filter) throw Error("请提供查找关键词");
  const candidates: Array<{
    ref: string;
    name: string;
    folder: string;
    root: string;
    relative: string;
    extension: string;
  }> = grants.filter(grant => !visible || visible(grant.path)).map((grant) => ({
    ref: "file:" + grant.id,
    name: grant.name,
    folder: "已选文件",
    root: dirname(grant.path),
    relative: basename(grant.path),
    extension: grant.path,
  }));
  const beforeRead: MaterialRead | undefined = visible || verifySource ? async target => {
    if (visible && !visible(target)) throw Error("资料需要单独审批或已被安全规则拦截");
    await verifySource?.(target);
  } : undefined;
  let scanned = 0;
  for (const source of sources) {
    const walk = async (relative: string, depth: number) => {
      if (depth > 3 || scanned >= 120) return;
      const entries = [];
      try {
        const first = await browseDirectory(source.root, relative, 1, beforeRead, visible, !!filter);
        entries.push(...first.entries);
        for (let page = 2; filter && page <= Math.min(first.pages, 4); page++)
          entries.push(...(await browseDirectory(source.root, relative, page, beforeRead, visible, true)).entries);
      } catch {
        return;
      }
      const base = relative;
      for (const entry of entries) {
        if (entry.type === "dir") {
          await walk(base ? base + "/" + entry.name : entry.name, depth + 1);
          continue;
        }
        if (scanned++ >= 120) return;
        candidates.push({
          ref: source.label
            ? source.label + "/" + (base ? base + "/" + entry.name : entry.name)
            : base
              ? base + "/" + entry.name
              : entry.name,
          name: entry.name,
          folder: source.name ?? source.label,
          root: source.root,
          relative: base ? base + "/" + entry.name : entry.name,
          extension: entry.name,
        });
      }
    };
    await walk("", 0);
  }
  const hits: Array<{
    ref: string;
    name: string;
    folder: string;
    match: "name" | "content";
    snippet: string;
    location: string;
    at?: number;
  }> = [];
  const eligible: Array<{ candidate: typeof candidates[number]; at?: number }> = [];
  for (const candidate of candidates) {
    if (!filter) eligible.push({ candidate });
    else {
      const info = await lstat(join(candidate.root, candidate.relative)).catch(() => undefined);
      if (info?.isFile() && filter(candidate.name, info.mtimeMs)) eligible.push({ candidate, at: info.mtimeMs });
    }
  }
  for (const { candidate, at } of eligible) {
    if (candidate.name.toLowerCase().includes(keyword.toLowerCase()))
      hits.push({
        ref: candidate.ref,
        name: candidate.name,
        folder: candidate.folder,
        match: "name",
        snippet: "",
        location: "文件名",
        ...(at === undefined ? {} : { at }),
      });
  }
  for (const { candidate, at } of eligible) {
    if (!keyword || hits.length >= (filter ? size : 40)) break;
    if (!excel && /\.xlsx$/i.test(candidate.extension)) continue;
    try {
      const text = await extractSearchText(candidate.root, candidate.relative, candidate.extension, excel, beforeRead);
      const snippet = searchLocation(text, keyword);
      if (!snippet) continue;
      hits.push({
        ref: candidate.ref,
        name: candidate.name,
        folder: candidate.folder,
        match: "content",
        snippet: snippet.slice(0, 160),
        location: "正文",
        ...(at === undefined ? {} : { at }),
      });
    } catch {}
  }
  const pages = Math.max(1, Math.ceil(hits.length / size));
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), pages);
  return {
    query: keyword,
    scanned: candidates.length,
    page: current,
    pages,
    total: hits.length,
    hits: hits.slice((current - 1) * size, current * size),
  };
}
