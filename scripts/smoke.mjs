import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import { tsImport } from "tsx/esm/api";
const require = createRequire(import.meta.url);
const profile = await mkdtemp(join(tmpdir(), "enjiu-ui-"));
const { createExpertService } = await tsImport("../packages/custom-experts/index.ts", import.meta.url);
const { Store } = await tsImport("../packages/agent-engine/store.ts", import.meta.url);
const experts = createExpertService(join(profile, "experts"));
const store = new Store(join(profile, "desktop.sqlite"));
const workspace = store.workspace(join(profile, "ask-space"), "ask");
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
const child = spawn(
  packaged ? resolve(packaged) : require("electron"),
  [
    ...(packaged ? [] : ["."]),
    "--user-data-dir=" + profile,
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
  ],
  { stdio: "ignore", windowsHide: true },
);
const exited = once(child, "exit");
let socket;
try {
  let target;
  for (let n = 0; n < 300 && !target; n++) {
    if (child.exitCode !== null) throw Error("桌面进程提前退出");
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
  assert.ok(target, "未找到工作台窗口");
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
const routeOk=await element(()=>document.querySelector('.entry-error')?.textContent.includes('设置'),'创建失败未保留输入并提示设置');
const recent=(title)=>[...document.querySelectorAll('.recent-list button')].find(x=>x.textContent.includes(title));
recent('待放弃采购专家').click();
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
(await element(()=>button('确认启用'),'缺少启用按钮')).click();
const stayed=await element(()=>document.querySelector('.history')?.textContent.includes('已启用专家'),'缺少启用回执');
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
const skillPrefill=skillInput.textContent.includes('帮我创建一个新的技能')&&(await window.desk.capabilities()).skillDrafts.length===0;
skillInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
await element(()=>document.querySelector('.session textarea[aria-label="继续任务"]')?.placeholder.includes('安装')&&document.querySelector('.session textarea'),'缺少普通技能会话');
const [skillDraft]=(await window.desk.capabilities()).skillDrafts;
await window.desk.saveExpertDraft({id:skillDraft.id,revision:skillDraft.revision,patch:{
  name:'测试技能',description:'复核交期',instructions:'超过 30 天标记为超期。'
}});
dir.click();
(await element(()=>[...document.querySelectorAll('.scope-buttons button')].find(x=>x.textContent.includes('我的技能')),'缺少我的技能')).click();
(await element(()=>document.querySelector('.draft-list .cap-open'),'缺少技能草稿')).click();
const skillConfirmation=await element(()=>document.querySelector('.session textarea[aria-label="继续任务"]'),'缺少确认安装输入框');
Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(skillConfirmation,'确认安装');
skillConfirmation.dispatchEvent(new InputEvent('input',{bubbles:true}));
await new Promise(r=>setTimeout(r,100));
skillConfirmation.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
await element(()=>document.querySelector('.session .history')?.textContent.includes('已安装技能'),'缺少会话安装回执');
const skillInstalled=(await window.desk.capabilities()).skills.some(x=>x.packageId===skillDraft.id&&x.installed&&x.version==='1');
(await element(()=>document.querySelector('[data-label="定时工作"]'),'缺少定时工作入口')).click();
(await element(()=>document.querySelector('.schedule-head .schedule-primary:not([disabled])'),'缺少新建定时工作')).click();
(await element(()=>[...document.querySelectorAll('.schedule-create-choices button')].find(x=>x.textContent.includes('用一句话创建')),'缺少描述创建')).click();
const description=await element(()=>document.querySelector('.schedule-dialog textarea'),'缺少描述定时工作输入框');
Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(description,'每周一 08:30 汇总教研动态');
description.dispatchEvent(new InputEvent('input',{bubbles:true}));
(await element(()=>[...document.querySelectorAll('.schedule-dialog button')].find(x=>x.textContent.trim()==='识别计划'&&!x.disabled),'识别按钮无法点击')).click();
await element(()=>document.querySelector('.schedule-dialog input[type=time]')?.value==='08:30','未识别执行时间');
(await element(()=>[...document.querySelectorAll('.schedule-dialog button')].find(x=>x.textContent.trim()==='创建并启用'&&!x.disabled),'无法保存定时计划')).click();
const schedulePlan=await element(()=>[...document.querySelectorAll('.schedule-card')].find(x=>x.textContent.includes('汇总教研动态')),'计划卡未出现');
const scheduledPlan=(await window.desk.schedules()).plans.find(x=>x.draft.name.includes('汇总教研动态'));
schedulePlan.querySelector('summary').click();
(await element(()=>[...document.querySelectorAll('.schedule-more button')].find(x=>x.textContent.trim()==='立即执行一次'),'缺少执行入口')).click();
await element(()=>document.querySelector('.schedule-table tr:nth-child(1) td')&&document.querySelector('.schedule-table').textContent.includes('失败'),'执行失败记录未展示');
const scheduleOk=(await window.desk.schedules()).runs.some(x=>x.planId===scheduledPlan.id&&x.trigger==='manual'&&x.status==='failed');
await window.desk.removeSchedule(scheduledPlan.id,false);

dir.click();
(await element(()=>[...document.querySelectorAll('.dir-tabs button')].find(x=>x.textContent.trim()==='连接器'),'缺少连接器市场入口')).click();
const connectorMarket=await element(()=>[...document.querySelectorAll('.scope-buttons button')].find(x=>x.textContent.includes('连接器市场')),'缺少连接器市场');
(await element(()=>button('恩久账号'),'缺少 OAuth 登录入口')).click();
await element(()=>document.querySelector('input[autocomplete=current-password]'),'缺少恩久账号登录表单');
const accountForm=!!document.querySelector('input[autocomplete=username]')&&!document.body.innerText.includes('企业用户 Bearer 令牌');
await element(()=>document.querySelector('input[type=password]'),'缺少连接设置密码输入框');
return [s.workspaces.filter(w=>w.kind!=='ask').length,c.experts.length,c.experts.every(e=>e.hired)&&c.experts.some(e=>e.id==='quote-review'),detail.includes('用这个专家开工'),!document.querySelector('.cap-drawer'),!!document.querySelector('input[type=password]'),prefilled,routeOk,enabled,stayed,skillPrefill,skillInstalled,!!connectorMarket,accountForm,scheduleOk,mineHidesDrafts,expertDetail]
})()`,
        awaitPromise: true,
        returnByValue: true,
      },
    }),
  );
  const payload = await response;
  assert.deepEqual(
    payload.result?.result?.value,
    [0, 3, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true],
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

