import test from "node:test";
import assert from "node:assert/strict";
import type { Entry, Run, TaskLiveTextUpdate } from "../packages/contracts";
import {
  applyHandoffToRun,
  applyLiveTextUpdate,
  emptyStreamHandoffState,
  handoffEventKey,
  mergePendingEvents,
  reconcileStreamHandoff,
} from "../apps/desktop/stream-handoff";

const run: Run = { id: "r", session: "s", mode: "do", prompt: "你好", status: "running", result: "" };
const committed = (seq: number, text: string): Entry & { type: "message.delta" } => ({
  seq, run: "r", type: "message.delta", text, ref: "",
});

test("已提交正文接管流式内容，重复通知不会重复加入", () => {
  let state = applyLiveTextUpdate(emptyStreamHandoffState, { session: "s", runId: "r", text: "你好", turn: 1, step: 1 });
  assert.equal(state.live.r.text, "你好");
  state = applyLiveTextUpdate(state, { session: "s", runId: "r", text: "", turn: 1, step: 1, committed: committed(12, "你好！很高兴见到你。") });
  assert.equal(state.live.r.text, "");
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0].entry.seq, 12);
  const duplicate = applyLiveTextUpdate(state, { session: "s", runId: "r", text: "", turn: 1, step: 1, committed: committed(12, "你好！很高兴见到你。") });
  assert.deepEqual(duplicate, state);
  const fromText = { session: "s", runId: "r", text: "", turn: 1, step: 1, committed: committed(12, "你好！很高兴见到你。") } as TaskLiveTextUpdate;
  assert.deepEqual(applyLiveTextUpdate(state, fromText, new Set([handoffEventKey("r", 12)])), state);
});

test("旧步骤的迟到文字和清理不会覆盖新步骤", () => {
  let state = applyLiveTextUpdate(emptyStreamHandoffState, { session: "s", runId: "r", text: "旧步骤", turn: 1, step: 2 });
  state = applyLiveTextUpdate(state, { session: "s", runId: "r", text: "新步骤", turn: 2, step: 1 });
  assert.equal(state.live.r.text, "新步骤");
  state = applyLiveTextUpdate(state, { session: "s", runId: "r", text: "", turn: 1, step: 2 });
  assert.equal(state.live.r.text, "新步骤");
  state = applyLiveTextUpdate(state, { session: "s", runId: "r", text: "旧步骤迟到", turn: 1, step: 2 });
  assert.equal(state.live.r.text, "新步骤");
  state = applyLiveTextUpdate(state, { session: "s", runId: "r", text: "", turn: 1, step: 2, committed: committed(5, "旧步骤终稿") });
  assert.equal(state.live.r.text, "新步骤");
  assert.equal(state.pending.length, 1);
});

test("快照确认、终态和并发会话隔离清理", () => {
  let state = applyLiveTextUpdate(emptyStreamHandoffState, { session: "s", runId: "r", text: "你好", turn: 1, step: 1 });
  state = applyLiveTextUpdate(state, { session: "s", runId: "r", text: "", turn: 1, step: 1, committed: committed(7, "你好！") });
  state = applyLiveTextUpdate(state, { session: "other", runId: "other-run", text: "另一会话", turn: 1, step: 1 });
  const running: Run[] = [{ ...run }, { ...run, id: "other-run", session: "other" }];
  const confirmed = reconcileStreamHandoff(state, [committed(7, "你好！")], running);
  assert.equal(confirmed.pending.length, 0);
  assert.equal(confirmed.live["other-run"].text, "另一会话");
  assert.equal(confirmed.live.r.text, "", "终态清理前已清空的流式步次仍保留步次信息");
  const terminal = reconcileStreamHandoff(state, [], [{ ...run, status: "completed", result: "你好！" }, running[1]]);
  assert.equal(terminal.live.r, undefined);
  assert.equal(terminal.pending.some((item) => item.runId === "r"), false);
  assert.equal(terminal.live["other-run"].text, "另一会话");
});

test("传入 TaskTurn 前按 seq 合并正式事件与临时正文，快照优先且会清除旧 liveText", () => {
  let state = applyLiveTextUpdate(emptyStreamHandoffState, { session: "s", runId: "r", text: "半句", turn: 1, step: 1 });
  state = applyLiveTextUpdate(state, { session: "s", runId: "r", text: "", turn: 1, step: 1, committed: committed(7, "完整正文") });
  const applied = applyHandoffToRun({ ...run, liveText: "旧快照" }, state);
  assert.equal(applied.liveText, undefined);
  const merged = mergePendingEvents([committed(3, "进度")], state.pending, "r", "s");
  assert.deepEqual(merged.map((item) => item.seq), [3, 7]);
  const deduped = mergePendingEvents([committed(3, "进度"), committed(7, "完整正文")], state.pending, "r", "s");
  assert.deepEqual(deduped.map((item) => item.seq), [3, 7]);
  assert.equal(applyHandoffToRun({ ...run, status: "completed", result: "完整正文", liveText: "旧快照" }, state).liveText, undefined);
});
