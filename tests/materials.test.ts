import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { wordReport } from "../packages/agent-engine/office";
import { material } from "../packages/agent-engine/files";
import { readDocxBlocks, readPdfPages } from "../packages/agent-engine/materials";
import { buildXlsx, readSheetTable, transformTable } from "../packages/agent-engine/tables";

test("表格工具支持筛选、合并、分组与 xlsx 回写", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-tables-"));
  const book = new ExcelJS.Workbook();
  const left = book.addWorksheet("报价A");
  left.addRows([
    ["供应商", "金额", "交期"],
    ["甲公司", 1200, 12],
    ["乙公司", 800, ""],
    ["甲公司", 300, 20],
  ]);
  const right = book.addWorksheet("报价B");
  right.addRows([
    ["供应商", "备注"],
    ["甲公司", "已确认"],
  ]);
  await book.xlsx.writeFile(join(root, "报价.xlsx"));
  const source = await readSheetTable(root, "报价.xlsx", "报价A");
  assert.deepEqual(source.columns, ["供应商", "金额", "交期"]);
  assert.equal(source.rows.length, 3);
  const sources = [source, await readSheetTable(root, "报价.xlsx", "报价B")];
  const mergedOnly = transformTable(sources, [
    { type: "merge", with: 1, leftKey: ["供应商"], rightKey: ["供应商"], how: "left" },
  ]);
  assert.ok(mergedOnly.result.columns.includes("备注"));
  assert.equal(mergedOnly.result.rowCount, 3);
  assert.equal(mergedOnly.result.missing["交期"], 1);
  const merged = transformTable(sources, [
    { type: "merge", with: 1, leftKey: ["供应商"], rightKey: ["供应商"], how: "left" },
    { type: "group", by: ["供应商"], agg: [{ column: "金额", fn: "sum", as: "金额合计" }] },
  ]);
  assert.ok(merged.result.columns.includes("金额合计"));
  assert.equal(merged.result.rowCount, 2);
  const buffer = await buildXlsx([{ name: "汇总", columns: merged.table.columns, rows: merged.table.rows }]);
  const output = join(root, "结果.xlsx");
  await writeFile(output, buffer);
  const reread = await readSheetTable(root, "结果.xlsx");
  assert.equal(reread.sheet, "汇总");
  assert.equal(reread.rows.length, 2);
});

test("docx 按段落读取、csv 直接读取、文本 PDF 按页读取", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-readers-"));
  await writeFile(join(root, "报价.csv"), "供应商,金额\n甲,1200\n");
  assert.match(await material(root, "报价.csv"), /供应商,金额/);
  await writeFile(join(root, "报告.docx"), await wordReport("# 交期规则\n超过 15 天需说明。"));
  const docx = await readDocxBlocks(root, "报告.docx");
  assert.equal(docx.blocks[0].type, "heading");
  assert.match(docx.blocks.map((block) => block.text).join("\n"), /超过 15 天/);
  const pdf = [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj",
    "4 0 obj << /Length 44 >>",
    "stream",
    "BT /F1 12 Tf 72 712 Td (Delivery 18 days) Tj ET",
    "endstream",
    "endobj",
    "trailer << /Root 1 0 R >>",
    "%%EOF",
  ].join("\n");
  await writeFile(join(root, "规则.pdf"), pdf, "latin1");
  const pages = await readPdfPages(root, "规则.pdf");
  assert.equal(pages.pageCount, 1);
  assert.match(pages.pages[0].text, /Delivery 18 days/);
});
