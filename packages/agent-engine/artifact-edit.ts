import { posix } from "node:path";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import JSZip from "jszip";
import { objectValue } from "./file-conversion";

export type EditableFormat = "docx" | "xlsx" | "pptx";
type Xml = ReturnType<DOMParser["parseFromString"]>;
type Element = NonNullable<Xml["documentElement"]>;
const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
const presentation = "http://schemas.openxmlformats.org/presentationml/2006/main";
const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const nodeText = (node: Element) => node.textContent ?? "";
const elements = (x: Xml | Element, ns: string, name: string) => Array.from(x.getElementsByTagNameNS(ns, name));
const textRuns = (element: Element, ns: string) => elements(element, ns, "t");
const textOf = (parts: Element[]) => parts.map(nodeText).join("");
const relId = (element: Element) => element.getAttributeNS(relationships, "id") || "";

export function editableFormat(value: string): value is EditableFormat {
  return value === "docx" || value === "xlsx" || value === "pptx";
}

function validateArchive(bytes: Buffer) {
  if (bytes.length > 32 * 1024 * 1024) throw Error("成果文件超过 32 MiB");
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > bytes.length) throw Error("无法读取 Office 文件目录");
  const count = bytes.readUInt16LE(end + 10);
  let cursor = bytes.readUInt32LE(end + 16);
  let total = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) throw Error("无效的 Office 文件目录");
    const size = bytes.readUInt32LE(cursor + 24);
    total += size;
    if (size > 32 * 1024 * 1024 || total > 128 * 1024 * 1024) throw Error("Office 文件解压后过大");
    cursor += 46 + bytes.readUInt16LE(cursor + 28) + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
  }
}

async function openOffice(bytes: Buffer) {
  validateArchive(bytes);
  const zip = await JSZip.loadAsync(bytes);
  async function xml(path: string, optional = false) {
    const file = zip.file(path);
    if (!file) {
      if (optional) return undefined;
      throw Error("成果中缺少必要部件：" + path);
    }
    const source = await file.async("string");
    if (/<!DOCTYPE/i.test(source)) throw Error("不支持带外部声明的 Office XML");
    const parsed = new DOMParser({ onError: (level, message) => {
      if (level !== "warning") throw Error("Office 内容无效：" + message.slice(0, 200));
    } }).parseFromString(source, "application/xml");
    if (!parsed.documentElement) throw Error("Office 部件为空：" + path);
    return parsed;
  }
  function update(path: string, doc: Xml) {
    zip.file(path, new XMLSerializer().serializeToString(doc));
  }
  async function parts(path: string) {
    const relsPath = posix.join(posix.dirname(path), "_rels", posix.basename(path) + ".rels");
    const document = await xml(relsPath);
    const rels = elements(document!, "*", "Relationship");
    return { document: document!, relsPath, rels, part(id: string, prefix: string) {
      const rel = rels.find(node => node.getAttribute("Id") === id);
      const target = rel?.getAttribute("Target");
      const part = target?.startsWith("/") ? posix.normalize(target.slice(1))
        : target ? posix.normalize(posix.join(posix.dirname(path), target)) : "";
      if (!part.startsWith(prefix) || rel?.getAttribute("TargetMode") === "External")
        throw Error("无法定位成果部件");
      return part;
    } };
  }
  return { zip, xml, update, parts, async finish() {
    return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  } };
}

function count(value: unknown, label: string, min: number, max: number) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw Error(label + "超出范围");
  return value;
}
function segment<T>(items: T[], start = 1, maximum = 80) {
  return items.slice(start - 1, start - 1 + maximum);
}

function replaceText(nodes: Element[], value: unknown, current?: unknown) {
  if (typeof value !== "string" || value.length > 16000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\r\n]/.test(value))
    throw Error("替换文字必须是一段有效的纯文本");
  if (!nodes.length) throw Error("该位置没有直接可修改的文字");
  const original = textOf(nodes);
  if (current !== undefined && original !== current) throw Error("此处文字已变化，请重新读取成果结构");
  if (original === value) return;
  let left = 0;
  while (left < original.length && left < value.length && original[left] === value[left]) left++;
  let right = 0;
  while (right < original.length - left && right < value.length - left &&
      original[original.length - right - 1] === value[value.length - right - 1]) right++;
  let start = 0, inserted = false;
  for (const [index, node] of nodes.entries()) {
    const text = nodeText(node);
    const end = start + text.length;
    if (end >= left && (start < original.length - right || !inserted && index === nodes.length - 1 ||
        !inserted && left === original.length - right)) {
      const prefix = text.slice(0, Math.max(0, left - start));
      const suffix = text.slice(Math.min(text.length, original.length - right - start));
      node.textContent = prefix + (inserted ? "" : value.slice(left, value.length - right)) + suffix;
      if (/^\s|\s$/.test(nodeText(node))) node.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
      inserted = true;
    }
    start = end;
  }
}

function cellPosition(value: unknown) {
  const m = typeof value === "string" ? /^([A-Z]{1,3})([1-9]\d{0,6})$/i.exec(value.trim()) : null;
  if (!m) throw Error("Excel 单元格位置无效");
  const col = [...m[1].toUpperCase()].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);
  return { row: count(Number(m[2]), "行号", 1, 1048576), col: count(col, "列号", 1, 16384) };
}
function cellName(row: number, column: number) {
  let name = "";
  for (let n = column; n; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name + row;
}
function cellRange(value: unknown) {
  const refs = typeof value === "string" ? value.split(":") : [];
  if (refs.length < 1 || refs.length > 2) throw Error("请指定 Excel 单元格或范围");
  const start = cellPosition(refs[0]), end = cellPosition(refs[1] ?? refs[0]);
  if (end.row < start.row || end.col < start.col || (end.row - start.row + 1) * (end.col - start.col + 1) > 500)
    throw Error("每次最多检查或修改 500 个连续单元格");
  return { start, end };
}

function direct(element: Element, ns: string, tag: string) {
  return elements(element, ns, tag).filter(node => node.parentNode === element);
}
function replaceCell(doc: Xml, sheetData: Element, rows: Map<number, Element>, at: { row: number; col: number }, value: unknown) {
  if (value !== null && typeof value !== "string" && typeof value !== "boolean" &&
      (typeof value !== "number" || !Number.isFinite(value))) throw Error("单元格内容须为文字、数字、布尔值或 null");
  if (typeof value === "string" && (value.length > 32767 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)))
    throw Error("单元格文字超过 Excel 限制或含不受支持的字符");
  const create = (name: string) => doc.createElementNS(spreadsheet, sheetData.prefix ? sheetData.prefix + ":" + name : name);
  let row = rows.get(at.row);
  if (!row) {
    row = create("row");
    row.setAttribute("r", String(at.row));
    sheetData.insertBefore(row, direct(sheetData, spreadsheet, "row").find(node => Number(node.getAttribute("r")) > at.row) ?? null);
    rows.set(at.row, row);
  }
  const address = cellName(at.row, at.col);
  const existing = direct(row, spreadsheet, "c");
  let cell = existing.find(item => item.getAttribute("r") === address);
  if (!cell) {
    cell = create("c");
    cell.setAttribute("r", address);
    row.insertBefore(cell, existing.find(node => cellPosition(node.getAttribute("r")).col > at.col) ?? null);
  }
  if (direct(cell, spreadsheet, "f").length) throw Error(address + " 包含公式，请选择要输入普通值的单元格");
  for (const child of [...direct(cell, spreadsheet, "v"), ...direct(cell, spreadsheet, "is")]) cell.removeChild(child);
  cell.removeAttribute("t");
  if (value === null) return;
  if (typeof value === "string") {
    cell.setAttribute("t", "inlineStr");
    const inline = create("is"), text = create("t");
    text.textContent = value;
    text.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
    inline.appendChild(text);
    cell.appendChild(inline);
  } else {
    if (typeof value === "boolean") cell.setAttribute("t", "b");
    const child = create("v");
    child.textContent = typeof value === "boolean" ? (value ? "1" : "0") : String(value);
    cell.appendChild(child);
  }
}

async function workbook(file: Awaited<ReturnType<typeof openOffice>>) {
  const path = "xl/workbook.xml";
  const book = (await file.xml(path))!;
  const rels = await file.parts(path);
  return { book, path, sheets: elements(book, spreadsheet, "sheet").map(sheet => ({
    name: sheet.getAttribute("name"), part: rels.part(relId(sheet), "xl/"),
  })) };
}
async function slides(file: Awaited<ReturnType<typeof openOffice>>) {
  const path = "ppt/presentation.xml";
  const doc = (await file.xml(path))!;
  const rels = await file.parts(path);
  const list = elements(doc, presentation, "sldIdLst")[0];
  if (!list) throw Error("演示文稿没有幻灯片");
  const items = direct(list, presentation, "sldId");
  return { path, doc, rels, list, items, part: (slide: Element) => rels.part(relId(slide), "ppt/slides/") };
}

export async function inspectOffice(bytes: Buffer, format: EditableFormat, options: Record<string, unknown> = {}) {
  const file = await openOffice(bytes);
  if (format === "docx") {
    const doc = (await file.xml("word/document.xml"))!;
    const paragraphs = elements(doc, word, "p");
    const start = count(options.start ?? 1, "段落编号", 1, Math.max(paragraphs.length, 1));
    return { total: paragraphs.length, paragraphs: segment(paragraphs, start).map((p, index) => ({
      paragraph: start + index, text: textOf(textRuns(p, word)).slice(0, 1500),
    })) };
  }
  if (format === "xlsx") {
    const { sheets } = await workbook(file);
    const sheet = sheets.find(item => item.name === (options.sheet ?? sheets[0]?.name));
    if (!sheet) throw Error("工作表不存在");
    const doc = (await file.xml(sheet.part))!;
    const all = elements(doc, spreadsheet, "c");
    const range = options.range === undefined ? undefined : cellRange(options.range);
    const selected = range ? all.filter(cell => {
      const { row, col } = cellPosition(cell.getAttribute("r"));
      return row >= range.start.row && row <= range.end.row && col >= range.start.col && col <= range.end.col;
    }) : all;
    const shared = await file.xml("xl/sharedStrings.xml", true);
    const strings = shared ? elements(shared, spreadsheet, "si") : [];
    return { sheets: sheets.map(item => item.name), sheet: sheet.name, cells: selected.slice(0, range ? 500 : 80).map(cell => {
      const raw = direct(cell, spreadsheet, "v")[0]?.textContent ?? "";
      const type = cell.getAttribute("t");
      const text = type === "s" ? (strings[Number(raw)] ? textOf(textRuns(strings[Number(raw)], spreadsheet)) : "")
        : type === "inlineStr" ? textOf(textRuns(cell, spreadsheet)) : raw;
      return { address: cell.getAttribute("r"), value: text.slice(0, 500), formula: direct(cell, spreadsheet, "f")[0]?.textContent };
    }), truncated: !range && all.length > 80 };
  }
  const result = await slides(file);
  const start = count(options.slide ?? 1, "幻灯片编号", 1, result.items.length);
  const inspected = [];
  for (const [offset, slide] of segment(result.items, start, options.slide === undefined ? 20 : 1).entries()) {
    const doc = (await file.xml(result.part(slide)))!;
    inspected.push({ slide: start + offset, blocks: elements(doc, drawing, "p").slice(0, 60).map((paragraph, index) => ({
      block: index + 1, text: textOf(textRuns(paragraph, drawing)).slice(0, 800),
    })) });
  }
  return { total: result.items.length, slides: inspected };
}

export async function editOffice(bytes: Buffer, format: EditableFormat, value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 30) throw Error("每次请提供 1 至 30 项成果修改");
  const ops = value.map(item => objectValue(item, "修改项"));
  const file = await openOffice(bytes);
  if (format === "docx") {
    const path = "word/document.xml", doc = (await file.xml(path))!;
    const paragraphs = elements(doc, word, "p");
    for (const op of ops) {
      if (op.operation !== "replace_paragraph") throw Error("Word 支持 replace_paragraph");
      const p = paragraphs[count(op.paragraph, "段落编号", 1, paragraphs.length) - 1];
      if (elements(p, word, "fldChar").length || elements(p, word, "instrText").length)
        throw Error("此段落包含 Word 字段，请选择普通文本段落");
      replaceText(textRuns(p, word), op.text, op.expected);
    }
    file.update(path, doc);
  } else if (format === "xlsx") {
    const { book, path, sheets } = await workbook(file);
    const cache = new Map<string, Xml>();
    let totalCells = 0;
    for (const op of ops) {
      if (op.operation !== "set_cells") throw Error("Excel 支持 set_cells");
      const sheet = sheets.find(item => item.name === op.sheet);
      if (!sheet) throw Error("工作表不存在");
      const doc = cache.get(sheet.part) ?? (await file.xml(sheet.part))!;
      cache.set(sheet.part, doc);
      const data = elements(doc, spreadsheet, "sheetData")[0];
      if (!data) throw Error("工作表缺少数据区");
      const rows = new Map(direct(data, spreadsheet, "row").map(row => [Number(row.getAttribute("r")), row]));
      const { start, end } = cellRange(op.range);
      const height = end.row - start.row + 1, width = end.col - start.col + 1;
      if (!Array.isArray(op.values) || op.values.length !== height ||
          op.values.some((row: unknown) => !Array.isArray(row) || row.length !== width))
        throw Error("values 的行列数与指定区域不一致");
      totalCells += height * width;
      if (totalCells > 500) throw Error("一次最多修改 500 个单元格");
      op.values.forEach((row: unknown[], r) => row.forEach((value, c) =>
        replaceCell(doc, data, rows, { row: start.row + r, col: start.col + c }, value)));
    }
    for (const [part, doc] of cache) file.update(part, doc);
    let calc = elements(book, spreadsheet, "calcPr")[0];
    if (calc) calc.setAttribute("fullCalcOnLoad", "1");
    else {
      const root = book.documentElement!;
      calc = book.createElementNS(spreadsheet, root.prefix ? root.prefix + ":calcPr" : "calcPr");
      calc.setAttribute("fullCalcOnLoad", "1");
      root.insertBefore(calc, Array.from(root.childNodes).find(node =>
        ["oleSize", "customWorkbookViews", "pivotCaches", "smartTagPr", "smartTagTypes", "webPublishing", "fileRecoveryPr", "webPublishObjects", "extLst"]
          .includes((node as Element).localName ?? "")) ?? null);
    }
    file.update(path, book);
  } else {
    const { doc, path, rels, list, items, part } = await slides(file);
    const active = [...items];
    const edited = new Map<string, Xml>();
    const deleted = new Set<string>();
    for (const op of ops) {
      if (op.operation === "reorder_slides") {
        const order = op.order;
        if (!Array.isArray(order) || order.length !== active.length || new Set(order).size !== order.length)
          throw Error("请提供全部剩余幻灯片的原始编号，每页一次");
        const next = order.map(value => items[count(value, "幻灯片编号", 1, items.length) - 1]);
        if (next.some(slide => !active.includes(slide))) throw Error("排序中包含已删除的幻灯片");
        active.splice(0, active.length, ...next);
        continue;
      }
      const slide = items[count(op.slide, "幻灯片编号", 1, items.length) - 1];
      if (!active.includes(slide)) throw Error("该幻灯片已删除");
      const slidePath = part(slide);
      if (op.operation === "delete_slide") {
        if (active.length === 1) throw Error("演示文稿至少保留一页");
        if (elements(doc, "*", "sectionLst").length || elements(doc, presentation, "custShowLst").length)
          throw Error("此演示文稿含分节或自定义放映，暂不能安全删除页面");
        active.splice(active.indexOf(slide), 1);
        const link = rels.rels.find(rel => rel.getAttribute("Id") === relId(slide));
        link?.parentNode?.removeChild(link);
        deleted.add(slidePath);
      } else if (op.operation === "replace_slide_text") {
        const slideDoc = edited.get(slidePath) ?? (await file.xml(slidePath))!;
        const blocks = elements(slideDoc, drawing, "p");
        const block = blocks[count(op.block, "文字块编号", 1, blocks.length) - 1];
        replaceText(textRuns(block, drawing), op.text, op.expected);
        edited.set(slidePath, slideDoc);
      } else throw Error("PowerPoint 支持 delete_slide、reorder_slides 和 replace_slide_text");
    }
    for (const slide of items) list.removeChild(slide);
    for (const slide of active) list.appendChild(slide);
    for (const [part, slide] of edited) if (!deleted.has(part)) file.update(part, slide);
    if (deleted.size) {
      const typesPath = "[Content_Types].xml", types = (await file.xml(typesPath))!;
      const removed = new Set(deleted);
      for (const slidePath of deleted) {
        const relPath = posix.join(posix.dirname(slidePath), "_rels", posix.basename(slidePath) + ".rels");
        const relations = await file.xml(relPath, true);
        if (relations) {
          for (const rel of elements(relations, "*", "Relationship")) {
            if (!rel.getAttribute("Type")?.endsWith("/notesSlide")) continue;
            const target = rel.getAttribute("Target") ?? "";
            const note = target.startsWith("/") ? posix.normalize(target.slice(1))
              : posix.normalize(posix.join(posix.dirname(slidePath), target));
            if (/^ppt\/notesSlides\/[^/]+\.xml$/.test(note)) {
              removed.add(note);
              removed.add(posix.join(posix.dirname(note), "_rels", posix.basename(note) + ".rels"));
            }
          }
        }
        removed.add(relPath);
      }
      for (const item of elements(types, "*", "Override"))
        if (removed.has((item.getAttribute("PartName") ?? "").slice(1))) item.parentNode?.removeChild(item);
      for (const part of removed) file.zip.remove(part);
      file.update(typesPath, types);
      file.update(rels.relsPath, rels.document);
    }
    file.update(path, doc);
  }
  return file.finish();
}
