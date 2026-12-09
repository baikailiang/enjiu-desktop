import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright";
import JSZip from "jszip";
import { tsImport } from "tsx/esm/api";

const { Store } = await tsImport("../packages/agent-engine/store.ts", import.meta.url);
const { createExpertService } = await tsImport("../packages/custom-experts/index.ts", import.meta.url);
const profile = await mkdtemp(join(tmpdir(), "steplume-timeline-"));
const materials = join(profile, "materials"), ask = join(profile, "ask-space");
await mkdir(materials); await mkdir(ask);
for (const file of ["甲", "乙", "丙"]) await writeFile(join(materials, file + ".txt"), file + "的报价记录");
const store = new Store(join(profile, "desktop.sqlite"));
const experts = createExpertService(join(profile, "experts"));
const draft = experts.createDraft();
const reportExpert = experts.createDraft({
  patch: {
    name: "时间线专家",
    description: "时间线冒烟测试",
    instructions: "读取本轮材料并回答。",
    tools: ["list_materials", "read_text"],
  },
  resources: [],
});
experts.enableDraft(reportExpert.id, reportExpert.revision);
function seed(title, agentId, root, kind, builderDraftId) {
  const workspace = store.workspace(root, kind);
  const first = store.begin({ workspace, agentId, prompt: title, requestId: randomUUID(), builderDraftId,
    bases: [], mode: "ask" });
  store.finish(first.id, "completed", "准备就绪");
  return { workspace, session: first.session };
}
const builder = seed("创建流程验证", "expert-builder", ask, "ask", draft.id);
experts.bindSession(draft.id, builder.session);
const report = seed("报价核对验证", reportExpert.id, materials, "files");
store.db.close();

const scope = [{ requirement: "核对交期", status: "supported", tools: ["read_text"], detail: "读取材料核对" },
  { requirement: "提交审批", status: "unsupported", tools: [], detail: "当前缺少提交接口" }];
const actions = [
  ["expert_draft_question", { question: "遇到缺失交期时怎么处理？", options: JSON.stringify(["标为待补", "单独分组"]) }],
  ["expert_draft_patch", { baseRevision: String(draft.revision), assessment: JSON.stringify(scope),
    patch: JSON.stringify({ name: "交期专家", instructions: "核对交期", description: "按材料核对交期", tools: ["read_text"] }) }],
  "已按确认范围记录。",
  ...["甲","乙","甲","丙"].map((file, index) => ["read_text", { path: file + ".txt" },
    index === 0 ? "我会逐份核对报价里的交期，先找有没有缺失或不一致的记录。" : undefined]),
  ["create_word_report", { content: "# 供应商交期核对\n三份报价的核对结果。" },
    "三份报价的交期已核对。我会把结果整理成 Word 报告供你确认。"],
  "三份报价已核对。",
  ["create_word_report", { content: "# 第二份报告\n待批准。" }], "本次没有生成报告。",
];
let index = 0;
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const part of req) raw += part;
  const { model } = JSON.parse(raw), action = actions[index++];
  const tool = Array.isArray(action), type = tool ? "tool_use" : "text";
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const emit = (type, data) => res.write("event: " + type + "\ndata: " + JSON.stringify({type, ...data}) + "\n\n");
  emit("message_start", {message:{id:"m-" + index, type:"message", role:"assistant", model, content:[],
    stop_reason:null, usage:{input_tokens:10,output_tokens:0}}});
  const progress = tool ? action[2] : undefined;
  function block(blockIndex, content, delta) {
    emit("content_block_start", {index:blockIndex,content_block:content});
    emit("content_block_delta", {index:blockIndex,delta});
    emit("content_block_stop", {index:blockIndex});
  }
  if (progress) block(0, {type:"text",text:""}, {type:"text_delta",text:progress});
  block(progress ? 1 : 0, tool ? {type,id:"c-" + index,name:action[0],input:{}} : {type,text:""},
    tool ? {type:"input_json_delta",partial_json:JSON.stringify(action[1])} : {type:"text_delta",text:action || "结束"});
  emit("message_delta", {delta:{stop_reason:tool ? "tool_use" : "end_turn"},usage:{output_tokens:10}});
  emit("message_stop", {}); res.end();
});
await new Promise(done => server.listen(0,"127.0.0.1",done));
const launch = () => _electron.launch({args:[resolve("."),"--user-data-dir=" + profile], timeout:30000});
let app;
try {
  for (const ctx of [builder, report]) {
    const dir = join(profile,"dsh",ctx.workspace,ctx.session,"profiles","sdk-minimal");
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,"cordis.patch.yml"),JSON.stringify([{id:"llm-deepseek",name:"@deepseek-ai/dsh-llm-deepseek-api-key",
      config:{baseURL:"http://127.0.0.1:" + server.address().port}}]));
  }
  app = await launch();
  let page = await app.firstWindow();
  const recent = name => page.locator(".recent-list button").filter({hasText:name}).click();
  const button = name => page.getByRole("button",{name,exact:true});
  const card = () => page.locator('.task-card[data-awaiting=true]');
  async function follow(text) {
    const input = page.getByRole("textbox",{name:"继续任务"});
    await input.fill(text); await input.press("Control+Enter");
  }
  await page.evaluate(async (expertId) => {
    await window.desk.configure({provider:"deepseek-official",model:"deepseek-v4-flash",apiKey:"fixture",enterprise:"",token:""});
    await window.desk.setExpertHired(expertId, true);
  }, reportExpert.id);
  await recent("创建流程验证"); await follow("创建交期专家");
  await card().waitFor();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride",{width:760,height:800,deviceScaleFactor:1,mobile:false});
  const bounds = await card().boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 761,"窄窗口内的问题卡应完整可见");
  const radio = await card().getByRole("radio").first().boundingBox();
  assert.ok(radio && radio.width <= 20, "选项控件不能占用文字空间");
  await card().screenshot({path:join(profile,"question.png")});
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await card().getByRole("radio",{name:"单独分组"}).check();
  await card().getByRole("textbox").fill("缺失数据单列");
  await recent("报价核对验证"); await recent("创建流程验证");
  await card().getByRole("textbox").waitFor();
  assert.equal(await card().getByRole("textbox").inputValue(),"缺失数据单列");
  await button("提交回答").click();
  await button("按可行范围继续").focus();
  assert.ok(await button("按可行范围继续").evaluate(el => document.activeElement === el));
  await button("按可行范围继续").press("Enter");
  await page.locator(".turn-result").getByText("已按确认范围记录。",{exact:true}).waitFor();
  const answered = page.locator('.task-card[aria-label="补充信息"]').filter({hasText:"已回答"});
  assert.equal(await answered.getByText("已回答").count(),1);
  await answered.getByRole("button",{name:"查看详情",exact:true}).click();
  await answered.getByText("缺失数据单列").waitFor();
  await recent("报价核对验证"); await follow("核对报价并导出 Word");
  const currentTurn = card().locator("xpath=ancestor::*[@data-run-id][1]");
  await card().getByText("预览报告内容").click();
  await card().getByText("三份报价的核对结果。",{exact:true}).waitFor();
  const displayed = await currentTurn.locator(".task-progress, [data-awaiting=true]").allTextContents();
  assert.equal(displayed.length,3);
  assert.match(displayed[0],/我会逐份核对/);
  assert.match(displayed[1],/三份报价的交期已核对/);
  assert.match(displayed[2],/生成「供应商交期核对」/);
  assert.doesNotMatch(await currentTurn.innerText(),/过程说明|生成\s*Word\s*成果|编辑了文件|运行了命令/);
  if (process.env.STEPLUME_TIMELINE_SCREENSHOT)
    await currentTurn.screenshot({path:process.env.STEPLUME_TIMELINE_SCREENSHOT});
  await card().screenshot({path:join(profile,"approval.png")});
  await button("允许本次生成").click();
  const finishedTurn = page.locator(".turn[data-run-id]").filter({hasText:"核对报价并导出 Word"});
  await finishedTurn.locator(".turn-result").getByText("三份报价已核对。",{exact:true}).waitFor();
  assert.equal(await finishedTurn.locator(".task-progress").count(),2);
  assert.equal(await finishedTurn.getByText("三份报价已核对。",{exact:true}).count(),1);
  assert.equal(await finishedTurn.locator(".turn-result").innerText(),"三份报价已核对。");
  assert.doesNotMatch(await finishedTurn.innerText(),/过程说明|生成\s*Word\s*成果|已完成/);
  const runId = await finishedTurn.getAttribute("data-run-id");
  const events = await page.evaluate(async id => (await window.desk.state()).events.filter(event => event.run === id),runId);
  assert.equal(events.filter(event=>event.type === "message.progress").length,2);
  assert.equal(events.filter(event=>event.type === "tool.finished").length,5);
  const target=join(profile,"交期核对.docx");
  await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},target);
  await finishedTurn.getByRole("button",{name:"更多操作"}).click();
  await page.getByRole("menuitem",{name:"另存为",exact:true}).click();
  let zip;
  for (let attempt=0; attempt<50 && !zip; attempt++) {
    try { zip=await JSZip.loadAsync(await readFile(target)); }
    catch { await new Promise(done=>setTimeout(done,100)); }
  }
  assert.ok(zip, "另存为应生成可读取的 Word 文件");
  assert.match(await zip.file("word/document.xml").async("string"),/三份报价/);
  await follow("再生成一份"); await button("拒绝").click();
  await page.locator(".turn-result").getByText("本次没有生成报告。",{exact:true}).waitFor();
  assert.equal(await page.locator(".task-output").count(),1);
  await app.close(); app=await launch(); page=await app.firstWindow(); await recent("报价核对验证");
  await page.locator(".turn-result").getByText("三份报价已核对。",{exact:true}).waitFor();
  assert.equal(await page.locator(".task-card[data-awaiting=true]").count(),0);
  assert.equal(await page.locator(".task-output").count(),1);
  assert.deepEqual(await page.locator(".task-progress").allTextContents(),displayed.slice(0,2));
  const rejected = page.locator('.task-card[aria-label="操作审批"]').filter({hasText:"已拒绝"});
  assert.equal(await rejected.getByText("已拒绝").count(),1);
  await rejected.getByRole("button",{name:"预览报告内容"}).click();
  await rejected.getByText("待批准。",{exact:true}).waitFor();
  assert.equal(index,actions.length);
  console.log("阶段正文顺序、审批、Word 导出、拒绝后的结果和重启回放通过");
} finally {
  if(app) await app.close().catch(()=>{});
  server.closeAllConnections(); server.close();
}
