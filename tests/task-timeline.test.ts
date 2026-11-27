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
test("交错的同名调用按 ID 归并，文件按路径去重，终稿和产物各保留一份", () => {
  const turn = projectTurn(run,[
    entry(1,"run.started","",{at:1000}),
    entry(2,"tool.started","read_excel",{callId:"a",detail:"甲.xlsx"}),
    entry(3,"tool.started","read_excel",{callId:"b",detail:"甲.xlsx"}),
    entry(4,"tool.started","read_excel",{callId:"c",detail:"乙.xlsx"}),
    ...["b","c","a"].map((callId,i)=>entry(5+i,"tool.finished","read_excel",{callId})),
    entry(8,"message.delta","正在核对"),entry(9,"message.delta",run.result),
    entry(10,"artifact.created","Word 报告",{ref:"file"}),entry(11,"run.completed",run.result,{at:3500}),
  ]);
  assert.equal(turn.summary,"已完成 · 读取 2 份材料，生成 1 份报告");
  assert.equal(turn.duration,2500);
  assert.deepEqual(turn.steps.map(s=>s.detail),["甲.xlsx","甲.xlsx","乙.xlsx","正在核对"]);
  assert.equal(turn.final,run.result); assert.equal(turn.artifacts.length,1);
});
test("审批超时、中断和失败可回放；旧工具记录缺少关联和时间时保持原序", () => {
  const events=[entry(1,"tool.started","read_excel"),entry(4,"tool.finished","read_excel"),
    entry(6,"interaction.approval","保存报告？",{ref:"q"})];
  const waiting={...run,status:"waiting",result:""};
  assert.equal(projectTurn(waiting,events).pending.length,1);
  const closed=projectTurn(waiting,[...events,entry(9,"interaction.closed","等待超时",{ref:"q"})]);
  assert.equal(closed.pending.length,0); assert.equal(closed.closed.get("q")?.text,"等待超时");
  const interrupted=projectTurn({...waiting,status:"interrupted"},events);
  assert.equal(interrupted.duration,undefined); assert.equal(interrupted.pending.length,0);
  assert.deepEqual(interrupted.steps.map(s=>s.seq),[1,4]);
  const failed=projectTurn(run,[entry(1,"tool.started","read_text",{callId:"a"}),
    entry(2,"tool.failed","read_text · 材料缺失",{callId:"a"})]);
  assert.match(failed.summary,/1 个步骤失败/);assert.equal(failed.steps[0].error,"材料缺失");
  assert.equal(projectTurn(run,[entry(1,"message.delta",run.result)]).steps.length,0);
});
test("旧事件表升级后读取旧行；按轮次和游标增量查询容许全局序号跳号", () => {
  const file=join(mkdtempSync(join(tmpdir(),"enjiu-events-")),"desktop.sqlite");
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
