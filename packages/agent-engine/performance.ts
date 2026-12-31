import { AsyncLocalStorage } from "node:async_hooks";

export const PERFORMANCE_STAGES = [
  "intent_classification",
  "task_submission",
  "queue_wait",
  "capability_check",
  "material_prepare",
  "memory_recall",
  "runtime_spawn",
  "runtime_initialize",
  "session_resume",
  "model_first_token",
  "model_request",
  "tool_execution",
  "interaction_wait",
  "runtime_cleanup",
  "task_total",
] as const;

export type PerformanceStage = (typeof PERFORMANCE_STAGES)[number];

export type RuntimeStartMode = "cold" | "warm" | "reuse";

export interface PerformanceTimingRecord {
  stage: PerformanceStage;
  durationMs: number;
  startedOffsetMs: number;
  endedOffsetMs: number;
  parallel: boolean;
  meta?: Record<string, string | number | boolean>;
}

export interface PerformanceSummary {
  requestId: string;
  mode: RuntimeStartMode;
  resumed: boolean;
  status: string;
  clickedAt: number;
  startedAt: number;
  finishedAt: number;
  taskTotalMs: number;
  userWaitMs: number;
  queueWaitMs: number;
  executionMs: number;
  firstVisibleMs: number;
  firstToolMs: number;
  modelRequests: number;
  toolCalls: number;
  failures: number;
  tokenUsage: { input: number; output: number; total: number };
  stages: PerformanceTimingRecord[];
}

type MetaValue = string | number | boolean;
const META_DENYLIST = /prompt|message|content|text|arg|result|path|key|token|secret|credential/i;

function round(value: number) {
  return Math.max(0, Math.round(value));
}

function cleanMeta(meta?: Record<string, unknown>): Record<string, MetaValue> | undefined {
  if (!meta) return undefined;
  const clean: Record<string, MetaValue> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(key) || META_DENYLIST.test(key)) continue;
    if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
      clean[key] = value;
    } else if (typeof value === "string") {
      clean[key] = value.slice(0, 80);
    }
  }
  return Object.keys(clean).length ? clean : undefined;
}

function numeric(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function usageTotals(usage: any) {
  const input = numeric(usage?.inputTokens ?? usage?.input ?? usage?.prompt_tokens);
  const output = numeric(usage?.outputTokens ?? usage?.output ?? usage?.completion_tokens);
  const total = numeric(usage?.totalTokens ?? usage?.total) || input + output;
  return { input, output, total };
}

export class TaskPerformance {
  readonly requestId: string;
  readonly clickedAt: number;
  startedAt = 0;
  finishedAt = 0;
  mode: RuntimeStartMode = "cold";
  resumed = false;
  private records: PerformanceTimingRecord[] = [];
  private emitted = 0;
  private userWaitMs = 0;
  private queueWaitMs = 0;
  private firstVisibleAt = 0;
  private firstToolAt = 0;
  private modelRequests = 0;
  private toolCalls = 0;
  private failures = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private totalTokens = 0;

  constructor(requestId: string, clickedAt?: number) {
    this.requestId = requestId;
    const now = Date.now();
    this.clickedAt = typeof clickedAt === "number" && Number.isFinite(clickedAt) && clickedAt > 0 && clickedAt <= now + 5000
      ? clickedAt : now;
  }

  setMode(mode: RuntimeStartMode, resumed = false) {
    this.mode = mode;
    this.resumed = resumed;
  }

  markRunStart(at = Date.now()) {
    if (!this.startedAt) this.startedAt = at;
  }

  add(
    stage: PerformanceStage,
    durationMs: number,
    meta?: Record<string, unknown>,
    options: { parallel?: boolean; startedAt?: number; endedAt?: number } = {},
  ) {
    const endedAt = options.endedAt ?? Date.now();
    const duration = round(durationMs);
    const startedAt = options.startedAt ?? endedAt - duration;
    const record: PerformanceTimingRecord = {
      stage,
      durationMs: duration,
      startedOffsetMs: round(startedAt - this.clickedAt),
      endedOffsetMs: round(endedAt - this.clickedAt),
      parallel: Boolean(options.parallel),
      ...(cleanMeta(meta) ? { meta: cleanMeta(meta) } : {}),
    };
    this.records.push(record);
    if (stage === "interaction_wait") {
      this.userWaitMs += duration;
    } else if (stage === "queue_wait") {
      this.queueWaitMs += duration;
    }
  }

  /** Record the interval from a captured wall-clock start until now. */
  recordSince(
    stage: PerformanceStage,
    startedAt: number,
    meta?: Record<string, unknown>,
    options: { parallel?: boolean } = {},
  ) {
    const endedAt = Date.now();
    const duration = Math.max(0, endedAt - startedAt);
    this.add(stage, duration, meta, { ...options, startedAt, endedAt });
  }

  get waitedMs() {
    return this.userWaitMs;
  }

  noteModelRequest() {
    this.modelRequests++;
  }

  noteTool(durationMs: number, failed: boolean) {
    this.toolCalls++;
    if (failed) this.failures++;
    if (!this.firstToolAt) this.firstToolAt = Date.now();
    this.add("tool_execution", durationMs, { outcome: failed ? "failed" : "completed" });
  }

  noteFailure() {
    this.failures++;
  }

  noteUsage(usage: unknown) {
    const totals = usageTotals(usage);
    this.inputTokens += totals.input;
    this.outputTokens += totals.output;
    this.totalTokens += totals.total || totals.input + totals.output;
  }

  noteFirstVisible() {
    if (!this.firstVisibleAt) this.firstVisibleAt = Date.now();
  }

  noteFirstTool() {
    if (!this.firstToolAt) this.firstToolAt = Date.now();
  }

  firstVisibleLatency() {
    return this.firstVisibleAt ? round(this.firstVisibleAt - this.clickedAt) : 0;
  }

  firstToolLatency() {
    return this.firstToolAt ? round(this.firstToolAt - this.clickedAt) : 0;
  }

  takeUnemitted(): PerformanceTimingRecord[] {
    if (this.emitted >= this.records.length) return [];
    const next = this.records.slice(this.emitted);
    this.emitted = this.records.length;
    return next;
  }

  summary(status: string, finishedAt = Date.now()): PerformanceSummary {
    this.finishedAt = finishedAt;
    const taskTotalMs = round(finishedAt - this.clickedAt);
    const executionMs = Math.max(0, taskTotalMs - this.userWaitMs - this.queueWaitMs);
    return {
      requestId: this.requestId,
      mode: this.mode,
      resumed: this.resumed,
      status,
      clickedAt: this.clickedAt,
      startedAt: this.startedAt || this.clickedAt,
      finishedAt,
      taskTotalMs,
      userWaitMs: this.userWaitMs,
      queueWaitMs: this.queueWaitMs,
      executionMs,
      firstVisibleMs: this.firstVisibleAt ? round(this.firstVisibleAt - this.clickedAt) : 0,
      firstToolMs: this.firstToolAt ? round(this.firstToolAt - this.clickedAt) : 0,
      modelRequests: this.modelRequests,
      toolCalls: this.toolCalls,
      failures: this.failures,
      tokenUsage: { input: this.inputTokens, output: this.outputTokens, total: this.totalTokens },
      stages: this.records,
    };
  }
}

const activeByRequest = new Map<string, TaskPerformance>();
const performanceContext = new AsyncLocalStorage<TaskPerformance>();

export function beginTaskPerformance(requestId: string, clickedAt?: number): TaskPerformance {
  const existing = activeByRequest.get(requestId);
  if (existing) return existing;
  const tracker = new TaskPerformance(requestId, clickedAt);
  activeByRequest.set(requestId, tracker);
  return tracker;
}

export function getTaskPerformance(requestId: string | undefined): TaskPerformance | undefined {
  return requestId ? activeByRequest.get(requestId) : performanceContext.getStore();
}

export function finishTaskPerformance(requestId: string): TaskPerformance | undefined {
  const tracker = activeByRequest.get(requestId);
  if (tracker) activeByRequest.delete(requestId);
  return tracker;
}

export function currentTaskPerformance(): TaskPerformance | undefined {
  return performanceContext.getStore();
}

export function runWithTaskPerformance<T>(tracker: TaskPerformance, fn: () => T): T {
  return performanceContext.run(tracker, fn);
}

export function formatTimingDetail(record: PerformanceTimingRecord, requestId: string, mode?: RuntimeStartMode) {
  return JSON.stringify({
    requestId,
    ...(mode ? { mode } : {}),
    durationMs: record.durationMs,
    startedOffsetMs: record.startedOffsetMs,
    endedOffsetMs: record.endedOffsetMs,
    parallel: record.parallel,
    ...(record.meta ? { meta: record.meta } : {}),
  });
}

export function parseTimingDetail(raw: string, stage: string, at?: number) {
  let value: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) value = parsed as Record<string, unknown>;
  } catch {
    const duration = Number(raw);
    if (Number.isFinite(duration)) value = { durationMs: duration };
  }
  const durationMs = Number(value.durationMs);
  return {
    stage,
    requestId: typeof value.requestId === "string" ? value.requestId : "",
    mode: typeof value.mode === "string" ? value.mode : "",
    durationMs: Number.isFinite(durationMs) ? durationMs : 0,
    startedOffsetMs: Number(value.startedOffsetMs) || 0,
    endedOffsetMs: Number(value.endedOffsetMs) || 0,
    parallel: value.parallel === true,
    meta: value.meta && typeof value.meta === "object" && !Array.isArray(value.meta)
      ? value.meta as Record<string, unknown> : {},
    at: Number(at) || 0,
  };
}
