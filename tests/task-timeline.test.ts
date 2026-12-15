import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectTurn } from "../apps/desktop/task-timeline";
import { Store } from "../packages/agent-engine/store";
import type { Entry, Run } from "../packages/contracts";

const run: Run = {id:"r",session:"s",mode:"do",prompt:"核对交期",status:"completed",result:"已完成核对"};
const entry = (seq: number,type:string,text:string,meta:Partial<Entry> = {}): Entry =>
  ({seq,run:run.id,type,text,ref:"",...meta});
test("进度正文与审批按发生顺序回放，工具事件不显示，终稿和产物各保留一份", () => {
  const turn = projectTurn(run,[
    entry(1,"run.started","",{at:1000}),
    entry(2,"message.progress","我会先核对交期。"),
    entry(3,"tool.started","read_excel",{callId:"a",detail:"甲.xlsx"}),
    entry(4,"tool.failed","read_excel · 材料缺失",{callId:"a"}),
    entry(5,"message.delta","发现甲缺少交期，先标记为待补。"),
    entry(6,"message.delta","发现甲缺少交期，先标记为待补。"),
    entry(7,"interaction.approval","保存报告？",{ref:"q"}),
    entry(8,"interaction.closed","已批准",{ref:"q"}),
    entry(9,"tool.finished","create_word_report",{callId:"b"}),
    entry(10,"artifact.created","Word 报告",{ref:"file"}),
    entry(11,"message.delta",run.result),entry(12,"message.delta",run.result + "\n"),
    entry(13,"run.completed",run.result,{at:3500}),
  ]);
  assert.deepEqual(turn.timeline.map(({ kind, event }) => [kind, event.seq]), [["progress",2],["progress",5],["card",7]]);
  assert.equal(turn.final,run.result);
  assert.equal(turn.liveStatus, "");
  assert.equal(turn.artifacts.length,1);
  assert.equal(turn.closed.get("q")?.text,"已批准");
});
test("任务中断仍可显示已核实的 Word 模板与文件状态", () => {
  const summary = "本次任务中未找到可用的「验收报告模板.docx」。\n\n本轮未生成 Word 报告。";
  const turn = projectTurn({ ...run, status: "failed", result: "任务未完成" }, [
    entry(1, "word.template-outcome", summary),
    entry(2, "run.failed", "任务未完成"),
  ]);
  assert.equal(turn.final, summary);
  assert.deepEqual(turn.timeline, []);
});
test("仅隐藏支撑任务的零命中查找，保留明确查找、已命中、失败和旧记录", () => {
  const supportingEmpty = entry(1, "work.search", JSON.stringify({ purpose: "supporting", total: 0, hits: [] }));
  const requestedEmpty = entry(2, "work.search", JSON.stringify({ purpose: "requested", total: 0, hits: [] }));
  const supportingHit = entry(3, "work.search", JSON.stringify({ purpose: "supporting", total: 1, hits: [{ ref: "file:a" }] }));
  const requestedFailure = entry(4, "work.search", JSON.stringify({ purpose: "requested", error: "资料库暂时不可用" }));
  const legacy = entry(5, "work.search", JSON.stringify({ total: 0, hits: [] }));
  const events = [supportingEmpty, requestedEmpty, supportingHit, requestedFailure, legacy];
  const turn = projectTurn(run, events);
  assert.deepEqual(turn.timeline.map(item => item.event), [requestedEmpty, supportingHit, requestedFailure, legacy]);
  assert.equal(events[0], supportingEmpty);
});
test("运行时保留每段正文，等待人工审批时只显示对应的卡片", () => {
  const first = entry(1,"message.progress","正在核对");
  const second = entry(4,"message.progress","发现一条缺失记录");
  const approval = entry(6,"interaction.approval","保存报告？",{ref:"q"});
  const events = [first, second, approval];
  const waiting={...run,status:"waiting",result:""};
  const active = projectTurn(waiting,events);
  assert.equal(active.liveStatus, "");
  assert.deepEqual(active.timeline.map(item => item.event), events);
  const closed=projectTurn(waiting,[...events,entry(9,"interaction.closed","等待超时",{ref:"q"})]);
  assert.equal(closed.liveStatus,"等待你的操作…");
  assert.equal(closed.closed.get("q")?.text,"等待超时");
  const failed=projectTurn({...waiting,status:"failed",result:"材料缺失"},events);
  assert.equal(failed.final, "");
  assert.equal(failed.liveStatus, "");
  assert.deepEqual(failed.timeline.map(item => item.event), events);
  assert.equal(projectTurn({...waiting,status:"running"},[first]).liveStatus,"任务正在执行…");
});
test("普通回复只展示终稿，旧记录可回退到最后一条答复，内部汇总不进入正文", () => {
  const answer = entry(1,"message.delta",run.result);
  const summary = entry(2,"task.summary","已读资料：材料.txt；生成文件：无；未完成：无");
  assert.deepEqual(projectTurn(run,[answer, summary]).timeline, []);
  assert.equal(projectTurn({...run,result:""},[answer, summary]).final,run.result);
  const progress = entry(1,"message.progress","接下来核对交期。");
  const withoutAnswer = projectTurn({...run,result:progress.text},[progress]);
  assert.equal(withoutAnswer.final, "");
  assert.deepEqual(withoutAnswer.timeline.map(item => item.event),[progress]);
  const legacyProgress = entry(1,"message.delta","接下来核对交期。");
  const legacy = projectTurn({...run,result:""},[legacyProgress,entry(2,"tool.started","read_excel")]);
  assert.equal(legacy.final, "");
  assert.deepEqual(legacy.timeline.map(item => item.event),[legacyProgress]);
});
test("创建回复隐藏旧确认指引，保留草稿内容和实际确认结果", () => {
  const oldInstall = "如果这个配置没问题，请在输入框输入“确认安装”，我来完成注册。";
  const oldEnable = "**确认无误后，请点击「确认启用」完成注册——注册前专家还未真正生效。**";
  const summary = "本技能会把决定和待办分开。";
  const example = "```text\n请在输入框输入「确认安装」。\n```";
  const result = summary + oldInstall + "\n\n" + example + "\n\n" + oldEnable;
  const builder = { ...run, draftId: "skill-01234567", result };
  const confirmation = entry(3, "expert.enabled", "已安装技能「纪要整理」 · v1");
  const turn = projectTurn(builder, [
    entry(1, "message.progress", "请在输入框中输入「确认安装」。"),
    entry(2, "message.delta", result),
    confirmation,
  ]);
  assert.equal(turn.final, summary + "\n\n" + example);
  assert.deepEqual(turn.timeline, []);
  assert.equal(turn.confirmation, confirmation);
  assert.equal(projectTurn(builder, []).confirmation, undefined);
  assert.equal(projectTurn({ ...run, result }, []).final, result);
  assert.equal(projectTurn({ ...builder, trial: true }, []).final, result);
});

test("旧回合将多次草稿核对合并，最终卡片使用成功保存的评估和样例结果", () => {
  const events = [
    entry(1, "tool.started", "expert_draft_patch", { callId: "a" }),
    entry(2, "expert.scope", "初次评估"),
    entry(3, "tool.finished", "expert_draft_patch", { callId: "a", detail: "2" }),
    entry(4, "tool.started", "expert_draft_patch", { callId: "b" }),
    entry(5, "expert.scope", "试算评估"),
    entry(6, "tool.failed", "expert_draft_patch · 样例未通过", { callId: "b" }),
    entry(7, "tool.started", "expert_draft_patch", { callId: "c" }),
    entry(8, "expert.scope", "最终评估"),
    entry(9, "expert.actions-tested", "脚本动作样例已通过 · 3 项"),
    entry(10, "tool.finished", "expert_draft_patch", { callId: "c", detail: "3" }),
  ];
  const turn = projectTurn(run, events);
  assert.deepEqual(turn.timeline.map(item => item.kind), ["draft-check"]);
  assert.equal(turn.draftChecks.length, 3);
  assert.equal(turn.draftChecks[1].outcome, events[5]);
  assert.equal(turn.lastSavedDraftCheck?.scope, events[7]);
  assert.equal(turn.lastSavedDraftCheck?.tested, events[8]);
});
test("新版草稿确认保持独立，最后一次失败时仍关联此前真实保存的版本", () => {
  const start = entry(1, "tool.started", "expert_draft_patch", { callId: "a" });
  const confirmation = entry(2, "interaction.expert-scope", "部分可行", { callId: "a", ref: "ask" });
  const waiting = projectTurn({ ...run, status: "waiting" }, [start, confirmation]);
  assert.equal(waiting.awaitingInput, true);
  assert.ok(waiting.timeline.some(item => item.kind === "card" && item.event === confirmation));

  const closed = entry(3, "interaction.closed", "已确认可行范围", { callId: "a", ref: "ask" });
  const testing = entry(4, "expert.actions-testing", "正在验证脚本样例", { callId: "a" });
  const active = projectTurn({ ...run, status: "running" }, [start, confirmation, closed, testing]);
  assert.equal(active.liveStatus, "");
  assert.equal(active.awaitingInput, false);
  assert.equal(active.draftChecks[0].testing, testing);

  const saved = entry(5, "expert.draft-saved", "草稿已保存", { callId: "a", detail: "7" });
  const retry = entry(6, "tool.started", "expert_draft_patch", { callId: "b" });
  const failed = entry(7, "tool.failed", "expert_draft_patch · 草稿已修改", { callId: "b" });
  const finished = projectTurn(run, [start, confirmation, closed, testing, saved, retry, failed]);
  assert.equal(finished.lastSavedDraftCheck?.saved, saved);
  assert.equal(finished.draftChecks.at(-1)?.outcome, failed);
  assert.deepEqual(finished.timeline.map(item => item.kind), ["card", "draft-check"]);
  assert.equal(projectTurn(run, [retry, failed]).lastSavedDraftCheck, undefined);
});

test("连续失败时不把未保存的评估当成保存结果，只保留一条合并卡", () => {
  const first = entry(1, "tool.started", "expert_draft_patch", { callId: "a" });
  const firstScope = entry(2, "expert.scope", "初次评估", { callId: "a" });
  const firstFailure = entry(3, "tool.failed",
    "expert_draft_patch · 脚本动作 quote-check 的样例 1 未通过，实际结果：{}", { callId: "a" });
  const retry = entry(4, "tool.started", "expert_draft_patch", { callId: "b" });
  const retryScope = entry(5, "expert.scope", "重试评估", { callId: "b" });
  const secondFailure = entry(6, "tool.failed",
    "expert_draft_patch · 脚本动作 quote-check 的样例 1 未通过，实际结果：{}", { callId: "b" });
  const events = [first, firstScope, firstFailure, retry, retryScope, secondFailure];
  const failed = projectTurn({ ...run, status: "failed", result: "" }, events);
  assert.equal(failed.lastSavedDraftCheck, undefined);
  assert.equal(failed.draftChecks.length, 2);
  assert.equal(failed.draftChecks.at(-1)?.outcome, secondFailure);
  assert.equal(failed.draftChecks.at(-1)?.scope, retryScope);
  assert.deepEqual(failed.timeline.map(item => item.kind), ["draft-check"]);
  const live = projectTurn({ ...run, status: "running", result: "" }, [first, firstScope, firstFailure, retry, retryScope]);
  assert.equal(live.liveStatus, "");
  assert.equal(live.draftChecks.at(-1)?.scope, retryScope);
});

test("旧事件表升级后读取旧行；按轮次和游标增量查询容许全局序号跳号", () => {
  const file=join(mkdtempSync(join(tmpdir(),"steplume-events-")),"desktop.sqlite");
  const old=new DatabaseSync(file);
  old.exec("CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT,run TEXT,type TEXT,text TEXT,ref TEXT)");
  old.prepare("INSERT INTO events(run,type,text,ref) VALUES(?,?,?,?)").run("old","message.delta","历史正文","");
  old.close();
  const store=new Store(file);
  try {
    store.log("other","message.delta","其他会话");
    store.log("old","tool.started","read_excel","","id","报价.xlsx");
    const history=store.eventsSince(["old"],0);
    assert.equal(history[0].at,null);
    const batch=store.eventsSince(["old"],history[0].seq);
    assert.deepEqual(batch.map(e=>e.seq),[3]); assert.equal(batch[0].callId,"id");
    assert.ok(batch[0].at); assert.deepEqual(store.eventsSince(["old"],3),[]);
    const workspace = store.workspace(tmpdir(), "ask");
    const draftRun = store.begin({ workspace, mode: "ask", requestId: "patch-example", prompt: "创建专家", bases: [] });
    store.db.prepare("INSERT INTO calls VALUES (?,?,?,?)").run(draftRun.id, "patch", "signature", '{"revision":3}');
    store.log(draftRun.id, "tool.finished", "expert_draft_patch", "", "patch");
    assert.equal(store.eventsSince([draftRun.id], 0).at(-1)?.detail, "3");
  } finally { store.db.close(); }
});
