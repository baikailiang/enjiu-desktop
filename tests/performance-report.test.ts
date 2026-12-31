import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { TaskPerformance, formatTimingDetail, parseTimingDetail } from "../packages/agent-engine/performance";
import { TaskReadCache } from "../packages/agent-engine/task-cache";
import { resolveWordReport } from "../packages/agent-engine/word-content";
import { wordReport } from "../packages/agent-engine/office";

test("任务性能统计分离用户等待、排队与执行时间并记录调用次数", () => {
  const startedAt = Date.now() - 5000;
  const tracker = new TaskPerformance("req-perf", startedAt);
  tracker.setMode("reuse", false);
  tracker.add("intent_classification", 600, undefined, { parallel: true });
  tracker.add("interaction_wait", 1200, { kind: "approval" });
  tracker.add("queue_wait", 300);
  tracker.noteModelRequest();
  tracker.noteModelRequest();
  tracker.noteTool(250, false);
  tracker.noteTool(100, true);
  tracker.noteUsage({ inputTokens: 120, outputTokens: 30, totalTokens: 150 });
  tracker.add("task_total", 5000, { status: "completed" });
  const summary = tracker.summary("completed", startedAt + 5000);
  assert.equal(summary.mode, "reuse");
  assert.equal(summary.taskTotalMs, 5000);
  assert.equal(summary.userWaitMs, 1200);
  assert.equal(summary.queueWaitMs, 300);
  assert.equal(summary.executionMs, 3500);
  assert.equal(summary.modelRequests, 2);
  assert.equal(summary.toolCalls, 2);
  assert.equal(summary.failures, 1);
  assert.deepEqual(summary.tokenUsage, { input: 120, output: 30, total: 150 });
  const records = tracker.takeUnemitted();
  assert.ok(records.some((item) => item.stage === "interaction_wait" && !item.parallel));
  assert.equal(records.find((item) => item.stage === "intent_classification")?.parallel, true);
  const detail = formatTimingDetail(records[0], "req-perf", "reuse");
  const parsed = parseTimingDetail(detail, records[0].stage);
  assert.equal(parsed.requestId, "req-perf");
  assert.equal(parsed.mode, "reuse");
  assert.equal(parsed.durationMs, records[0].durationMs);
});

test("Word 结构化正文与 table 引用完整展开并生成真实 Word 表格", async () => {
  const table = {
    columns: ["供应商", "金额"],
    rows: Array.from({ length: 35 }, (_, index) => ({ 供应商: "供应商" + (index + 1), 金额: index + 1 })),
  };
  const tables = new Map([["abc-123", table]]);
  const structured = resolveWordReport(JSON.stringify({
    title: "报价汇总",
    sections: [
      { heading: "说明", paragraphs: ["以下为完整明细。"] },
      { heading: "明细", table: { source: "table:abc-123" } },
    ],
  }), tables);
  assert.equal(structured.checks.tables.length, 1);
  assert.equal(structured.checks.totalRows, 35);
  assert.match(structured.markdown, /\| 供应商 \| 金额 \|/);
  assert.match(structured.markdown, /\| 供应商35 \| 35 \|/);

  const referenced = resolveWordReport("# 报告\n\n{{table:abc-123}}", tables);
  assert.equal(referenced.stats.tables.length, 1);
  assert.equal(referenced.checks.totalRows, 35);
  assert.throws(() => resolveWordReport("# 报告\n\n{{table:missing}}", tables), /表格处理结果已过期/);

  const zip = await JSZip.loadAsync(await wordReport(referenced.markdown));
  const xml = await zip.file("word/document.xml")!.async("string");
  assert.ok(xml.includes("<w:tbl>"));
  assert.ok(xml.includes("供应商35"));
});

test("任务内只读缓存有容量上限并可整体释放", () => {
  const cache = new TaskReadCache({ maxEntries: 2, maxBytes: 1024 });
  cache.set("a", { value: 1 }, 100);
  cache.set("b", { value: 2 }, 100);
  assert.deepEqual(cache.get("a"), { value: 1 });
  cache.set("c", { value: 3 }, 100);
  assert.equal(cache.get("b"), undefined);
  assert.deepEqual(cache.get("a"), { value: 1 });
  cache.set("too-large", "x", 2048);
  assert.equal(cache.get("too-large"), undefined);
  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.bytes, 0);
});
