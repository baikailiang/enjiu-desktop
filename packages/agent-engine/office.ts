import ExcelJS from "exceljs";
import JSZip from "jszip";
import { open } from "node:fs/promises";
import { parseMarkdownDocument } from "./markdown-document";
import { markdownToDocx, type MarkdownWordOptions } from "./markdown-to-word";
import { openMaterial, type MaterialRead } from "./files";
import { WordTemplateError, wordTemplateReadError } from "./word-template-status";
export async function readWorkbook(root: string, path: string, beforeRead?: MaterialRead) {
  const file = await openMaterial(root, path, /\.xlsx$/i, beforeRead);
  let bytes: Buffer;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024)
      throw Error("工作簿大小上限为 8 MiB");
    bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const r = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!r.bytesRead) throw Error("工作簿读取不完整");
      offset += r.bytesRead;
    }
  } finally {
    await file.close();
  }
  // Reject large expanded workbooks before the XML reader allocates their contents.
  const end = bytes.lastIndexOf(Buffer.from([80, 75, 5, 6]));
  if (end < 0 || end + 22 > bytes.length) throw Error("无效的 XLSX 压缩包");
  let pos = bytes.readUInt32LE(end + 16),
    expanded = 0;
  for (let n = 0; n < bytes.readUInt16LE(end + 10); n++) {
    if (pos + 46 > end || bytes.readUInt32LE(pos) !== 0x02014b50)
      throw Error("工作簿目录无效");
    expanded += bytes.readUInt32LE(pos + 24);
    if (expanded > 32 * 1024 * 1024) throw Error("工作簿解压后超过 32 MiB");
    pos +=
      46 +
      bytes.readUInt16LE(pos + 28) +
      bytes.readUInt16LE(pos + 30) +
      bytes.readUInt16LE(pos + 32);
  }
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Uint8Array.from(bytes).buffer);
  let chars = 0;
  return book.worksheets.map((sheet) => {
    const rows: string[][] = [];
    sheet.eachRow((row) => {
      const cells: string[] = [];
      row.eachCell((cell) => {
        const value = cell.value;
        const text =
          value instanceof Date
            ? value.toISOString().slice(0, 10)
            : value &&
                typeof value === "object" &&
                "formula" in value &&
                value.result == null
              ? "[公式无缓存值]"
              : cell.text;
        const entry = cell.address + "=" + text;
        chars += entry.length + 4;
        if (chars > 90000) throw Error("工作簿内容过长，请拆分报价工作表");
        cells.push(entry);
      });
      rows.push(cells);
    });
    return { sheet: sheet.name, rows };
  });
}
function decodeXml(value: string) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, code) =>
      String.fromCodePoint(parseInt(code, 16)),
    );
}

export async function wordTemplateText(file: string, template = file) {
  let bytes: Buffer;
  try {
    const handle = await open(file);
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new WordTemplateError("template_invalid", template);
      if (stat.size > 8 * 1024 * 1024) throw new WordTemplateError("template_too_large", template);
      bytes = await handle.readFile();
    } finally {
      await handle.close();
    }
  } catch (error) {
    throw wordTemplateReadError(template, error);
  }
  if (bytes.length > 8 * 1024 * 1024) throw new WordTemplateError("template_too_large", template);
  const xml = await JSZip.loadAsync(bytes).then(zip => zip.file("word/document.xml")?.async("string")).catch(() => undefined);
  if (!xml) throw new WordTemplateError("template_invalid", template);
  const paragraphs = xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const runs = paragraph.match(/<w:t\b[^>]*>[\s\S]*?<\/w:t>/g) ?? [];
    const value = runs
      .map((run) => decodeXml(run.replace(/^<w:t\b[^>]*>/, "").replace(/<\/w:t>$/, "")))
      .join("")
      .trim();
    if (value) lines.push(value);
  }
  if (!lines.length) throw new WordTemplateError("template_empty", template);
  const text = lines.join("\n");
  if (text.length > 60000) throw new WordTemplateError("template_too_large", template);
  return text;
}

export function composeWordTemplate(template: string, content: string) {
  const title = /^#{1,3}\s+(.+)$/m.exec(content)?.[1]?.trim() || "专家报告";
  const date = new Date().toISOString().slice(0, 10);
  const hasContent = /\{\{\s*content\s*\}\}/i.test(template);
  const composed = template
    .replace(/\{\{\s*title\s*\}\}/gi, title)
    .replace(/\{\{\s*date\s*\}\}/gi, date)
    .replace(/\{\{\s*content\s*\}\}/gi, content);
  return hasContent ? composed : composed + "\n\n" + content;
}

export async function wordReport(content: string, options?: MarkdownWordOptions) {
  return markdownToDocx(parseMarkdownDocument(content), options);
}
