import ExcelJS from "exceljs";
import JSZip from "jszip";
import { openMaterial, type MaterialRead } from "./files";

export type Cell = string | number;
export type Table = { columns: string[]; rows: Record<string, Cell>[] };

function cellText(value: ExcelJS.CellValue | undefined): Cell {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "number" || typeof value === "string") return value;
  if (typeof value === "object") {
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("result" in value && (typeof value.result === "number" || typeof value.result === "string"))
      return value.result;
    if ("richText" in value && Array.isArray(value.richText))
      return value.richText.map((item) => item.text).join("");
  }
  return String(value);
}

const parseError = "工作簿无法解析，请确认是有效的 .xlsx 文件";

async function parseWorkbook(bytes: Buffer) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Uint8Array.from(bytes).buffer);
  return book;
}

/** 仅去掉 XML 元素名上的命名空间前缀（<x:row> → <row>），保留 r:id 这类属性前缀。 */
async function stripElementPrefixes(bytes: Buffer) {
  const zip = await JSZip.loadAsync(bytes);
  for (const name of Object.keys(zip.files)) {
    if (!/\.xml$/i.test(name) || zip.files[name].dir) continue;
    const text = await zip.file(name)!.async("string");
    zip.file(name, text.replace(/<(\/?)[A-Za-z_][\w.-]*:/g, "<$1"));
  }
  return zip.generateAsync({ type: "nodebuffer" });
}

async function loadTableBook(root: string, relative: string, beforeRead?: MaterialRead) {
  const file = await openMaterial(root, relative, /\.xlsx$/i, beforeRead);
  let bytes: Buffer;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024)
      throw Error("工作簿大小上限为 8 MiB");
    bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!read.bytesRead) throw Error("工作簿读取不完整");
      offset += read.bytesRead;
    }
  } finally {
    await file.close();
  }
  let book: ExcelJS.Workbook;
  try {
    book = await parseWorkbook(bytes);
  } catch {
    // 部分导出器（如 WPS）给 SpreadsheetML 元素加了命名空间前缀（<x:row>）。
    // 规范允许任意前缀，但 ExcelJS 按元素名匹配；去掉元素前缀后重试。
    let compatible: Buffer;
    try {
      compatible = await stripElementPrefixes(bytes);
    } catch {
      throw Error(parseError);
    }
    try {
      book = await parseWorkbook(compatible);
    } catch {
      throw Error(parseError);
    }
  }
  return book;
}

export async function readSheetTable(
  root: string,
  relative: string,
  sheet?: string,
  beforeRead?: MaterialRead,
): Promise<Table & { sheet: string; sheetNames: string[]; headerRow: number }> {
  const book = await loadTableBook(root, relative, beforeRead);
  const target = sheet
    ? book.getWorksheet(sheet)
    : book.worksheets.find((item) => item.rowCount > 0);
  if (!target)
    throw Error(
      sheet
        ? "找不到工作表：" + sheet + "（可用：" + book.worksheets.map((item) => item.name).join("、") + "）"
        : "工作簿没有可读取的工作表",
    );
  let header: string[] = [];
  let headerRow = 0;
  const rows: Record<string, Cell>[] = [];
  target.eachRow((row) => {
    const values: Cell[] = [];
    const width = Math.max(row.cellCount, 1);
    for (let index = 1; index <= width; index++) values.push(cellText(row.getCell(index).value));
    if (!header.length) {
      if (values.every((value) => value === "")) return;
      header = values.map((value, index) => String(value || "列" + (index + 1)));
      headerRow = row.number;
      return;
    }
    if (values.every((value) => value === "")) return;
    const record: Record<string, Cell> = {};
    header.forEach((name, index) => (record[name] = values[index] ?? ""));
    rows.push(record);
  });
  if (!header.length) throw Error("工作表没有表头");
  return {
    sheet: target.name,
    sheetNames: book.worksheets.map((item) => item.name),
    headerRow,
    columns: header,
    rows,
  };
}

function text(value: Cell | undefined) {
  return value == null ? "" : String(value).trim();
}
function number(value: Cell | undefined) {
  if (typeof value === "number") return value;
  const cleaned = text(value).replace(/[,，¥￥\s]/g, "");
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : undefined;
}
function compare(left: Cell | undefined, right: Cell | undefined) {
  const a = number(left),
    b = number(right);
  if (a !== undefined && b !== undefined) return a - b;
  return text(left).localeCompare(text(right), "zh-CN");
}
function matches(value: Cell | undefined, op: string, expected?: Cell) {
  const current = number(value),
    target = expected === undefined ? undefined : number(expected);
  switch (op) {
    case "empty":
      return text(value) === "";
    case "notEmpty":
      return text(value) !== "";
    case "eq":
      return text(value) === text(expected);
    case "neq":
      return text(value) !== text(expected);
    case "contains":
      return text(value).includes(text(expected));
    case "in":
      return text(expected)
        .split(/[、,，;；|]/)
        .map((item) => item.trim())
        .filter(Boolean)
        .includes(text(value));
    case "gt":
      return current !== undefined && target !== undefined && current > target;
    case "gte":
      return current !== undefined && target !== undefined && current >= target;
    case "lt":
      return current !== undefined && target !== undefined && current < target;
    case "lte":
      return current !== undefined && target !== undefined && current <= target;
    default:
      throw Error("不支持的筛选条件：" + op);
  }
}

function needColumns(table: Table, columns: string[] | undefined, label: string) {
  const list = (columns ?? []).filter((item) => typeof item === "string" && item.trim());
  if (!list.length) throw Error(label + "需要指定列名");
  for (const column of list)
    if (!table.columns.includes(column))
      throw Error(label + "列不存在：" + column + "（可用：" + table.columns.join("、") + "）");
  return list;
}

function stats(table: Table) {
  const missing: Record<string, number> = {};
  for (const column of table.columns)
    missing[column] = table.rows.filter((row) => text(row[column]) === "").length;
  const anomalies: Array<{ row: number; reason: string }> = [];
  return { missing, anomalies };
}

export function transformTable(
  sources: Table[],
  ops: Array<Record<string, unknown>>,
) {
  if (!sources.length) throw Error("表格处理至少需要一张来源表");
  let table: Table = { columns: [...sources[0].columns], rows: sources[0].rows.map((row) => ({ ...row })) };
  const duplicateKeys: Array<{ keys: string; count: number }> = [];
  const anomalies: Array<{ row: number; reason: string }> = [];
  for (const op of ops) {
    const type = String(op.type ?? "");
    if (type === "filter") {
      const column = String(op.column ?? "");
      needColumns(table, [column], "筛选");
      table = {
        columns: table.columns,
        rows: table.rows.filter((row) => matches(row[column], String(op.op ?? "eq"), op.value as Cell)),
      };
    } else if (type === "sort") {
      const by = needColumns(table, Array.isArray(op.by) ? (op.by as string[]) : [String(op.by ?? "")], "排序");
      const direction = op.order === "desc" ? -1 : 1;
      table = {
        columns: table.columns,
        rows: [...table.rows].sort((a, b) => {
          for (const column of by) {
            const diff = compare(a[column], b[column]) * direction;
            if (diff) return diff;
          }
          return 0;
        }),
      };
    } else if (type === "dedupe") {
      const by = needColumns(table, (op.by as string[]) ?? table.columns, "去重");
      const seen = new Map<string, number>();
      const rows: Record<string, Cell>[] = [];
      for (const row of table.rows) {
        const key = by.map((column) => text(row[column])).join("\u0001");
        const count = seen.get(key) ?? 0;
        seen.set(key, count + 1);
        if (!count) rows.push(row);
      }
      for (const [key, count] of seen)
        if (count > 1)
          duplicateKeys.push({ keys: key.split("\u0001").join(" | "), count });
      table = { columns: table.columns, rows };
    } else if (type === "merge") {
      const index = Number(op.with ?? 1);
      const other = sources[index];
      if (!other) throw Error("合并来源序号无效：" + index);
      const leftKey = needColumns(table, op.leftKey as string[], "合并左键");
      const rightKey = needColumns(other, op.rightKey as string[], "合并右键");
      if (leftKey.length !== rightKey.length) throw Error("合并左右键数量不一致");
      const how = op.how === "inner" ? "inner" : "left";
      const suffixes = Array.isArray(op.suffix) ? (op.suffix as string[]) : ["", "_2"];
      const rightNames = other.columns.filter((column) => !rightKey.includes(column));
      const collisions = rightNames.filter((column) => table.columns.includes(column));
      if (collisions.length && suffixes[0] === "" && suffixes[1] === "")
        throw Error("合并后列名冲突：" + collisions.join("、") + "；请指定列名后缀");
      const outputColumns = [
        ...table.columns,
        ...rightNames.map((column) => (table.columns.includes(column) ? column + (suffixes[1] || "_2") : column)),
      ];
      const rightRows = new Map<string, Record<string, Cell>[]>();
      for (const row of other.rows) {
        const key = rightKey.map((column) => text(row[column])).join("\u0001");
        const list = rightRows.get(key) ?? [];
        list.push(row);
        rightRows.set(key, list);
      }
      let unmatched = 0;
      const rows: Record<string, Cell>[] = [];
      for (const row of table.rows) {
        const key = leftKey.map((column) => text(row[column])).join("\u0001");
        const found = rightRows.get(key);
        if (!found) {
          unmatched++;
          if (how === "inner") continue;
          rows.push({ ...row });
          continue;
        }
        for (const match of found) {
          const merged: Record<string, Cell> = { ...row };
          rightNames.forEach((column, idx) => {
            const name = table.columns.includes(column) ? column + (suffixes[1] || "_2") : column;
            merged[name] = match[column];
          });
          rows.push(merged);
        }
      }
      if (unmatched)
        anomalies.push({ row: 0, reason: "合并时 " + unmatched + " 行未找到匹配键（" + how + " 合并）" });
      table = { columns: outputColumns, rows };
    } else if (type === "group") {
      const by = needColumns(table, op.by as string[], "分组");
      const aggregates = Array.isArray(op.agg) ? (op.agg as Array<Record<string, string>>) : [];
      if (!aggregates.length) throw Error("分组需要至少一个汇总列");
      for (const item of aggregates)
        if (!table.columns.includes(item.column ?? ""))
          throw Error("汇总列不存在：" + item.column);
      const groups = new Map<string, Record<string, Cell>[]>();
      for (const row of table.rows) {
        const key = by.map((column) => text(row[column])).join("\u0001");
        const list = groups.get(key) ?? [];
        list.push(row);
        groups.set(key, list);
      }
      const rows: Record<string, Cell>[] = [];
      for (const [, list] of groups) {
        const merged: Record<string, Cell> = {};
        by.forEach((column) => (merged[column] = list[0][column]));
        for (const item of aggregates) {
          const column = String(item.column);
          const fn = String(item.fn ?? "sum");
          const label = String(item.as ?? fn + "(" + column + ")");
          const values = list.map((row) => number(row[column])).filter((value): value is number => value !== undefined);
          if (values.length < list.length)
            anomalies.push({ row: 0, reason: label + " 有 " + (list.length - values.length) + " 个非数字值已跳过" });
          merged[label] =
            fn === "count"
              ? list.length
              : !values.length
                ? ""
                : fn === "sum"
                  ? Math.round(values.reduce((sum, value) => sum + value, 0) * 10000) / 10000
                  : fn === "avg"
                    ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10000) / 10000
                    : fn === "min"
                      ? Math.min(...values)
                      : fn === "max"
                        ? Math.max(...values)
                        : (() => {
                            throw Error("不支持的汇总方式：" + fn);
                          })();
        }
        rows.push(merged);
      }
      table = { columns: [...by, ...aggregates.map((item) => String(item.as ?? item.fn + "(" + item.column + ")"))], rows };
    } else if (type === "compare") {
      const index = Number(op.with ?? 1);
      const other = sources[index];
      if (!other) throw Error("比较来源序号无效：" + index);
      const leftKey = needColumns(table, op.leftKey as string[], "比较左键");
      const rightKey = needColumns(other, op.rightKey as string[], "比较右键");
      const columns = needColumns(table, (op.columns as string[]) ?? table.columns, "比较列");
      const index2 = new Map(other.rows.map((row) => [rightKey.map((column) => text(row[column])).join("\u0001"), row]));
      let added = 0, removed = 0, changed = 0;
      const rows: Record<string, Cell>[] = [];
      for (const row of table.rows) {
        const key = leftKey.map((column) => text(row[column])).join("\u0001");
        const otherRow = index2.get(key);
        if (!otherRow) {
          removed++;
          rows.push({ ...row, 比较结果: "仅左侧存在" });
          continue;
        }
        index2.delete(key);
        const diff = columns.filter((column) => text(row[column]) !== text(otherRow[column]));
        if (diff.length) {
          changed++;
          rows.push({ ...row, 比较结果: "不一致：" + diff.join("、") });
        } else rows.push({ ...row, 比较结果: "一致" });
      }
      for (const row of index2.values()) {
        added++;
        rows.push({ ...row, 比较结果: "仅右侧存在" });
      }
      anomalies.push({ row: 0, reason: "比较结果：新增 " + added + "，缺失 " + removed + "，不一致 " + changed });
      table = { columns: [...table.columns, "比较结果"], rows };
    } else throw Error("不支持的表格操作：" + type);
  }
  const meta = stats(table);
  return {
    table,
    result: {
      columns: table.columns,
      rowCount: table.rows.length,
      missing: meta.missing,
      duplicateKeys: duplicateKeys.slice(0, 20),
      anomalies: [...anomalies, ...meta.anomalies].slice(0, 20),
      sample: table.rows.slice(0, 20),
    },
  };
}

export async function buildXlsx(sheets: Array<{ name: string; columns: string[]; rows: Record<string, Cell>[] }>) {
  const book = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const worksheet = book.addWorksheet(sheet.name.slice(0, 31) || "Sheet1");
    worksheet.addRow(sheet.columns);
    worksheet.getRow(1).font = { bold: true };
    for (const row of sheet.rows) worksheet.addRow(sheet.columns.map((column) => row[column] ?? ""));
    worksheet.columns.forEach((column) => {
      column.width = 16;
    });
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

export async function exportSheetCsv(root: string, relative: string, sheet: string, beforeRead?: MaterialRead) {
  const book = await loadTableBook(root, relative, beforeRead);
  const target = book.getWorksheet(sheet);
  if (!target) throw Error("找不到工作表：" + sheet);
  if (target.rowCount * target.columnCount > 500_000) throw Error("工作表范围过大，请先缩小要导出的范围");
  const lines: string[] = [];
  let size = 0;
  for (let row = 1; row <= target.rowCount; row++) {
    const current = target.getRow(row);
    const line = Array.from({ length: target.columnCount }, (_, column) => escapeCsv(cellText(current.getCell(column + 1).value))).join(",");
    size += Buffer.byteLength(line) + 2;
    if (size > 32 * 1024 * 1024) throw Error("CSV 文件超过 32 MiB");
    lines.push(line);
  }
  return Buffer.from("\ufeff" + lines.join("\r\n"));
}

function escapeCsv(value: Cell) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function buildCsv(table: Table) {
  return [table.columns, ...table.rows.map((row) => table.columns.map((column) => row[column]))]
    .map((row) => row.map(escapeCsv).join(","))
    .join("\r\n");
}
