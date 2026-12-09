import { PDFDocument } from "pdf-lib";

type Format = "pdf" | "png" | "jpeg" | "webp" | "csv";
export type ConvertedFile = { title: string; format: Format; bytes: Buffer };
type Input = {
  bytes: (ref: string, extensions: RegExp) => Promise<Buffer>;
  sheetCsv: (ref: string, sheet: string) => Promise<Buffer>;
  signal: AbortSignal;
};
const pdfFile = /\.pdf$/i;
const imageFile = /\.(?:png|jpe?g|webp|bmp|gif|tiff?)$/i;
const maxPages = 300;
const maxOutput = 32 * 1024 * 1024;
const imageLibrary = "sharp";
const loadImageLibrary = async () => (await import(imageLibrary) as typeof import("sharp")).default;

export function localImageRequest(prompt: unknown) {
  return typeof prompt === "string" && /压缩|缩放|缩[小到至成为]|调[整节](?:图片)?(?:大小|尺寸|分辨率)|改[成为到].{0,12}(?:像素|px)|(?:转|做|生成|合并).{0,12}(?:pdf|png|jpe?g|webp)|\b(?:resize|compress|scale|convert)\b/i.test(prompt);
}

export function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error(label + "须为 JSON 对象");
  return value as Record<string, unknown>;
}
export function jsonArgument(value: unknown, label: string) {
  if (typeof value !== "string" || value.length > 60_000) throw Error(label + "须为有效 JSON");
  try { return JSON.parse(value) as unknown; }
  catch { throw Error(label + "须为有效 JSON"); }
}
function text(value: unknown, label: string) {
  if (typeof value !== "string" || !value.trim() || value.length > 1024) throw Error("请填写" + label);
  return value.trim();
}
function integer(value: unknown, label: string, min: number, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw Error(label + "须为 " + min + " 至 " + max + " 的整数");
  return value;
}
function pages(raw: unknown, total: number) {
  if (!Array.isArray(raw) || !raw.length || raw.length > maxPages) throw Error("请提供按顺序排列的页码数组");
  return raw.map(value => integer(value, "页码", 1, total) - 1);
}
function sources(value: unknown, minimum = 1) {
  if (!Array.isArray(value) || value.length < minimum || value.length > 20) throw Error("来源文件数无效");
  return value.map(ref => text(ref, "来源文件引用"));
}

export async function convertFiles(value: unknown, input: Input): Promise<ConvertedFile[]> {
  const spec = objectValue(value, "转换参数");
  const title = text(spec.title, "成果名称").slice(0, 120);
  let totalSize = 0;
  const read = async (ref: string, allowed: RegExp) => {
    input.signal.throwIfAborted();
    try {
      const data = await input.bytes(ref, allowed);
      totalSize += data.length;
      if (totalSize > maxOutput) throw Error("输入文件合计超过 32 MiB");
      return data;
    } catch (error) { throw Error(ref + " · " + (error instanceof Error ? error.message : String(error))); }
  };
  const readPdf = async (ref: string) => {
    const bytes = await read(ref, pdfFile);
    try {
      const doc = await PDFDocument.load(bytes);
      if (!doc.getPageCount() || doc.getPageCount() > maxPages) throw Error("PDF 页数无效或超过 " + maxPages + " 页");
      return doc;
    } catch (error) { throw Error(ref + " · " + (error instanceof Error ? error.message : String(error))); }
  };
  const out: ConvertedFile[] = [];
  const add = (name: string, format: Format, data: Uint8Array) => {
    input.signal.throwIfAborted();
    const bytes = Buffer.from(data);
    if (out.reduce((sum, item) => sum + item.bytes.length, bytes.length) > maxOutput)
      throw Error("转换后的文件合计超过 32 MiB，请拆分操作");
    out.push({ title: name, format, bytes });
  };
  const addPdf = async (name: string, doc: PDFDocument) => add(name, "pdf", await doc.save());
  if (spec.operation === "pdf_merge") {
    const result = await PDFDocument.create();
    for (const ref of sources(spec.sources, 2)) {
      const source = await readPdf(ref);
      if (source.getPageCount() + result.getPageCount() > maxPages) throw Error("合并后超过 " + maxPages + " 页");
      for (const page of await result.copyPages(source, source.getPageIndices())) result.addPage(page);
    }
    await addPdf(title, result);
  } else if (spec.operation === "pdf_extract" || spec.operation === "pdf_split") {
    const source = await readPdf(text(spec.source, "PDF 引用"));
    const count = source.getPageCount();
    const groups = spec.operation === "pdf_extract" ? [pages(spec.pages, count)]
      : Array.isArray(spec.groups) && spec.groups.length ? spec.groups.map(group => pages(group, count))
      : source.getPageIndices().map(index => [index]);
    if (groups.length > 30 || groups.reduce((sum, group) => sum + group.length, 0) > maxPages)
      throw Error("一次最多拆分 30 个 PDF、共 " + maxPages + " 页，请指定拆分范围");
    for (const [index, group] of groups.entries()) {
      input.signal.throwIfAborted();
      const result = await PDFDocument.create();
      for (const page of await result.copyPages(source, group)) result.addPage(page);
      await addPdf(groups.length === 1 ? title : title + " " + (index + 1), result);
    }
  } else if (spec.operation === "image_pdf") {
    const sharp = await loadImageLibrary();
    const result = await PDFDocument.create();
    for (const ref of sources(spec.sources)) {
      const bytes = await read(ref, imageFile);
      let encoded: Buffer;
      try {
        encoded = await sharp(bytes, { limitInputPixels: 32_000_000 }).rotate()
          .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true }).png().toBuffer();
      } catch { throw Error("无法解码图片：" + ref); }
      const image = await result.embedPng(encoded);
      const page = result.addPage([595, 842]);
      const { width, height } = image.scaleToFit(547, 794);
      page.drawImage(image, { x: (595 - width) / 2, y: (842 - height) / 2, width, height });
    }
    await addPdf(title, result);
  } else if (spec.operation === "image_resize" || spec.operation === "image_compress") {
    const source = text(spec.source, "图片引用");
    const bytes = await read(source, imageFile);
    const format = spec.format ?? "jpeg";
    if (format !== "png" && format !== "jpeg" && format !== "webp") throw Error("输出图片格式须为 png、jpeg 或 webp");
    const quality = spec.quality === undefined ? 80 : integer(spec.quality, "质量", 1, 100);
    const width = spec.width === undefined ? undefined : integer(spec.width, "宽度", 1, 8000);
    const height = spec.height === undefined ? undefined : integer(spec.height, "高度", 1, 8000);
    if (spec.operation === "image_resize" && !width && !height) throw Error("缩放至少需要填写宽度或高度");
    if (width && height && width * height > 32_000_000) throw Error("输出像素过多");
    const sharp = await loadImageLibrary();
    const image = sharp(bytes, { limitInputPixels: 32_000_000 }).rotate();
    try {
      if (width || height) {
        const metadata = await image.metadata();
        const dimensions = metadata.autoOrient;
        const scale = Math.min(width ? width / dimensions.width : Infinity, height ? height / dimensions.height : Infinity);
        if (dimensions.width * dimensions.height * scale ** 2 > 32_000_000) throw Error("输出像素过多");
        image.resize(width, height, { fit: "inside" });
      }
      const encoded = await (format === "png" ? image.png({ compressionLevel: 9 }) : image.toFormat(format, { quality })).toBuffer();
      add(title, format, encoded);
    } catch (error) { throw Error(source + " · " + (error instanceof Error ? error.message : String(error))); }
  } else if (spec.operation === "xlsx_csv") {
    const ref = text(spec.source, "Excel 引用");
    try { add(title, "csv", await input.sheetCsv(ref, text(spec.sheet, "工作表名称"))); }
    catch (error) { throw Error(ref + " · " + (error instanceof Error ? error.message : String(error))); }
  } else throw Error("不支持的文件转换操作");
  return out;
}
