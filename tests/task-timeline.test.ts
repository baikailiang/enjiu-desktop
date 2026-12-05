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
  } finally { store.db.close(); }
});
