import type { Table } from "./tables";

export interface DocumentStats {
  sections: number;
  tables: Array<{ columns: number; rows: number; source?: string }>;
  totalRows: number;
}

function escapeCell(value: unknown) {
  return String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

export function markdownTable(table: Table) {
  if (!table.columns.length) throw Error("表格缺少列名");
  if (!table.rows.length) throw Error("表格没有数据行");
  const head = "| " + table.columns.map(escapeCell).join(" | ") + " |";
  const separator = "| " + table.columns.map(() => "---").join(" | ") + " |";
  const body = table.rows.map((row) => "| " + table.columns.map((column) => escapeCell(row[column])).join(" | ") + " |");
  return [head, separator, ...body].join("\n");
}

function tableFromValue(value: unknown, tables: Map<string, Table>): { table: Table; source?: string } {
  if (typeof value === "string") {
    if (!value.startsWith("table:")) throw Error("表格引用必须使用 transform_table 返回的 table 标识");
    const table = tables.get(value.slice(6));
    if (!table) throw Error("表格处理结果已过期，请重新运行 transform_table");
    return { table, source: value };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("文档表格格式无效");
  const spec = value as Record<string, unknown>;
  if (typeof spec.source === "string") {
    const resolved = tableFromValue(spec.source, tables);
    let table = { columns: [...resolved.table.columns], rows: resolved.table.rows.map((row) => ({ ...row })) };
    if (Array.isArray(spec.columns) && spec.columns.length) {
      const wanted = spec.columns.filter((item): item is string => typeof item === "string" && Boolean(item.trim()));
      if (wanted.some((column) => !table.columns.includes(column)))
        throw Error("文档表格引用包含不存在的列：" + wanted.filter((column) => !table.columns.includes(column)).join("、"));
      table = {
        columns: wanted,
        rows: table.rows.map((row) => Object.fromEntries(wanted.map((column) => [column, row[column]]))),
      };
    }
    return { table, source: resolved.source };
  }
  if (!Array.isArray(spec.rows)) throw Error("文档表格缺少 rows 或 table 引用");
  const rows = spec.rows;
  if (!rows.length) throw Error("文档表格没有数据行");
  const columns = Array.isArray(spec.columns) && spec.columns.length
    ? spec.columns.map(String)
    : rows[0] && typeof rows[0] === "object" && !Array.isArray(rows[0])
      ? Object.keys(rows[0] as Record<string, unknown>)
      : (rows[0] as unknown[]).map((_, index) => "列" + (index + 1));
  const normalized: Table["rows"] = [];
  for (const row of rows) {
    if (Array.isArray(row)) {
      if (row.length !== columns.length) throw Error("文档表格行列数与列名不一致");
      normalized.push(Object.fromEntries(columns.map((column, index) => [column, row[index] as string | number])));
    } else if (row && typeof row === "object") {
      const source = row as Record<string, string | number>;
      normalized.push(Object.fromEntries(columns.map((column) => [column, source[column] ?? ""])));
    } else throw Error("文档表格数据格式无效");
  }
  return { table: { columns, rows: normalized } };
}

function markdownFromJson(raw: string, tables: Map<string, Table>) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const spec = parsed as Record<string, unknown>;
  if (!Array.isArray(spec.sections)) return undefined;
  const lines: string[] = [];
  const title = typeof spec.title === "string" ? spec.title.trim() : "";
  if (title) lines.push("# " + title);
  if (typeof spec.subtitle === "string" && spec.subtitle.trim()) lines.push(spec.subtitle.trim());
  let sectionCount = 0;
  const tableStats: DocumentStats["tables"] = [];
  for (const rawSection of spec.sections) {
    if (!rawSection || typeof rawSection !== "object" || Array.isArray(rawSection)) throw Error("文档章节格式无效");
    const section = rawSection as Record<string, unknown>;
    sectionCount++;
    if (typeof section.heading === "string" && section.heading.trim()) lines.push("## " + section.heading.trim());
    if (typeof section.title === "string" && section.title.trim()) lines.push("## " + section.title.trim());
    const paragraphs = Array.isArray(section.paragraphs) ? section.paragraphs : [];
    for (const paragraph of paragraphs) {
      if (typeof paragraph !== "string") throw Error("文档段落必须是文本");
      if (paragraph.trim()) lines.push(paragraph.trim());
    }
    const bullets = Array.isArray(section.bullets) ? section.bullets : [];
    for (const bullet of bullets) {
      if (typeof bullet !== "string") throw Error("文档列表项必须是文本");
      if (bullet.trim()) lines.push("- " + bullet.trim());
    }
    const tableValues = section.table !== undefined
      ? (Array.isArray(section.table) ? section.table : [section.table])
      : [];
    for (const item of tableValues) {
      const { table, source } = tableFromValue(item, tables);
      tableStats.push({ columns: table.columns.length, rows: table.rows.length, ...(source ? { source } : {}) });
      lines.push("", markdownTable(table), "");
    }
    lines.push("");
  }
  if (!sectionCount) throw Error("文档至少需要一个章节");
  return { markdown: lines.join("\n").trim(), stats: { sections: sectionCount, tables: tableStats, totalRows: tableStats.reduce((sum, item) => sum + item.rows, 0) } };
}

function countMarkdownTables(markdown: string) {
  let count = 0;
  let inCode = false;
  const lines = markdown.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    if (/^\s*(?:```|~~~)/.test(lines[index])) {
      inCode = !inCode;
      continue;
    }
    if (!inCode && /^\s*\|.*\|\s*$/.test(lines[index]) && index + 1 < lines.length &&
        /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[index + 1]) && lines[index + 1].includes("-")) {
      count++;
    }
  }
  return count;
}

function expandTableReferences(markdown: string, tables: Map<string, Table>, existing: DocumentStats["tables"]) {
  const tableStats = [...existing];
  const lines = markdown.split(/\r?\n/);
  const output: string[] = [];
  let inCode = false;
  const placeholder = /\{\{\s*table:([^}\s]+)\s*\}\}/gi;
  const expand = (text: string) => text.replace(placeholder, (_match, handle: string) => {
    if (!/^[0-9a-f-]+$/i.test(handle)) throw Error("表格处理结果已过期，请重新运行 transform_table");
    const table = tables.get(handle);
    if (!table) throw Error("表格处理结果已过期，请重新运行 transform_table");
    tableStats.push({ columns: table.columns.length, rows: table.rows.length, source: "table:" + handle });
    return "\n\n" + markdownTable(table) + "\n\n";
  });
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inCode = !inCode;
      output.push(line);
      continue;
    }
    if (inCode) {
      output.push(line);
      continue;
    }
    output.push(expand(line));
  }
  const expanded = output.join("\n").trim();
  let code = false;
  for (const line of expanded.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) { code = !code; continue; }
    if (!code && /\{\{\s*table:[^}]*\}\}/i.test(line))
      throw Error("文档正文仍有未解析的表格引用，请检查表格标识或重新运行 transform_table");
  }
  const tablesInMarkdown = countMarkdownTables(expanded);
  let sections = 0;
  code = false;
  for (const line of expanded.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) { code = !code; continue; }
    if (!code && /^#{1,6}\s+/.test(line)) sections++;
  }
  return {
    markdown: expanded,
    stats: {
      sections,
      tables: tableStats.length ? tableStats : Array.from({ length: tablesInMarkdown }, () => ({ columns: 0, rows: 0 })),
      totalRows: tableStats.reduce((sum, item) => sum + item.rows, 0),
    } satisfies DocumentStats,
  };
}

export interface ResolveDocumentOptions {
  title?: string;
  requireTitle?: boolean;
}

/** 把 Markdown 或结构化正文统一标准化、展开本轮表格引用并做完整性校验。 */
export function resolveDocumentContent(content: string, tables: Map<string, Table>, options: ResolveDocumentOptions = {}) {
  const trimmed = content.trim();
  if (!trimmed) throw Error("文档正文为空");
  const structured = trimmed.startsWith("{") ? markdownFromJson(trimmed, tables) : undefined;
  const titleHint = typeof options.title === "string" ? options.title.trim() : "";
  const base = structured?.markdown ?? trimmed;
  const expanded = expandTableReferences(base, tables, structured?.stats.tables ?? []);
  let markdown = expanded.markdown.trim();
  if (!markdown) throw Error("文档正文为空");
  if (titleHint && !/^\s*#\s+/m.test(markdown)) markdown = `# ${titleHint}\n\n${markdown}`;
  if (options.requireTitle && !/^\s*#\s+\S/m.test(markdown))
    throw Error("请提供能说明主题的文档标题，填写 title 或在正文开头写 # 标题");
  const checks = {
    title: /^\s*#\s+\S/m.test(markdown),
    nonEmpty: markdown.length > 0,
    sections: expanded.stats.sections,
    tables: expanded.stats.tables,
    totalRows: expanded.stats.totalRows,
    completeTables: true,
  };
  return { markdown, stats: expanded.stats, checks };
}

export function containsUnresolvedTableReference(markdown: string) {
  let inCode = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) { inCode = !inCode; continue; }
    if (!inCode && /\{\{\s*table:[^}]*\}\}/i.test(line)) return true;
  }
  return false;
}
