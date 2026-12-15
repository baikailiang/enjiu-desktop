import { extname } from "node:path";
import type { MaterialGrant } from "../contracts";
import type { ScheduleDraft, ScheduleRecognition } from "../contracts/schedule";
import { nextScheduleAt, scheduleFrequency } from "./schedule-time";
import { objectValue } from "./file-conversion";

export type WorkSource = "materials" | "library" | "history" | "team";
export type WorkQuery = { query: string; sources: WorkSource[]; extensions: string[]; after?: number; before?: number; page: number };
export type WorkHit = { source: WorkSource; ref: string; name: string; context?: string; at?: number; snippet?: string; format?: string };
export type WorkSearchPurpose = "requested" | "supporting";
export type WorkSearchPresentation = {
  purpose?: WorkSearchPurpose;
  criteria?: Pick<WorkQuery, "query" | "sources" | "extensions"> & { after?: string; before?: string; unavailableSources?: WorkSource[] };
};
export type WorkSearchEvent = WorkSearchPresentation & { hits?: WorkHit[]; page?: number; total?: number; error?: string };
export type WorkContext = { run: string; session: string; owner: string; projectId?: string; workspace?: string };
export type WorkToolServices = {
  owner: () => string;
  artifact: (context: WorkContext, id: string, beforeRead: (path: string) => Promise<void>) =>
    Promise<{ name: string; format: string; bytes: Buffer; location: string }>;
  search: (context: WorkContext, query: WorkQuery, visible: (path: string) => boolean) => Promise<WorkHit[]>;
  reference: (context: WorkContext, ref: string, authorize: (target: string, host?: string) => Promise<void>) =>
    Promise<{ grant?: MaterialGrant; text?: string; title: string }>;
  draftSchedule: (context: WorkContext, description: string) => Promise<ScheduleRecognition>;
  networkHost: () => string | undefined;
};

export function scheduleConversationSummary(draft: ScheduleDraft, notes: string[], project?: string, folder?: string) {
  return { name: draft.name, prompt: draft.prompt, frequency: scheduleFrequency(draft), clock: draft.clock,
    nextAt: nextScheduleAt(draft, Date.now()), files: draft.files?.map(file => file.name), project, folder,
    confirmOutput: draft.options?.confirm, notes };
}

const sources = new Set(["materials", "library", "history", "team"]);
function dateLimit(value: unknown, end: boolean) {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value + "T00:00:00Z")) ||
      new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value)
    throw Error("日期请使用有效的 YYYY-MM-DD");
  return Date.parse(value + (end ? "T23:59:59.999" : "T00:00:00"));
}

export function workQuery(value: unknown): WorkQuery {
  const raw = objectValue(value, "查找条件");
  const query = typeof raw.query === "string" ? raw.query.trim().slice(0, 160) : "";
  const selected = raw.sources ?? ["materials", "library", "history"];
  const extensions = raw.extensions ?? [];
  if (!Array.isArray(selected) || !selected.length || selected.some(item => !sources.has(item)))
    throw Error("查找来源须为 materials、library、history 或 team");
  if (!Array.isArray(extensions) || extensions.length > 12 ||
      extensions.some(item => typeof item !== "string" || !/^\.?[a-z0-9]{1,10}$/i.test(item)))
    throw Error("文件类型请使用扩展名数组");
  const after = dateLimit(raw.after, false), before = dateLimit(raw.before, true);
  if (after !== undefined && before !== undefined && after > before) throw Error("起始日期不能晚于结束日期");
  const page = raw.page ?? 1;
  if (typeof page !== "number" || !Number.isInteger(page) || page < 1 || page > 50) throw Error("结果页码须为 1 至 50 的整数");
  return {
    query, sources: [...new Set(selected)], extensions: [...new Set(extensions.map(item => item.toLowerCase().replace(/^\./, "")))],
    after, before, page,
  };
}

export function workSearchCriteria(filter: WorkQuery, unavailableSources: WorkSource[] = []): NonNullable<WorkSearchPresentation["criteria"]> {
  function localDay(timestamp: number | undefined) {
    if (timestamp === undefined) return undefined;
    const date = new Date(timestamp);
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, "0")).join("-");
  }
  return { query: filter.query, sources: filter.sources.filter(source => !unavailableSources.includes(source)),
    extensions: filter.extensions, after: localDay(filter.after), before: localDay(filter.before),
    ...(unavailableSources.length ? { unavailableSources } : {}) };
}

export function workMatch(hit: Pick<WorkHit, "name" | "at" | "format">, filter: WorkQuery) {
  const format = hit.format ?? extname(hit.name).slice(1).toLowerCase();
  return (!filter.extensions.length || filter.extensions.includes(format)) &&
    (filter.after === undefined || hit.at !== undefined && hit.at >= filter.after) &&
    (filter.before === undefined || hit.at !== undefined && hit.at <= filter.before);
}
