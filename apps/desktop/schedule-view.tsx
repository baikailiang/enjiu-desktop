import { useCallback, useEffect, useState } from "react";
import type { CapabilityCatalog, ConnectorInfo, Snapshot } from "../../packages/contracts";
import type { ScheduleDraft, ScheduleOptions, SchedulePlan, ScheduleRun, ScheduleSnapshot, ScheduleTemplate } from "../../packages/contracts/schedule";
import { scheduleFrequency } from "../../packages/agent-engine/schedule-time";
import { beijingTime, emptySchedule, fillSchedule, interpretSchedule, RunOptions, ScheduleDialog, ScheduleEditor, scheduleMessage } from "./schedule-editor";
import officialTemplates from "./schedule-templates.json";
import "./schedule.css";

const api = window.desk;
const templates = officialTemplates as ScheduleTemplate[];
const statuses: Record<ScheduleRun["status"], string> = {
  queued: "排队中", running: "执行中", completed: "成功", review: "待确认", discarded: "已放弃",
  failed: "失败", authorization: "授权待恢复", cancelled: "已停止",
};
const triggers: Record<ScheduleRun["trigger"], string> = {
  scheduled: "定时触发", catchup: "错过补跑", manual: "手动触发", retry: "重试",
};
const isPending = (row: ScheduleRun) => row.status === "queued" || row.status === "running";
const isFailed = (row: ScheduleRun) => row.status === "failed" || row.status === "authorization";
const mark = (name: string) => name.replace(/^每周|^本周|^每月/, "").slice(0, 1);
const clock = (at?: number) => at ? beijingTime.format(at) : "—";
function duration(row: ScheduleRun) {
  if (!row.startedAt || !row.finishedAt) return "—";
  const seconds = Math.max(0, Math.round((row.finishedAt - row.startedAt) / 1000));
  return seconds < 60 ? seconds + " 秒" : Math.floor(seconds / 60) + " 分 " + seconds % 60 + " 秒";
}

type Tab = "我的计划" | "执行记录" | "模板库";
type Editor = { draft: ScheduleDraft; title: string; target?: SchedulePlan; paused?: boolean };

export function SchedulePage(props: {
  projectId?: string; state: Snapshot; catalog?: CapabilityCatalog; connector?: ConnectorInfo; openSession: (session: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<ScheduleSnapshot>();
  const [tab, setTab] = useState<Tab>("我的计划");
  const [filter, setFilter] = useState("全部");
  const [range, setRange] = useState(30);
  const [templateQuery, setTemplateQuery] = useState("");
  const [category, setCategory] = useState("全部");
  const [endedOpen, setEndedOpen] = useState(false);
  const [choice, setChoice] = useState<"new" | "describe">();
  const [description, setDescription] = useState("");
  const [editor, setEditor] = useState<Editor>();
  const [detail, setDetail] = useState<{ kind: "plan" | "run"; id: string }>();
  const [deleting, setDeleting] = useState<SchedulePlan>();
  const [discard, setDiscard] = useState(false);
  const [settings, setSettings] = useState<ScheduleOptions>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [working, setWorking] = useState(false);
  const refresh = useCallback(async () => { setSnapshot(await api.schedules()); }, []);
  useEffect(() => {
    let timer: number | undefined;
    const onError = (cause: unknown) => setError(scheduleMessage(cause));
    void refresh().catch(onError);
    const unsub = api.subscribe(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void refresh().catch(onError), 140);
    });
    return () => { unsub(); window.clearTimeout(timer); };
  }, [refresh]);

  const allTemplates = [...templates, ...(snapshot?.templates ?? [])];
  const plans = (snapshot?.plans ?? []).filter(p=>!props.projectId || p.draft.projectId===props.projectId);
  const runs = (snapshot?.runs ?? []).filter(r=>!props.projectId || plans.some(p=>p.id===r.planId));
  const defaults = snapshot?.defaults;
  const expertName = (id: string) => props.catalog?.experts.find((item) => item.id === id)?.name ?? id;
  const base = () => ({...emptySchedule(props.catalog?.experts.find((item) => item.id === "general" && item.hired)?.id ??
    props.catalog?.experts.find((item) => item.hired)?.id ?? "general"),projectId:props.projectId || undefined});
  const switchTab = (item: Tab) => { setTab(item); setFilter("全部"); setDetail(undefined); setError(""); };
  const reportError = (cause: unknown) => setError(scheduleMessage(cause));
  async function act(action: () => Promise<unknown>, message?: string) {
    if (working) return;
    setWorking(true); setError(""); setNotice("");
    try { await action(); if (message) setNotice(message); await refresh(); }
    catch (cause) { reportError(cause); }
    finally { setWorking(false); }
  }
  function template(item: ScheduleTemplate) {
    setChoice(undefined);
    const draft = fillSchedule(item, base());
    if (!props.catalog?.experts.some((expert) => expert.id === draft.expertId && expert.hired))
      draft.expertId = base().expertId;
    setEditor({ draft, title: "新建定时工作" });
  }
  function clone(plan: SchedulePlan, paused: boolean) {
    setDetail(undefined);
    const startsOn = base().startsOn;
    const expired = Boolean(plan.draft.endsOn && plan.draft.endsOn < startsOn);
    setEditor({ draft: { ...plan.draft, name: plan.draft.name.slice(0, 54) + "（副本）",
      startsOn, validity: expired ? "long" : plan.draft.validity, endsOn: expired ? undefined : plan.draft.endsOn },
      title: paused ? "复制为新计划" : "另存为新计划", paused });
  }
  function openRun(row: ScheduleRun) {
    setDetail({ kind: "run", id: row.id });
    if (row.unread) void api.readScheduleRun(row.id).catch(reportError);
  }
  function last(plan: SchedulePlan) { return runs.find((item) => item.planId === plan.id); }
  function planStatus(plan: SchedulePlan) {
    const latest = last(plan);
    if (latest && isPending(latest)) return { kind: "running", label: "执行中" };
    if (plan.state === "paused") return { kind: "paused", label: "已暂停" };
    if (latest?.status === "review") return { kind: "review", label: "待确认" };
    if (latest && isFailed(latest) && plan.state !== "ended") return { kind: "failed", label: statuses[latest.status] };
    return plan.state === "ended" ? { kind: "ended", label: "已结束" } : { kind: "running", label: "运行中" };
  }
  const pause = (plan: SchedulePlan) => void act(() => api.pauseSchedule(plan.id, plan.state !== "paused"));
  const manual = (plan: SchedulePlan) => void act(async () => { await api.runSchedule(plan.id); switchTab("执行记录"); }, "执行已排队");
  const retry = (run: ScheduleRun) => void act(async () => { await api.retrySchedule(run.id); switchTab("执行记录"); }, "重试已排队，原记录已保留");
  const edit = (plan: SchedulePlan) => { setDetail(undefined); setEditor({ draft: plan.draft, title: "编辑定时工作", target: plan }); };
  function bindings(draft: ScheduleDraft) {
    return <div className="schedule-bindings">
      {draft.projectId && <span>工作区 · {props.state.projects?.find(p=>p.id===draft.projectId)?.name ?? "已移除"}</span>}
      <span>专家 · {expertName(draft.expertId)}</span>
      {draft.skills.length > 0 && <span>技能 · {draft.skills.length} 项</span>}
      {draft.workspace && <span>资料 · {props.state.workspaces.find((item) => item.id === draft.workspace)?.root.split(/[\\/]/).at(-1) ?? "本地文件夹"}</span>}
      {draft.documents.length > 0 && <span>外部资料 · {draft.documents.length} 项</span>}
      {draft.browseConnector && <span>连接器 · GitHub</span>}
      <span>通知 · {(draft.options ?? defaults)?.notify ? "开启" : "关闭"}</span>
    </div>;
  }
  function card(plan: SchedulePlan) {
    const latest = last(plan), status = planStatus(plan);
    return <article className="schedule-card" key={plan.id}>
      <header><span className="schedule-avatar">{mark(plan.draft.name)}</span>
        <div><h3>{plan.draft.name}</h3><small>{scheduleFrequency(plan.draft)} {plan.draft.clock} · 北京时间</small></div>
        <span className={"schedule-state " + status.kind}>{status.label}</span></header>
      <p>{plan.draft.prompt}</p>
      {bindings(plan.draft)}
      {plan.reason && <p className="schedule-reason">{plan.reason}</p>}
      <footer><small>{plan.nextAt ? "下次 " + clock(plan.nextAt) : "无待触发时间"} · {latest ? "上次 " + statuses[latest.status] : "尚未执行"}</small>
        <div className="schedule-card-actions">
          {latest?.status === "review" && <button type="button" onClick={() => openRun(latest)}>去确认</button>}
          {latest && isFailed(latest) && <button type="button" onClick={() => openRun(latest)}>查看原因</button>}
          <button type="button" onClick={() => setDetail({ kind: "plan", id: plan.id })}>查看</button>
          {plan.state !== "ended" && <button type="button" disabled={working} onClick={() => pause(plan)}>{plan.state === "paused" ? "启用" : "暂停"}</button>}
          <details className="schedule-more"><summary>更多</summary><div>
            {plan.state !== "ended" && <button type="button" onClick={() => edit(plan)}>编辑计划</button>}
            {plan.state === "active" && <button type="button" disabled={working || !!latest && isPending(latest)} onClick={() => manual(plan)}>立即执行一次</button>}
            <button type="button" onClick={() => clone(plan, plan.state !== "ended")}>{plan.state === "ended" ? "另存为新计划" : "复制为新计划"}</button>
            <button type="button" disabled={working} onClick={() => void act(() => api.saveScheduleTemplate(plan.id), "已存入我的模板")}>保存为模板</button>
            <button type="button" className="schedule-danger" onClick={() => { setDeleting(plan); setDiscard(false); }}>删除计划</button>
          </div></details>
        </div></footer>
    </article>;
  }
  function templateCard(item: ScheduleTemplate) {
    return <article className="schedule-template" key={item.id}>
      <span className="schedule-avatar">{mark(item.name)}</span>
      <div><h3>{item.name}</h3><p>{item.description}</p></div>
      <button type="button" aria-label={"使用模板 " + item.name} onClick={() => template(item)}>＋</button>
    </article>;
  }

  const now = Date.now(), day = 86_400_000;
  const dated = runs.filter((row) => !range || row.plannedAt >= now - range * day);
  const period = runs.filter((row) => row.plannedAt >= now - 7 * day);
  const completed = period.filter((row) => row.status === "completed");
  const finished = period.filter((row) => !isPending(row));
  const pending = runs.filter((row) => row.status === "review");
  const unread = runs.filter((row) => row.unread);
  const active = plans.filter((plan) => plan.state !== "ended" || planStatus(plan).kind === "running" || planStatus(plan).kind === "review");
  const next = active.filter((plan) => !!plan.nextAt).sort((a, b) => a.nextAt! - b.nextAt!)[0];
  const ended = plans.filter((item) => !active.includes(item));
  const displayPlans = active.filter((plan) => filter === "全部" || planStatus(plan).label === filter ||
    (filter === "失败" && planStatus(plan).kind === "failed") || (filter === "运行中" && planStatus(plan).kind === "running"));
  const filteredRuns = dated.filter((row) => filter === "全部" || (filter === "未读" && row.unread) ||
    (filter === "失败" && isFailed(row)) || statuses[row.status] === filter);
  const selectedPlan = detail?.kind === "plan" ? plans.find((item) => item.id === detail.id) : undefined;
  const selectedRun = detail?.kind === "run" ? runs.find((item) => item.id === detail.id) : undefined;

  return <section className="schedule-page" aria-label="定时工作">
    {props.projectId && <p>工作区 · {props.state.projects?.find(p=>p.id===props.projectId)?.name}</p>}
    <div className="schedule-head"><nav aria-label="定时工作页签" role="tablist">
      {(["我的计划", "执行记录", "模板库"] as const).map((item) => <button type="button" key={item} role="tab"
        aria-selected={tab === item} onClick={() => switchTab(item)}>{item}{item === "执行记录" && unread.length > 0 ? " " + unread.length : ""}</button>)}
      </nav><div>
      {tab === "执行记录" ? <button type="button" disabled={!runs.length || working} onClick={() => void act(api.exportScheduleLog)}>导出记录</button> :
        <button type="button" disabled={!defaults} onClick={() => defaults && setSettings(defaults)}>运行设置</button>}
      <button className="schedule-primary" type="button" disabled={!snapshot} onClick={() => setChoice("new")}>＋ 新建定时工作</button>
    </div></div>
    <p className="schedule-sub">{tab === "我的计划" ? "按计划自动执行重复工作。" : tab === "执行记录" ? "查看每次执行的状态、产出和触发方式。" : "选择模板，修改指令和时间后再启用。"}</p>
    {error && <p role="alert" className="schedule-error">{error}</p>}
    {notice && <p role="status" className="schedule-notice">{notice}</p>}
    {!snapshot && !error && <p>正在读取计划…</p>}

    {snapshot && tab === "我的计划" && <>
      <div className="schedule-summary"><b>{active.filter((plan) => plan.state === "active").length} 个计划已启用</b>
        <span>{next ? "下次 " + clock(next.nextAt) + " · " + next.draft.name : "暂无即将执行的计划"}</span>
        <button type="button" className="schedule-link" onClick={() => switchTab("执行记录")}>近 7 天 {period.length} 次 · 待确认 {pending.length}</button></div>
      <div className="schedule-filters">{["全部", "运行中", "待确认", "已暂停", "失败"].map((item) => <button key={item} type="button"
        aria-pressed={filter === item} onClick={() => setFilter(item)}>{item}</button>)}</div>
      {displayPlans.length ? <div className="schedule-plan-grid">{displayPlans.map(card)}</div> :
        <div className="schedule-empty"><strong>{plans.length ? "当前筛选下没有计划" : "还没有定时工作"}</strong>
        {!plans.length && <button type="button" className="schedule-primary" onClick={() => setChoice("new")}>新建一个定时工作</button>}</div>}
      {ended.length > 0 && <div className="schedule-ended"><button type="button" aria-expanded={endedOpen} onClick={() => setEndedOpen(!endedOpen)}>
        已结束的计划 · {ended.length} 份 <span>{endedOpen ? "收起" : "展开"}</span></button>
        {endedOpen && <div className="schedule-plan-grid">{ended.map(card)}</div>}</div>}
      <div className="schedule-common"><header><h3>常用定时工作</h3>
        <button type="button" className="schedule-link" onClick={() => switchTab("模板库")}>查看全部模板 ›</button></header>
        <div className="schedule-template-grid">{["t-weekly", "t-attend", "t-hours"].map((id) => templateCard(templates.find((item) => item.id === id)!))}</div>
      </div>
      <p className="schedule-note">关闭窗口后，已启用的计划在系统托盘运行。完全退出或电脑关机期间不可执行，重新打开时每个计划最多补跑一次。</p>
    </>}

    {snapshot && tab === "执行记录" && <>
      <div className="schedule-stats"><div><b>{period.length} 次</b><span>近 7 天执行</span></div>
        <div><b>{finished.length ? Math.round(completed.length / finished.length * 100) + "%" : "—"}</b><span>近 7 天完成率</span></div>
        <div><b>{pending.length} 份</b><span>待确认产出</span></div></div>
      <div className="schedule-filters">{["全部", "成功", "待确认", "失败", "未读"].map((item) => <button key={item} type="button"
        aria-pressed={filter === item} onClick={() => setFilter(item)}>{item}</button>)}
        <select aria-label="记录范围" value={range} onChange={(event) => setRange(Number(event.target.value))}>
          <option value={7}>近 7 天</option><option value={30}>近 30 天</option><option value={0}>全部时间</option></select></div>
      <div className="schedule-table-wrap"><table className="schedule-table"><thead><tr>
        <th>执行时间</th><th>计划与触发</th><th>状态</th><th>耗时</th><th>产出</th><th>操作</th>
      </tr></thead><tbody>{filteredRuns.map((row) => <tr key={row.id}>
        <td>{clock(row.startedAt ?? row.plannedAt)}</td><td><b>{row.unread ? "• " : ""}{row.name}</b><small>{triggers[row.trigger]} · {expertName(row.expertId)}{row.deletedPlan ? " · 计划已删除" : ""}</small></td>
        <td><span className={"schedule-state " + row.status}>{statuses[row.status]}</span></td><td>{duration(row)}</td>
        <td className="schedule-result-cell">{row.result || (row.session ? "查看结果会话" : "—")}</td>
        <td><button type="button" className="schedule-link" onClick={() => openRun(row)}>{row.status === "review" ? "去确认" : "查看"}</button></td>
      </tr>)}{!filteredRuns.length && <tr><td colSpan={6}>当前筛选下没有执行记录。</td></tr>}</tbody></table></div>
    </>}

    {snapshot && tab === "模板库" && <>
      <div className="schedule-filters">
        {["全部", ...new Set(allTemplates.map((item) => item.category))].map((item) => <button key={item} type="button"
          aria-pressed={item === category} onClick={() => setCategory(item)}>{item}</button>)}
        <input type="search" aria-label="搜索模板" placeholder="搜索模板" value={templateQuery} onChange={(event) => setTemplateQuery(event.target.value)} />
      </div>
      <div className="schedule-template-grid">{allTemplates.filter((item) => (category === "全部" || item.category === category) &&
        (item.name + " " + item.description).toLowerCase().includes(templateQuery.trim().toLowerCase())).map(templateCard)}</div>
    </>}

    {choice === "new" && <ScheduleDialog title="新建定时工作" close={() => setChoice(undefined)}>
      <div className="schedule-create-choices">
        <button type="button" onClick={() => { setChoice(undefined); setEditor({ draft: base(), title: "新建定时工作" }); }}>
          <b>手动设置</b><span>填写指令、频率与执行时间</span></button>
        <button type="button" onClick={() => { setDescription(""); setChoice("describe"); }}>
          <b>用一句话创建</b><span>识别指令和时间，再确认计划</span></button>
        <button type="button" onClick={() => { setChoice(undefined); switchTab("模板库"); }}>
          <b>从模板创建</b><span>预填后可修改执行条件</span></button></div>
    </ScheduleDialog>}
    {choice === "describe" && <ScheduleDialog title="用一句话创建定时工作" close={() => setChoice(undefined)}>
      <form className="schedule-editor" onSubmit={(event) => { event.preventDefault(); setChoice(undefined);
        setEditor({ draft: interpretSchedule(description, base()), title: "确认识别的定时计划" }); }}>
        <label>工作要求<textarea autoFocus required value={description} onChange={(event) => setDescription(event.target.value)}
          placeholder="例如：每周一 08:30 汇总教研动态，生成一页简报" /></label>
        <p className="schedule-note">识别后请检查开始日期、重复和时间，保存前可以修改。</p>
        <footer className="schedule-actions"><button type="button" onClick={() => setChoice("new")}>返回</button>
          <button type="submit" className="schedule-primary" disabled={!description.trim()}>识别计划</button></footer>
      </form>
    </ScheduleDialog>}
    {editor && defaults && <ScheduleEditor seed={editor.draft} title={editor.title} catalog={props.catalog}
      projects={props.state.projects} workspaces={props.state.workspaces} connector={props.connector} defaults={defaults} templates={allTemplates}
      close={() => setEditor(undefined)} save={async (draft) => {
        await api.saveSchedule(draft, editor.target?.id, editor.target?.revision, editor.paused);
        setEditor(undefined); switchTab("我的计划"); await refresh(); setNotice("计划已保存");
      }} />}

    {selectedPlan && <ScheduleDialog title="定时工作 · 计划详情" close={() => setDetail(undefined)} wide side>
      <div className="schedule-drawer-content"><h3>{selectedPlan.draft.name}</h3><p>{scheduleFrequency(selectedPlan.draft)} {selectedPlan.draft.clock} · 北京时间</p>
        {bindings(selectedPlan.draft)}
        {selectedPlan.reason && <p className="schedule-reason">{selectedPlan.reason}</p>}
        <h4>执行指令</h4><pre>{selectedPlan.draft.prompt}</pre>
        <h4>最近执行</h4>
        {runs.filter((row) => row.planId === selectedPlan.id).slice(0, 6).map((row) =>
          <div className="schedule-detail-row" key={row.id}><span>{clock(row.plannedAt)} · {statuses[row.status]}</span>
            <button type="button" className="schedule-link" onClick={() => openRun(row)}>查看</button></div>)}
        {!runs.some((row) => row.planId === selectedPlan.id) && <p>尚未执行。</p>}
        <footer className="schedule-actions">
          {selectedPlan.state !== "ended" ? <>
            <button type="button" onClick={() => pause(selectedPlan)}>{selectedPlan.state === "paused" ? "启用" : "暂停"}</button>
            <button type="button" onClick={() => edit(selectedPlan)}>编辑计划</button>
          </> : <button type="button" onClick={() => clone(selectedPlan, false)}>另存为新计划</button>}
        </footer></div>
    </ScheduleDialog>}
    {selectedRun && <ScheduleDialog title="定时工作 · 执行详情" close={() => setDetail(undefined)} wide side>
      <div className="schedule-drawer-content"><h3>{selectedRun.name}</h3>
        <p>{clock(selectedRun.plannedAt)} · {triggers[selectedRun.trigger]} · {statuses[selectedRun.status]} · {duration(selectedRun)}</p>
        <h4>执行指令</h4><pre>{selectedRun.prompt}</pre>
        <h4>{isFailed(selectedRun) ? "失败原因" : "产出"}</h4><pre>{selectedRun.status === "discarded" ? "这份产出已放弃。" : selectedRun.result ??
          (selectedRun.session ? "可在结果会话查看完整记录。" : "暂无产出。")}</pre>
        {selectedRun.runId && props.state.events.some((entry) => entry.run === selectedRun.runId) && <details>
          <summary>运行过程</summary><ol>{props.state.events.filter((entry) => entry.run === selectedRun.runId &&
            /^(run\.|tool\.finished|tool\.failed|artifact\.)/.test(entry.type)).slice(-20)
            .map((entry) => <li key={entry.seq}>{entry.text}</li>)}</ol></details>}
        {error && <p role="alert" className="schedule-error">{error}</p>}
        <footer className="schedule-actions">
          {selectedRun.session && selectedRun.status !== "discarded" && <button type="button" onClick={() => props.openSession(selectedRun.session!)}>打开结果会话</button>}
          {selectedRun.status === "review" && <>
            <button type="button" disabled={working} onClick={() => void act(async () => {
              if (window.confirm("确认放弃这份待确认产出？")) await api.reviewSchedule(selectedRun.id, false);
            })}>放弃产出</button>
            <button type="button" className="schedule-primary" disabled={working} onClick={() =>
              void act(() => api.reviewSchedule(selectedRun.id, true), "产出已确认")}>确认并归档</button>
          </>}
          {isFailed(selectedRun) && !selectedRun.deletedPlan &&
            <button type="button" disabled={working} className="schedule-primary" onClick={() => retry(selectedRun)}>重试这次执行</button>}
        </footer></div>
    </ScheduleDialog>}
    {deleting && <ScheduleDialog title={"删除「" + deleting.draft.name + "」？"} close={() => setDeleting(undefined)} blocked={working}>
      <div className="schedule-drawer-content"><p>删除会停止计划，执行记录与已确认产出仍可查阅。</p>
        <label className="schedule-option-check"><input type="checkbox" checked={discard} onChange={(event) => setDiscard(event.target.checked)} />同时放弃待确认产出</label>
        {error && <p role="alert" className="schedule-error">{error}</p>}
        <footer className="schedule-actions"><button type="button" onClick={() => setDeleting(undefined)}>取消</button>
          <button type="button" className="schedule-danger" disabled={working} onClick={() => void act(async () => {
            await api.removeSchedule(deleting.id, discard); setDeleting(undefined);
          }, "计划已删除")}>删除计划</button></footer></div>
    </ScheduleDialog>}
    {settings && <ScheduleDialog title="运行设置" close={() => setSettings(undefined)} blocked={working}>
      <div className="schedule-drawer-content"><RunOptions value={settings} change={setSettings} />
        <p className="schedule-note">默认设置应用于未自定义的计划。同一计划有三份待确认产出或连续失败三次后自动暂停。</p>
        {error && <p role="alert" className="schedule-error">{error}</p>}
        <footer className="schedule-actions"><button type="button" onClick={() => setSettings(undefined)}>取消</button>
          <button type="button" className="schedule-primary" disabled={working} onClick={() => void act(async () => {
            await api.scheduleDefaults(settings); setSettings(undefined);
          }, "运行设置已保存")}>保存设置</button></footer></div>
    </ScheduleDialog>}
  </section>;
}