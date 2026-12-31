#!/usr/bin/env node
/**
 * 开发环境任务性能报告：读取 desktop.sqlite 中的 runtime.timing / runtime.metrics 事件，
 * 按阶段统计 P50、P95、最大耗时，并输出任务级耗时、模型/工具调用次数与 Token。
 *
 * 用法：
 *   node scripts/performance-report.mjs
 *   node scripts/performance-report.mjs --db=D:/path/desktop.sqlite
 *   node scripts/performance-report.mjs --json
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseTimingDetail } from "../packages/agent-engine/performance.ts";

const args = process.argv.slice(2);
const options = Object.fromEntries(args.filter((arg) => arg.startsWith("--")).map((arg) => {
  const eq = arg.indexOf("=");
  return eq < 0 ? [arg.slice(2), true] : [arg.slice(2, eq), arg.slice(eq + 1)];
}));

function defaultDbPath() {
  if (process.platform === "win32") return join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "Steplume", "desktop.sqlite");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "Steplume", "desktop.sqlite");
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "Steplume", "desktop.sqlite");
}

const dbPath = String(options.db || defaultDbPath());
if (!existsSync(dbPath)) {
  console.error("找不到数据库：" + dbPath + "\n请通过 --db=<path> 指定 desktop.sqlite。");
  process.exit(1);
}

const db = new DatabaseSync(dbPath, { readOnly: true });
const rows = db.prepare(
  "SELECT seq, run, type, text, ref, at, detail FROM events WHERE type IN ('runtime.timing', 'runtime.metrics') ORDER BY seq",
).all();

const metricsByRequest = new Map();
const timingRows = [];
for (const row of rows) {
  if (row.type === "runtime.metrics") {
    try {
      const value = JSON.parse(String(row.detail || "{}"));
      if (value && typeof value.requestId === "string") metricsByRequest.set(value.requestId, { ...value, run: row.run });
    } catch {}
  } else if (row.type === "runtime.timing") {
    const parsed = parseTimingDetail(String(row.detail || ""), String(row.text || ""), row.at);
    timingRows.push({ ...parsed, run: row.run });
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index];
}

const grouped = new Map();
for (const row of timingRows) {
  const mode = metricsByRequest.get(row.requestId)?.mode || row.mode || "unknown";
  const key = row.stage + "|" + mode;
  if (!grouped.has(key)) grouped.set(key, { stage: row.stage, mode, values: [] });
  grouped.get(key).values.push(row.durationMs);
}
const stageReport = [...grouped.values()].map(({ stage, mode, values }) => {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    stage,
    mode,
    count: sorted.length,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    max: sorted.at(-1) || 0,
  };
}).sort((a, b) => a.stage.localeCompare(b.stage) || a.mode.localeCompare(b.mode));

const taskReport = [...metricsByRequest.values()].map((item) => ({
  requestId: item.requestId,
  mode: item.mode,
  status: item.status,
  taskTotalMs: item.taskTotalMs,
  executionMs: item.executionMs,
  userWaitMs: item.userWaitMs,
  queueWaitMs: item.queueWaitMs,
  firstVisibleMs: item.firstVisibleMs,
  firstToolMs: item.firstToolMs,
  modelRequests: item.modelRequests,
  toolCalls: item.toolCalls,
  failures: item.failures,
  inputTokens: item.tokenUsage?.input || 0,
  outputTokens: item.tokenUsage?.output || 0,
  totalTokens: item.tokenUsage?.total || 0,
})).sort((a, b) => (b.taskTotalMs || 0) - (a.taskTotalMs || 0));

if (options.json) {
  console.log(JSON.stringify({ db: dbPath, stages: stageReport, tasks: taskReport }, null, 2));
} else {
  console.log("任务性能报告 · " + dbPath);
  console.log("任务数：" + taskReport.length + "，计时记录：" + timingRows.length + "\n");
  console.log("阶段耗时（毫秒）");
  const header = ["阶段", "启动方式", "次数", "P50", "P95", "最大"];
  const table = [header, ...stageReport.map((item) => [item.stage, item.mode, item.count, item.p50, item.p95, item.max])];
  const widths = header.map((_, index) => Math.max(...table.map((row) => String(row[index]).length)));
  for (const row of table) console.log(row.map((cell, index) => String(cell).padEnd(widths[index])).join("  "));
  if (taskReport.length) {
    console.log("\n最近任务");
    for (const task of taskReport.slice(0, 30)) {
      console.log(
        `${task.requestId.slice(0, 12)}  ${task.mode}/${task.status}  总 ${task.taskTotalMs}ms  执行 ${task.executionMs}ms  等待 ${task.userWaitMs}ms  排队 ${task.queueWaitMs}ms  ` +
        `首字 ${task.firstVisibleMs}ms  首工具 ${task.firstToolMs}ms  模型 ${task.modelRequests}  工具 ${task.toolCalls}  失败 ${task.failures}  Token ${task.inputTokens}/${task.outputTokens}/${task.totalTokens}`,
      );
    }
  }
}
db.close();
