import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import ExcelJS from "exceljs";

import JSZip from "jszip";
import sharp from "sharp";
import { editOffice, inspectOffice } from "../packages/agent-engine/artifact-edit";
import { convertFiles } from "../packages/agent-engine/file-conversion";
import { createFileBatches } from "../packages/agent-engine/file-batches";
import { searchFiles } from "../packages/agent-engine/materials";
import { wordReport } from "../packages/agent-engine/office";
import { Store } from "../packages/agent-engine/store";
import { exportSheetCsv } from "../packages/agent-engine/tables";
import { workMatch, workQuery, workSearchCriteria } from "../packages/agent-engine/work-tools";

async function fixture<T>(fn: (root: string) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), "work-tools-"));
  try { return await fn(root); }
  finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
}

test("批量文件整理预览、拒绝、重名保留、重复确认、大小写改名和撤销冲突", () => fixture(async root => {
  const store = new Store(join(root, "sqlite"));
  try {
    const files = join(root, "files");
    await mkdir(files);
    const workspace = store.workspace(files);
    const session = store.begin({ workspace, requestId: randomUUID(), prompt: "整理文件", bases: [] });
    const controller = new AbortController();
    let allow = false, confirmations = 0;
    const scope = { run: session.id, session: session.session, owner: "account-a", root: files, protectedRoots: [],
      signal: controller.signal, canPreview: () => true,
      review: async () => { confirmations++; if (!allow) throw Error("已拒绝"); } };
    const engine = createFileBatches(store.db);
    for (const [name, body] of [["report.TXT", "A"], ["items.txt", "B"], ["existing.txt", "保留"], ["copy.txt", "C"]])
      await writeFile(join(files, name), body);
    await assert.rejects(engine.preview(scope, [{ kind: "mkdir", to: "../越界" }]), /路径/);
    const preview = await engine.preview(scope, [
      { kind: "mkdir", to: "归档" }, { kind: "rename", from: "report.TXT", to: "Report.txt" },
      { kind: "move", from: "items.txt", to: "归档/items.txt" },
      { kind: "copy", from: "copy.txt", to: "existing.txt" }, { kind: "copy", from: "copy.txt", to: "归档/copy.txt" },
    ]);
    assert.deepEqual(preview.operations.map(item => item.status), ["ready", "ready", "ready", "conflict", "ready"]);
    await assert.rejects(engine.apply(scope, preview.batchId), /拒绝/);
    assert.equal(await readFile(join(files, "items.txt"), "utf8"), "B");
    assert.equal((await readdir(files)).includes("归档"), false);
    allow = true;
    const result = await engine.apply(scope, preview.batchId);
    assert.equal(confirmations, 2);
    assert.deepEqual(await engine.apply(scope, preview.batchId), { ...result, interrupted: false });
    assert.equal(confirmations, 2);
    assert.equal((await readdir(files)).includes("Report.txt"), true);
    assert.equal(await readFile(join(files, "归档", "items.txt"), "utf8"), "B");
    assert.equal(await readFile(join(files, "existing.txt"), "utf8"), "保留");
    assert.equal(await readFile(join(files, "归档", "copy.txt"), "utf8"), "C");
    await writeFile(join(files, "归档", "items.txt"), "用户修改了这个文件");
    await assert.rejects(engine.apply({ ...scope, owner: "account-b" }, preview.batchId, true), /无权/);
    const undone = await engine.apply(scope, preview.batchId, true);
    assert.match(undone.operations[2].reason!, /目标已变化/);
    assert.equal(await readFile(join(files, "归档", "items.txt"), "utf8"), "用户修改了这个文件");
    assert.equal((await readdir(files)).includes("report.TXT"), true);
    assert.equal((await readdir(join(files, "归档"))).includes("copy.txt"), false);

    const changed = await engine.preview(scope, [{ kind: "move", from: "copy.txt", to: "新文件.txt" }]);
    await writeFile(join(files, "copy.txt"), "确认前变化");
    assert.match((await engine.apply(scope, changed.batchId)).operations[0].reason!, /重新预览/);
    const stopping = await engine.preview(scope, [{ kind: "mkdir", to: "中断目录" }]);
    const abort = new AbortController();
    const stopped = await engine.apply({ ...scope, signal: abort.signal, review: async () => abort.abort() }, stopping.batchId);
    assert.equal(stopped.operations[0].status, "failed");
    assert.equal((await readdir(files)).includes("中断目录"), false);

    const paused = await engine.preview(scope, [{ kind: "mkdir", to: "已写入" }, { kind: "mkdir", to: "未写入" }]);
    let entries = 0;
    await assert.rejects(engine.apply({ ...scope, guard: () => { if (++entries === 2) throw Error("执行期间中断"); } }, paused.batchId), /执行期间中断/);
    const restarted = createFileBatches(store.db);
    const partial = await restarted.apply(scope, paused.batchId);
    assert.equal("interrupted" in partial && partial.interrupted, true);
    assert.deepEqual(partial.operations.map(item => item.status), ["done", "ready"]);
    await restarted.apply(scope, paused.batchId, true);
    assert.equal((await readdir(files)).includes("已写入"), false);
    assert.equal((await readdir(files)).includes("未写入"), false);
  } finally { store.db.close(); }
}));

test("定点编辑 Word、Excel 和 PowerPoint，保留其他段落、公式、样式、工作表和幻灯片备注", async () => {
  const word = await wordReport("# 采购说明\n\n仅更新这段正文。\n\n保留此处。");
  const old = await inspectOffice(word, "docx");
  const paragraph = old.paragraphs!.find(item => item.text.includes("仅更新"))!;
  const revised = await editOffice(word, "docx", [{ operation: "replace_paragraph", paragraph: paragraph.paragraph, text: "仅更新第一段正文。", expected: paragraph.text }]);
  assert.match(JSON.stringify(await inspectOffice(revised, "docx")), /仅更新第一段正文。.*保留此处。/);
  assert.match(JSON.stringify(await inspectOffice(word, "docx")), /仅更新这段正文/);
  await assert.rejects(editOffice(word, "docx", [{ operation: "replace_paragraph", paragraph: paragraph.paragraph, text: "错误", expected: "不匹配" }]), /已变化/);
  const wordZip = await JSZip.loadAsync(word), revisedZip = await JSZip.loadAsync(revised);
  assert.equal(await revisedZip.file("word/styles.xml")!.async("string"), await wordZip.file("word/styles.xml")!.async("string"));

  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("报价");
  sheet.getCell("A1").value = "旧采购价";
  sheet.getCell("A1").font = { bold: true, color: { argb: "FF006674" } };
  sheet.getCell("B2").value = { formula: "1+7", result: 8 };
  book.addWorksheet("保留").getCell("C3").value = "第二张工作表";
  const workbook = Buffer.from(await book.xlsx.writeBuffer());
  const updated = await editOffice(workbook, "xlsx", [
    { operation: "set_cells", sheet: "报价", range: "A1:B1", values: [["新采购价", 45]] },
  ]);
  const reopened = new ExcelJS.Workbook();
  await reopened.xlsx.load(Uint8Array.from(updated).buffer);
  const actual = reopened.getWorksheet("报价")!;
  assert.equal(actual.getCell("A1").value, "新采购价");
  assert.equal(actual.getCell("A1").font.color?.argb, "FF006674");
  assert.equal(actual.getCell("B1").value, 45);
  assert.equal(actual.getCell("B2").formula, "1+7");
  assert.equal(reopened.getWorksheet("保留")!.getCell("C3").value, "第二张工作表");

  const PptxGenJS = createRequire(import.meta.url)("pptxgenjs") as typeof import("pptxgenjs").default;
  const deck = new PptxGenJS();
  for (const title of ["片头", "待删页", "总结"]) {
    const slide = deck.addSlide();
    slide.addText(title, { x: 0.5, y: 0.5, w: 5, h: 1, bold: true, color: "006674" });
    slide.addNotes("备注：" + title);
  }
  const before = Buffer.from(await deck.write({ outputType: "nodebuffer" }) as Buffer);
  const after = await editOffice(before, "pptx", [
    { operation: "delete_slide", slide: 2 },
    { operation: "reorder_slides", order: [3, 1] },
    { operation: "replace_slide_text", slide: 3, block: 1, text: "总结更新", expected: "总结" },
  ]);
  const slides = await inspectOffice(after, "pptx");
  assert.equal(slides.total, 2);
  assert.deepEqual(slides.slides?.map(slide => slide.blocks[0].text), ["总结更新", "片头"]);
  const deckZip = await JSZip.loadAsync(before), newDeckZip = await JSZip.loadAsync(after);
  for (const name of ["ppt/notesSlides/notesSlide1.xml", "ppt/notesSlides/notesSlide3.xml", "ppt/slideLayouts/slideLayout1.xml"])
    assert.equal(await newDeckZip.file(name)!.async("string"), await deckZip.file(name)!.async("string"));
  assert.equal(newDeckZip.file("ppt/slides/slide2.xml"), null);
});

test("本地 PDF 抽页、拆分、图片转 PDF 和缩放压缩，Excel 原始单元格顺序正确导出 CSV", () => fixture(async root => {
  const pdf = await PDFDocument.create();
  for (const width of [120, 180, 230]) pdf.addPage([width, 300]);
  await writeFile(join(root, "source.pdf"), await pdf.save());
  await sharp({ create: { width: 80, height: 40, channels: 3, background: "#4080b0" } }).png().toFile(join(root, "source.png"));
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("采购");
  sheet.addRow(["备注", "备注"]);
  sheet.addRow(["中文,多行\n下一行", '包含"引号"']);
  await workbook.xlsx.writeFile(join(root, "book.xlsx"));
  const input = {
    bytes: (ref: string, _ext: RegExp) => readFile(join(root, ref)),
    sheetCsv: (ref: string, sheet: string) => exportSheetCsv(root, ref, sheet),
    signal: new AbortController().signal,
  };
  const [extract] = await convertFiles({ operation: "pdf_extract", source: "source.pdf", pages: [3, 1], title: "抽页" }, input);
  assert.deepEqual((await PDFDocument.load(extract.bytes)).getPages().map(page => page.getWidth()), [230, 120]);
  assert.equal((await convertFiles({ operation: "pdf_split", source: "source.pdf", groups: [[3], [1, 2]], title: "拆分" }, input)).length, 2);
  const [picturePdf] = await convertFiles({ operation: "image_pdf", sources: ["source.png"], title: "图片 PDF" }, input);
  assert.equal((await PDFDocument.load(picturePdf.bytes)).getPageCount(), 1);
  const [picture] = await convertFiles({ operation: "image_resize", source: "source.png", width: 30, quality: 75, title: "缩放" }, input);
  const metadata = await sharp(picture.bytes).metadata();
  assert.deepEqual([metadata.width, metadata.height, metadata.format], [30, 15, "jpeg"]);
  const [csv] = await convertFiles({ operation: "xlsx_csv", source: "book.xlsx", sheet: "采购", title: "CSV" }, input);
  assert.equal(csv.bytes.toString("utf8"), '\ufeff备注,备注\r\n"中文,多行\n下一行","包含""引号"""');
  await assert.rejects(convertFiles({ operation: "pdf_extract", source: "source.pdf", pages: [4], title: "抽页" }, input), /页码/);
}));

test("资料查找能用扩展名和日期定位文件，设备规则禁止的条目保持隐藏", () => fixture(async root => {
  await writeFile(join(root, "采购-报价.docx"), "内容");
  await writeFile(join(root, "采购-照片.png"), "内容");
  await writeFile(join(root, "采购-隐藏.png"), "内容");
  const filters = workQuery({ query: "采购", sources: ["materials"], extensions: [".PNG"], after: "2020-01-01", before: "2099-01-01" });
  const result = await searchFiles([{ label: "main", root }], [], filters.query, 1, true, path => !path.includes("隐藏"),
    (name, at) => workMatch({ name, at }, filters));
  assert.deepEqual(result.hits.map(item => item.ref), ["main/采购-照片.png"]);
  assert.equal(typeof result.hits[0].at, "number");
  assert.deepEqual(workSearchCriteria(workQuery({ query: " 采购 ", sources: ["history", "team", "history"],
    extensions: [".DOCX", "docx"], after: "2020-01-01", before: "2099-01-01" }), ["team"]), {
    query: "采购", sources: ["history"], extensions: ["docx"], after: "2020-01-01", before: "2099-01-01", unavailableSources: ["team"],
  });
  assert.throws(() => workQuery({ after: "2026-02-30" }), /有效/);
}));
