import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import { tsImport } from "tsx/esm/api";
const require = createRequire(import.meta.url);
const profile = await mkdtemp(join(tmpdir(), "steplume-ui-"));
const { createExpertService } = await tsImport("../packages/custom-experts/index.ts", import.meta.url);
const { createLocalSkills } = await tsImport("../packages/local-skills/index.ts", import.meta.url);
const { Store } = await tsImport("../packages/agent-engine/store.ts", import.meta.url);
const experts = createExpertService(join(profile, "experts"));
const skills = createLocalSkills(join(profile, "skills"));
const skillFixture = skills.createDraft();
skills.saveDraft(skillFixture.id, skillFixture.revision, {
  name: "测试技能", description: "复核交期", instructions: "超过 30 天标记为超期。",
});
const store = new Store(join(profile, "desktop.sqlite"));
const workspace = store.workspace(join(profile, "ask-space"), "ask");
const boundSkill = skills.createDraft();
const boundDraft = skills.saveDraft(boundSkill.id, boundSkill.revision, {
  name: "进行中的交期技能", description: "复核交期", instructions: "超过 30 天标记为超期。",
});
const skillRun = store.begin({
  requestId: boundDraft.id, workspace, prompt: "继续交期技能草稿", bases: [], mode: "ask",
  agentId: "expert-builder", builderDraftId: boundDraft.id, draftRevision: boundDraft.revision,
});
skills.bindSession(boundDraft.id, skillRun.session);
store.finish(skillRun.id, "completed", "已保存技能配置。");
const seeded = experts.createDraft({
  patch: {
    name: "冒烟测试专家",
    description: "冒烟测试使用",
    instructions: "读取本轮资料并回答。",
    tools: ["read_text"],
  },
  resources: [],
});
experts.enableDraft(seeded.id, seeded.revision);
await writeFile(join(profile, "capabilities.json"), JSON.stringify({ hired: [seeded.id] }));
for (const prompt of ["待启用采购专家", "待放弃采购专家"]) {
  const draft = experts.createDraft();
  const saved = experts.saveDraft(draft.id, draft.revision, {
    name: "测试采购专家", description: "检查材料", instructions: "读取资料并列出要点。", tools: ["read_text"],
  });
  const run = store.begin({ requestId: draft.id, workspace, prompt, bases: [], mode: "ask",
    agentId: "expert-builder", builderDraftId: draft.id, draftRevision: saved.revision });
  experts.bindSession(draft.id, run.session);
  store.finish(run.id, "completed", "已保存配置。");
}
store.db.close();
const packaged = process.argv[2];
const env = { ...process.env };
if (env.ELECTRON_RUN_AS_NODE)
  console.warn("已清除 ELECTRON_RUN_AS_NODE：冒烟测试必须用 Electron 主进程启动。");
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
const child = spawn(
  packaged ? resolve(packaged) : require("electron"),
  [
    ...(packaged ? [] : ["."]),
    "--user-data-dir=" + profile,
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--enable-logging=stderr",
  ],
  { stdio: ["ignore", "pipe", "pipe"], env, windowsHide: true },
);
let childLog = "";
const collect = (chunk) => {
  childLog = (childLog + chunk.toString())
    .split(/\r?\n/)
    .slice(-120)
    .join("\n");
};
child.stdout.on("data", collect);
child.stderr.on("data", collect);
const childDetail = () =>
  childLog.trim() ? "\n----- 子进程日志 -----\n" + childLog.trim() : "";
const exited = once(child, "exit");
let socket;
try {
  let target;
  for (let n = 0; n < 300 && !target; n++) {
    if (child.exitCode !== null)
      throw Error(
        "桌面进程提前退出（code " +
          child.exitCode +
          "）" +
          childDetail(),
      );
    try {
      const port = (
        await readFile(join(profile, "DevToolsActivePort"), "utf8")
      ).split(/\r?\n/)[0];
      const pages = await (
        await fetch("http://127.0.0.1:" + port + "/json/list")
      ).json();
      target = pages.find(
        (p) => p.type === "page" && p.url.endsWith("/build/index.html"),
      );
    } catch {}
    if (!target) await delay(200);
  }
  assert.ok(target, "未找到工作台窗口" + childDetail());
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open");
  const response = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("等待桌面冒烟结果超时")), 60000);
    socket.addEventListener("message", function receive(event) {
      const payload = JSON.parse(event.data);
      if (payload.id !== 1) return;
      clearTimeout(timer);
      socket.removeEventListener("message", receive);
      resolve(payload);
    });
  });
  socket.send(
    JSON.stringify({
      id: 1,
      method: "Runtime.evaluate",
      params: {
        expression: `(async()=>{
for(let i=0;i<80&&!window.desk;i++)await new Promise(r=>setTimeout(r,50));
const s=await window.desk.state();const c=await window.desk.capabilities();
if(c.connectors.length!==0||c.experts.some(x=>x.id==='web'))throw Error('旧连接器仍出现在能力目录');
if(await window.desk.connectorAccount())throw Error('临时测试配置不应已登录');
let dir;for(let i=0;i<70&&!dir;i++){dir=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('能力扩展'));if(!dir)await new Promise(r=>setTimeout(r,100))}
if(!dir)throw Error('能力扩展入口缺失');dir.click();
let card;for(let i=0;i<70&&!card;i++){card=document.querySelector('.cap-card .cap-open');if(!card)await new Promise(r=>setTimeout(r,100))}
if(!card)throw Error('能力目录未加载');card.click();
let drawer;for(let i=0;i<70&&!drawer;i++){drawer=document.querySelector('.cap-drawer');if(!drawer)await new Promise(r=>setTimeout(r,100))}
if(!drawer)throw Error('详情抽屉未打开');const detail=drawer.innerText;
window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));await new Promise(r=>setTimeout(r,150));
let mk;for(let i=0;i<70&&!mk;i++){mk=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('创建专家'));if(!mk)await new Promise(r=>setTimeout(r,100))}
if(!mk)throw Error('创建专家入口缺失');mk.click();
let input;for(let i=0;i<70&&!input;i++){input=document.querySelector('.entry [contenteditable="true"]');if(!input)await new Promise(r=>setTimeout(r,100))}
if(!input)throw Error('任务输入框缺失');
const prefilled=input.textContent.includes('帮我创建一个新的专家')&&!('drafts' in c);
input.textContent='帮我创建一个采购审核专家';
input.dispatchEvent(new InputEvent('input',{bubbles:true}));
await new Promise(r=>setTimeout(r,100));
input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
async function element(get, label) {
  for(let n=0;n<60;n++){const value=get();if(value)return value;await new Promise(r=>setTimeout(r,75))}
  throw Error(label);
}
const button=(text)=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===text);
async function confirmation(text) {
  const action=await element(()=>button(text),'缺少确认弹窗按钮：'+text);
  if(!action.closest('.task-confirmation[role="dialog"]') ||
    [...document.querySelectorAll('.composer-actions button')].some(item=>item.textContent.trim()===text))
    throw Error('确认按钮应只在任务弹窗中显示：'+text);
  return action;
}
const routeOk=await element(()=>document.querySelector('.entry-error')?.textContent.includes('设置'),'创建失败未保留输入并提示设置');
const recent=(title)=>[...document.querySelectorAll('.recent-list button')].find(x=>x.textContent.includes(title));
recent('待放弃采购专家').click();
await confirmation('确认启用');
button('继续修改').click();
await element(()=>!document.querySelector('.task-confirmation') && document.activeElement?.matches('.follow-composer textarea'),'继续修改应关闭弹窗并回到底部输入框');
(await element(()=>document.querySelector('.draft-tools summary'),'缺少创建任务的更多操作')).click();
const abandon=await element(()=>button('放弃本次创建'),'缺少放弃创建按钮');
const originalConfirm=window.confirm;
window.confirm=()=>false;
abandon.click();
if(!button('放弃本次创建'))throw Error('取消确认后未保留创建进度');
window.confirm=()=>true;
abandon.click();
await element(()=>document.querySelector('.entry'),'放弃后没有退出创建');
recent('待放弃采购专家').click();
await element(()=>document.querySelector('.history')?.textContent.includes('已放弃本次创建'),'历史会话缺少放弃回执');
if(button('确认启用'))throw Error('已放弃会话仍能启用');
recent('待启用采购专家').click();
await element(()=>document.querySelector('.session-bar b')?.textContent==='待启用采购专家','任务标题与最近列表不一致');
(await confirmation('确认启用')).click();
const stayed=await element(()=>document.querySelector('.history')?.textContent.includes('已启用专家'),'缺少启用回执');
if(document.querySelector('.task-confirmation'))throw Error('启用后仍显示确认弹窗');
const enabled=(await window.desk.capabilities()).experts.some(x=>x.name==='测试采购专家'&&x.hired);
dir.click();
(await element(()=>[...document.querySelectorAll('.scope-buttons button')].find(x=>x.textContent.includes('我的专家')),'缺少我的专家')).click();
const expertCard=await element(()=>[...document.querySelectorAll('.cap-open')].find(x=>x.textContent.includes('测试采购专家')),'已启用专家没有进入我的专家');
const mineHidesDrafts=!document.querySelector('.draft-list')&&!document.querySelector('.scope-buttons').textContent.includes('专家草稿');
expertCard.click();
const expertDetail=await element(()=>document.querySelector('.cap-drawer')?.textContent.includes('用这个专家开工'),'已启用专家没有正常详情');
if(button('编辑') || 'editExpertDraft' in window.desk)throw Error('已启用专家仍有编辑入口');
button('用这个专家开工').click();
await element(()=>document.querySelector('.entry'),'专家开工没有打开任务输入框');
if(document.querySelector('.session'))throw Error('专家开工错误进入创建助手');
window.confirm=originalConfirm;
dir.click();
(await element(()=>document.querySelector('.dir-tabs')&&button('技能'),'缺少技能页签')).click();
(await element(()=>[...document.querySelectorAll('.dir-head-actions button')].find(x=>x.textContent.includes('创建技能')),'缺少创建技能入口')).click();
const skillInput=await element(()=>document.querySelector('.entry [contenteditable="true"]'),'缺少技能预填输入框');
const skillPrefill=skillInput.textContent.includes('帮我创建一个新的技能')&&(await window.desk.capabilities()).skillDrafts.length===1;
skillInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
await element(()=>document.querySelector('.entry-error')?.textContent.includes('设置'),'技能启动失败应留在任务输入框');
const savedSkills=(await window.desk.capabilities()).skillDrafts;
if(!skillInput.textContent.includes('帮我创建一个新的技能') || savedSkills.length!==1 || savedSkills[0].name!=='测试技能')throw Error('技能启动失败应保留输入并清理未开始的草稿');
const [skillDraft]=savedSkills;
dir.click();
(await element(()=>[...document.querySelectorAll('.scope-buttons button')].find(x=>x.textContent.includes('我的技能')),'缺少我的技能')).click();
(await element(()=>document.querySelector('.draft-list .cap-open'),'缺少技能草稿')).click();
await confirmation('确认安装');
(await element(()=>document.querySelector('.draft-tools summary'),'缺少技能更多操作')).click();
await element(()=>document.querySelector('details[open] select[aria-label="试运行专家"]') && button('试运行')?.matches(':enabled'),'有已聘用专家时应可以试运行');
const skillConfirmation=await element(()=>document.querySelector('.session textarea[aria-label="继续任务"]'),'缺少确认安装输入框');
if(skillConfirmation.disabled)throw Error('确认弹窗打开时应能使用底部输入框');
Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(skillConfirmation,'确认安装');
skillConfirmation.dispatchEvent(new InputEvent('input',{bubbles:true}));
await new Promise(r=>setTimeout(r,100));
skillConfirmation.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
await element(()=>document.querySelector('.session .history')?.textContent.includes('已安装技能'),'缺少会话安装回执');
if(document.querySelector('.task-confirmation'))throw Error('安装后仍显示确认弹窗');
const installedCatalog=await window.desk.capabilities();
const skillInstalled=installedCatalog.skills.some(x=>x.packageId===skillDraft.id&&x.installed&&x.version==='1');
if(installedCatalog.skillDrafts.length)throw Error('已安装和已绑定会话的草稿不应进入我的技能草稿列表');
(await element(()=>document.querySelector('[data-label="定时工作"]'),'缺少定时工作入口')).click();
(await element(()=>document.querySelector('.schedule-head .schedule-primary:not([disabled])'),'缺少新建定时工作')).click();
(await element(()=>[...document.querySelectorAll('.schedule-create-choices button')].find(x=>x.textContent.includes('通过对话创建')),'缺少描述创建')).click();
const description=await element(()=>document.querySelector('.schedule-dialog textarea'),'缺少描述定时工作输入框');
Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(description,'每周一 08:30 汇总教研动态');
description.dispatchEvent(new InputEvent('input',{bubbles:true}));
(await element(()=>[...document.querySelectorAll('.schedule-dialog button')].find(x=>x.textContent.trim()==='识别计划'&&!x.disabled),'识别按钮无法点击')).click();
await element(()=>document.querySelector('.schedule-dialog input[type=time]')?.value==='08:30','未识别执行时间');
(await element(()=>[...document.querySelectorAll('.schedule-dialog button')].find(x=>x.textContent.trim()==='创建并启用'&&!x.disabled),'无法保存定时计划')).click();
const schedulePlan=await element(()=>[...document.querySelectorAll('.schedule-card')].find(x=>x.textContent.includes('汇总教研动态')),'计划卡未出现');
const scheduledPlan=(await window.desk.schedules()).plans.find(x=>x.draft.name.includes('汇总教研动态'));
schedulePlan.querySelector('.schedule-more-toggle').click();
(await element(()=>[...document.querySelectorAll('.schedule-more button')].find(x=>x.textContent.trim()==='立即执行一次'),'缺少执行入口')).click();
await element(()=>document.querySelector('.schedule-table tr:nth-child(1) td')&&document.querySelector('.schedule-table').textContent.includes('失败'),'执行失败记录未展示');
const scheduleOk=(await window.desk.schedules()).runs.some(x=>x.planId===scheduledPlan.id&&x.trigger==='manual'&&x.status==='failed');
await window.desk.removeSchedule(scheduledPlan.id,false);

dir.click();
(await element(()=>document.querySelector('.dir-tabs')&&button('专家'),'缺少专家页签')).click();
(await element(()=>[...document.querySelectorAll('.scope-buttons button')].find(x=>x.textContent.includes('我的专家')),'缺少我的专家')).click();
for(const name of ['测试采购专家','冒烟测试专家']){
  const dismiss=await element(()=>[...document.querySelectorAll('.cap-card')].find(x=>x.textContent.includes(name))
    ?.querySelector('button[aria-label="解聘"]:enabled'),'缺少解聘按钮');
  dismiss.click();
  await element(()=>!dismiss.isConnected || dismiss.getAttribute('aria-label')!=='解聘','专家未解聘');
}
(await element(()=>recent('继续交期技能草稿'),'已绑定的技能草稿应能从最近任务打开')).click();
await confirmation('确认安装');
(await element(()=>document.querySelector('.draft-tools summary'),'缺少技能更多操作')).click();
const trialHint=await element(()=>document.querySelector('.draft-tool-hint')?.textContent,'缺少聘用专家提示');
if(button('试运行') || document.querySelector('select[aria-label="试运行专家"]'))throw Error('没有已聘用专家时不应显示试运行入口');
const trialInput=document.querySelector('.follow-composer textarea');
Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(trialInput,'试运行');
trialInput.dispatchEvent(new InputEvent('input',{bubbles:true}));
await element(()=>button('继续发送 ↑')?.matches(':enabled'),'试运行文字指令无法发送');
trialInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
await element(()=>document.querySelector('.feedback-inline.error')?.textContent===trialHint,'试运行文字指令的提示应与更多操作一致');

dir.click();
(await element(()=>[...document.querySelectorAll('.dir-tabs button')].find(x=>x.textContent.trim()==='连接器'),'缺少连接器市场入口')).click();
const connectorMarket=await element(()=>[...document.querySelectorAll('.scope-buttons button')].find(x=>x.textContent.includes('连接器市场')),'缺少连接器市场');
if(document.querySelector('.directory .feedback-empty')?.textContent.includes('登录后可查看连接器市场'))throw Error('未登录连接器市场不应显示登录空态');
if(document.querySelector('.connector-market-view'))throw Error('未登录时不应渲染连接器市场内容');
if(document.querySelector('.directory [aria-label="排序"]') || button('全部') || document.querySelector('.directory').textContent.includes('没有找到匹配的能力'))throw Error('未登录连接器市场不应显示通用空态或筛选');
if(!document.querySelector('.account-card'))throw Error('缺少账号入口');
(await element(()=>document.querySelector('.account-card'),'缺少账号入口')).click();
(await element(()=>document.querySelector('.account-pop-item'),'缺少设置入口')).click();
(await element(()=>[...document.querySelectorAll('.settings-menu button')].find(x=>x.textContent.trim()==='连接'),'缺少连接设置入口')).click();
await element(()=>document.querySelector('input[autocomplete=current-password]'),'缺少 Steplume 账号登录表单');
const accountForm=!!document.querySelector('input[autocomplete=username]')&&!document.body.innerText.includes('企业用户 Bearer 令牌');
await element(()=>document.querySelector('input[type=password]'),'缺少连接设置密码输入框');
const settingsPasswordForm=!!document.querySelector('input[type=password]');
(await element(()=>button('资料库'),'缺少资料库入口')).click();
await element(()=>document.querySelector('.library-page'),'资料库页面未渲染');
await element(()=>document.querySelector('.lib-tree'),'缺少资料来源树');
await element(()=>[...document.querySelectorAll('.lib-tree button')].some(x=>x.textContent.includes('个人资料')),'缺少个人资料来源');
(await element(()=>[...document.querySelectorAll('.lib-tree button')].find(x=>x.textContent.includes('最近文件')),'缺少最近来源')).click();
await element(()=>document.querySelector('.library-page .lib-list'),'资料库列表未渲染');
const libraryList=await window.desk.library.list({source:'personal'});
if(!libraryList||!Array.isArray(libraryList.entries))throw Error('资料库 IPC 未就绪');
return [s.workspaces.filter(w=>w.kind!=='ask').length,c.experts.length,c.experts.every(e=>e.hired),detail.includes('用这个专家开工'),!document.querySelector('.cap-drawer'),settingsPasswordForm,prefilled,routeOk,enabled,stayed,skillPrefill,skillInstalled,!!connectorMarket,accountForm,scheduleOk,mineHidesDrafts,expertDetail]
})()`,
        awaitPromise: true,
        returnByValue: true,
      },
    }),
  );
  const payload = await response;
  assert.deepEqual(
    payload.result?.result?.value,
    [0, 1, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true],
    JSON.stringify(payload.result),
  );
  console.log("能力目录、技能安装、连接器入口与定时工作流程已通过");
  assert.equal(experts.listDrafts().length, 0, "启动失败或放弃后遗留创建记录");
  socket.send(JSON.stringify({ id: 2, method: "Page.close" }));
} finally {
  socket?.close();
  const timer = setTimeout(() => child.kill(), 4000);
  await exited;
  clearTimeout(timer);
}

