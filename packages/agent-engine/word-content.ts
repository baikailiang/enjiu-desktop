import type { Table } from "./tables";
import { resolveDocumentContent, type DocumentStats } from "./document-content";

export type WordReportStats = DocumentStats;

/** 兼容旧调用：Word 与 Markdown 共用同一套正文标准化与表格引用处理。 */
export function resolveWordReport(content: string, tables: Map<string, Table>, title?: string) {
  return resolveDocumentContent(content, tables, title ? { title } : {});
}

export { markdownTable, resolveDocumentContent } from "./document-content";
