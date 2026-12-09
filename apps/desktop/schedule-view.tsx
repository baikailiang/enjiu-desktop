import { useCallback, useEffect, useRef, useState } from "react";
import type { CapabilityCatalog, ConnectorPluginInfo, Snapshot } from "../../packages/contracts";
import type { ScheduleDraft, ScheduleOptions, SchedulePlan, ScheduleRun, ScheduleRunCursor, ScheduleRunFilter, ScheduleView } from "../../packages/contracts/schedule";
import { emptySchedule, nextScheduleAt, scheduleFrequency } from "../../packages/agent-engine/schedule-time";
import { beijingTime, RunOptions, ScheduleDialog, ScheduleEditor } from "./schedule-editor";
import { EmptyState, InlineMessage, friendlyError, useFeedback } from "./feedback";
import "./schedule.css";

const api = window.desk;
const statuses: Record<ScheduleRun["status"], string> = {
  queued: "排队中", running: "执行中", completed: "成功", review: "待确认", discarded: "已放弃",
  failed: "失败", authorization: "授权待恢复", cancelled: "已停止", interrupted: "待重试",
};
const triggers: Record<ScheduleRun["trigger"], string> = {
  scheduled: "定时触发", catchup: "错过补跑", manual: "手动触发", retry: "重试",
};
const isPending = (row: ScheduleRun) => row.status === "queued" || row.status === "running";
const isFailed = (row: ScheduleRun) => row.status === "failed" || row.status === "authorization" || row.status === "interrupted";
const mark = (name: string) => name.replace(/^每周|^本周|^每月/, "").slice(0, 1);
const clock = (at?: number) => at ? beijingTime.format(at) : "—";
function duration(row: ScheduleRun) {
  if (!row.startedAt || !row.finishedAt) return "—";
  const seconds = Math.max(0, Math.round((row.finishedAt - row.startedAt) / 1000));
  return seconds < 60 ? seconds + " 秒" : Math.floor(seconds / 60) + " 分 " + seconds % 60 + " 秒";
}
// 距离下次触发还有多久：分钟 / 小时 / 天
function until(at: number, now: number) {
  const minutes = Math.max(0, Math.round((at - now) / 60_000));
  if (minutes < 1) return "不到 1 分钟后";
  if (minutes < 60) return "约 " + minutes + " 分钟后";
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (hours < 24) return "约 " + hours + " 小时" + (rest ? " " + rest + " 分钟" : "") + "后";
  const days = Math.floor(hours / 24), restHours = hours % 24;
  return "约 " + days + " 天" + (restHours ? " " + restHours + " 小时" : "") + "后";
}

function manualRunNotice(plan: SchedulePlan) {
  const draft = plan.draft;
  if (draft.frequency === "once") {
    const when = plan.nextAt ? "原定 " + clock(plan.nextAt) + " 的触发" : "原定的触发";
    return `这是一次性计划，只能执行一次。立即执行会占用唯一一次机会，计划将结束，${when}不再执行。`;
  }
  if (draft.validity !== "count" || typeof draft.limit !== "number")
    return "将立即执行一次，计划的下次触发时间不变。";
  const remaining = draft.limit - plan.count;
  if (remaining <= 1)
    return `本次执行将消耗最后一次机会（最多执行 ${draft.limit} 次），执行后计划将结束。`;
  return `本次执行将消耗 1 次机会，剩余 ${remaining - 1} 次（最多执行 ${draft.limit} 次），原定触发时间不变。`;
}

// 暂停中的计划若已没有下一次执行时间，启用只会立刻结束，不能再把“启用”当作可恢复动作。
function resumeBlock(plan: SchedulePlan) {
  if (plan.state !== "paused") return undefined;
  if (plan.draft.validity === "count" && plan.draft.limit !== undefined && plan.count >= plan.draft.limit)
    return { kind: "count" as const, label: `次数已用完（${plan.count}/${plan.draft.limit}）` };
  return nextScheduleAt(plan.draft, Date.now(), plan.count) === undefined
    ? { kind: "expired" as const, label: plan.draft.validity === "date" ? "有效期已结束" : "已无下次执行时间" } : undefined;
}

const pageSize = 50;
const recordFilter = (value: string): ScheduleRunFilter =>
  value === "成功" ? "completed" : value === "待确认" ? "review" : value === "失败" ? "failed" : value === "未读" ? "unread" : "all";

type Tab = "我的计划" | "执行记录";
type Editor = { draft: ScheduleDraft; title: string; target?: SchedulePlan; paused?: boolean; focusLimit?: boolean; recognitionNotes?: string[] };

export function SchedulePage(props: {
  projectId?: string; initialPlanId?: string; state: Snapshot; catalog?: CapabilityCatalog; connectorPlugins?: ConnectorPluginInfo[]; openSession: (session: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<ScheduleView>();
  const [cursor, setCursor] = useState<ScheduleRunCursor>();
  const [total, setTotal] = useState(0);
  const [loadingRecords, setLoadingRecords] = useState(false);
  const [planRuns, setPlanRuns] = useState<{ runs: ScheduleRun[]; total: number }>({ runs: [], total: 0 });
  const [planRunsLoading, setPlanRunsLoading] = useState(false);
  const [runDetail, setRunDetail] = useState<ScheduleRun>();
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<Tab>("我的计划");
  const [filter, setFilter] = useState("全部");
  const [range, setRange] = useState(30);
  const [endedOpen, setEndedOpen] = useState(false);
  const [choice, setChoice] = useState<"new" | "describe">();
  const [description, setDescription] = useState("");
  const [recognizing, setRecognizing] = useState(false);
  const [recognitionError, setRecognitionError] = useState("");
  const [editor, setEditor] = useState<Editor>();
  const [detail, setDetail] = useState<{ kind: "plan" | "run"; id: string } | undefined>(() =>
    props.initialPlanId ? { kind: "plan", id: props.initialPlanId } : undefined);
  const [more, setMore] = useState<string>();
  const [deleting, setDeleting] = useState<SchedulePlan>();
  const [ending, setEnding] = useState<SchedulePlan>();
  const [manualConfirm, setManualConfirm] = useState<SchedulePlan>();
  const [retryConfirm, setRetryConfirm] = useState<ScheduleRun>();
  const [discardRun, setDiscardRun] = useState<ScheduleRun>();
  const [pendingPlan, setPendingPlan] = useState<SchedulePlan>();
  const [pendingRuns, setPendingRuns] = useState<ScheduleRun[]>([]);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [settings, setSettings] = useState<ScheduleOptions>();
  const { notify } = useFeedback();
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const loadSeq = useRef(0);
  const pageQuery = (value = filter, days = range, next?: ScheduleRunCursor) => ({
    projectId: props.projectId, filter: recordFilter(value), rangeDays: days, limit: pageSize,
    ...(next ? { cursor: next } : {}),
  });
  const refresh = useCallback(async () => {
    const seq = ++loadSeq.current;
    const next = await api.schedules(pageQuery());
    if (seq !== loadSeq.current) return;
    setSnapshot(next);
    setCursor(next.nextCursor);
    setTotal(next.total);
    setRevision((value) => value + 1);
  }, [filter, range, props.projectId]);
  useEffect(() => {
    let timer: number | undefined;
    const onError = (cause: unknown) => setError(friendlyError(cause));
    void refresh().catch(onError);
    const unsub = api.subscribe(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void refresh().catch(onError), 140);
    });
    return () => { unsub(); window.clearTimeout(timer); };
  }, [refresh]);
  // “更多”菜单：点页面其他位置即收起（点菜单自身或“更多”按钮除外）
  useEffect(() => {
    if (!more) return;
    const close = (event: PointerEvent) => {
      if ((event.target as HTMLElement | null)?.closest(".schedule-more")) return;
      setMore(undefined);
    };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [more]);
  useEffect(() => {
    if (detail?.kind !== "plan") { setPlanRuns({ runs: [], total: 0 }); setPlanRunsLoading(false); return; }
    const id = detail.id;
    let alive = true;
    setPlanRunsLoading(true);
    void api.schedulePlanRuns(id, 6).then((value) => { if (alive) setPlanRuns(value); }).catch(reportError)
      .finally(() => { if (alive) setPlanRunsLoading(false); });
    return () => { alive = false; };
  }, [detail, revision]);
  useEffect(() => {
    if (!pendingPlan) { setPendingRuns([]); setPendingLoading(false); return; }
    const id = pendingPlan.id;
    let alive = true;
    setPendingLoading(true);
    void api.schedulePlanRuns(id, 50).then((value) => {
      if (alive) setPendingRuns(value.runs.filter((row) => row.status === "review"));
    }).catch(reportError).finally(() => { if (alive) setPendingLoading(false); });
    return () => { alive = false; };
  }, [pendingPlan, revision]);
  useEffect(() => {
    if (detail?.kind !== "run") { setRunDetail(undefined); return; }
    const id = detail.id;
    let alive = true;
    void api.scheduleRun(id).then((row) => { if (alive) setRunDetail(row); }).catch(reportError);
    return () => { alive = false; };
  }, [detail, revision]);

  const plans = snapshot?.plans ?? [];
  const records = snapshot?.runs ?? [];
  const latestByPlan = new Map((snapshot?.latest ?? []).map((row) => [row.planId, row]));
  const defaults = snapshot?.defaults;
  const stats = snapshot?.stats;
  const expertName = (id: string) => props.catalog?.experts.find((item) => item.id === id)?.name ?? (id || "通用任务");
  const base = () => ({ ...emptySchedule(), projectId: props.projectId || undefined });
  async function recognize() {
    if (recognizing || !description.trim()) return;
    setRecognizing(true);
    setRecognitionError("");
    try {
      const result = await api.recognizeSchedule(description, props.projectId || undefined);
      setChoice(undefined);
      setEditor({ draft: result.draft, recognitionNotes: result.notes, title: "确认识别的定时计划" });
    } catch (cause) {
      setRecognitionError(friendlyError(cause, "暂时无法识别计划，可以重试或手动填写。"));
    } finally {
      setRecognizing(false);
    }
  }
  const switchTab = (item: Tab) => { setTab(item); setFilter("全部"); setDetail(undefined); setMore(undefined); setError(""); };
  const reportError = (cause: unknown) => setError(friendlyError(cause));
  async function act(action: () => Promise<unknown>, message?: string) {
    if (working) return;
    setWorking(true); setError(""); notify("");
    try { await action(); if (message) notify(message); await refresh(); }
    catch (cause) { reportError(cause); }
    finally { setWorking(false); }
  }
  async function moreRecords() {
    if (!cursor || loadingRecords) return;
    const seq = loadSeq.current;
    setLoadingRecords(true);
    try {
      const page = await api.schedules(pageQuery(filter, range, cursor));
      if (seq !== loadSeq.current) return;
      setSnapshot((prev) => prev ? { ...prev, runs: [...prev.runs, ...page.runs], stats: page.stats, latest: page.latest } : page);
      setCursor(page.nextCursor);
    } catch (cause) { reportError(cause); }
    finally { setLoadingRecords(false); }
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
    setMore(undefined);
    setDetail({ kind: "run", id: row.id });
    if (row.unread) void api.readScheduleRun(row.id).catch(reportError);
  }
  function openPending(plan: SchedulePlan) {
    setMore(undefined);
    setDetail(undefined);
    setPendingPlan(plan);
  }
  function last(plan: SchedulePlan) { return latestByPlan.get(plan.id); }
  const pendingFor = (plan: SchedulePlan) => stats?.reviewByPlan[plan.id] ?? 0;
  function planStatus(plan: SchedulePlan) {
    const latest = last(plan), pending = pendingFor(plan);
    if (latest && isPending(latest)) return { kind: "running", label: "执行中" };
    if (pending > 0) return { kind: "review", label: `待确认 ${pending} 份` };
    if (plan.state === "paused") {
      const blocked = resumeBlock(plan);
      return blocked ? { kind: "paused", label: blocked.label } : { kind: "paused", label: "已暂停" };
    }
    if (latest?.status === "review") return { kind: "review", label: "待确认" };
    if (latest && isFailed(latest) && plan.state !== "ended") return { kind: "failed", label: statuses[latest.status] };
    return plan.state === "ended" ? { kind: "ended", label: "已结束" } : { kind: "running", label: "运行中" };
  }
  const pause = (plan: SchedulePlan) => { setMore(undefined); void act(() => api.pauseSchedule(plan.id, plan.state !== "paused")); };
  const manual = (plan: SchedulePlan) => void act(async () => { await api.runSchedule(plan.id); switchTab("执行记录"); }, "执行已排队");
  const requestManual = (plan: SchedulePlan) => {
    setMore(undefined);
    setManualConfirm(plan);
  };
  const doRetry = (run: ScheduleRun) => void act(async () => { await api.retrySchedule(run.id); switchTab("执行记录"); }, "重试已排队，原记录已保留");
  const retry = (run: ScheduleRun) => setRetryConfirm(run);
  const edit = (plan: SchedulePlan) => { setDetail(undefined); setEditor({ draft: plan.draft, title: "编辑定时工作", target: plan }); };
  const increase = (plan: SchedulePlan) => {
    setMore(undefined);
    setDetail(undefined);
    setEditor({ draft: { ...plan.draft, limit: plan.count + 1 }, title: "编辑定时工作", target: plan, focusLimit: true });
  };
  function bindings(draft: ScheduleDraft) {
    return <div className="schedule-bindings">
      {draft.projectId && <span>工作区 · {props.state.projects?.find(p=>p.id===draft.projectId)?.name ?? "已移除"}</span>}
      {draft.expertId && <span>专家 · {expertName(draft.expertId)}</span>}
      {draft.skills.length > 0 && <span>技能 · {draft.skills.length} 项</span>}
      {draft.workspace && <span>资料 · {props.state.workspaces.find((item) => item.id === draft.workspace)?.root.split(/[\\/]/).at(-1) ?? "本地文件夹"}</span>}
      {draft.connectorSelections?.map(selection => <span key={selection.slug}>连接器 · {props.connectorPlugins?.find(item => item.slug === selection.slug)?.displayName ?? selection.slug}</span>)}
      <span>通知 · {(draft.options ?? defaults)?.notify ? "开启" : "关闭"}</span>
    </div>;
  }
  function facts(draft: ScheduleDraft) {
    const rows: [string, string][] = draft.expertId ? [["专家", expertName(draft.expertId)]] : [];
    if (draft.projectId) rows.push(["工作区", props.state.projects?.find((item) => item.id === draft.projectId)?.name ?? "已移除"]);
    if (draft.workspace) rows.push(["资料", props.state.workspaces.find((item) => item.id === draft.workspace)?.root.split(/[\\/]/).at(-1) ?? "本地文件夹"]);
    if (draft.skills.length) rows.push(["技能", draft.skills.length + " 项"]);
    if (draft.connectorSelections?.length) rows.push(["连接器", draft.connectorSelections.map((selection) =>
      props.connectorPlugins?.find((item) => item.slug === selection.slug)?.displayName ?? selection.slug).join("、")]);
    rows.push(["通知", (draft.options ?? defaults)?.notify ? "开启" : "关闭"]);
    return <dl className="schedule-detail-facts">{rows.map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
  }
  function card(plan: SchedulePlan) {
    const latest = last(plan), status = planStatus(plan), open = more === plan.id;
    return <article className="schedule-card" key={plan.id}
      onClick={(event) => {
        const target = event.target as HTMLElement;
        if (target.closest("button, .schedule-more")) return;
        setMore(undefined);
        setDetail({ kind: "plan", id: plan.id });
      }}>
      <header><span className="schedule-avatar">{mark(plan.draft.name)}</span>
        <div><h3>{plan.draft.name}</h3><small>{scheduleFrequency(plan.draft)} {plan.draft.clock} · 北京时间</small></div>
        <span className={"schedule-state " + status.kind}>{status.label}</span></header>
      <p>{plan.draft.prompt}</p>
      {bindings(plan.draft)}
      {plan.reason && <p className="schedule-reason">{plan.reason}</p>}
      <footer><small>{plan.nextAt ? "下次 " + clock(plan.nextAt) : "无触发时间"} · {latest ? "上次 " + statuses[latest.status] : "尚未执行"}</small>
        <div className="schedule-card-actions">
          {pendingFor(plan) > 0 && <button type="button" onClick={() => openPending(plan)}>去确认</button>}
          {latest && isFailed(latest) && <button type="button" onClick={() => openRun(latest)}>查看原因</button>}
          <button type="button" onClick={() => setDetail({ kind: "plan", id: plan.id })}>查看</button>
          {plan.state !== "ended" && (() => {
            const blocked = resumeBlock(plan);
            if (blocked) return <button type="button" onClick={() => blocked.kind === "count" ? increase(plan) : edit(plan)}>
              {blocked.kind === "count" ? "提高次数" : "编辑计划"}</button>;
            return <button type="button" disabled={working} onClick={() => pause(plan)}>{plan.state === "paused" ? "启用" : "暂停"}</button>;
          })()}
          <div className="schedule-more">
            <button type="button" className="schedule-more-toggle" aria-haspopup="menu" aria-expanded={open}
              onClick={() => setMore(open ? undefined : plan.id)}>更多</button>
            {open && <div className="schedule-more-menu" role="menu" onClick={(event) => {
              if ((event.target as HTMLElement).closest("button")) setMore(undefined);
            }}>
              {plan.state !== "ended" && <button type="button" role="menuitem" onClick={() => edit(plan)}>编辑计划</button>}
              {plan.state === "active" && <button type="button" role="menuitem" disabled={working || !!latest && isPending(latest)} onClick={() => requestManual(plan)}>立即执行一次</button>}
              <button type="button" role="menuitem" onClick={() => clone(plan, plan.state !== "ended")}>{plan.state === "ended" ? "另存为新计划" : "复制为新计划"}</button>
              {plan.state !== "ended" && <button type="button" role="menuitem" disabled={working}
                onClick={() => { setMore(undefined); setEnding(plan); }}>结束计划</button>}
              <button type="button" role="menuitem" className="schedule-danger" onClick={() => { setDeleting(plan); setDiscard(false); }}>删除计划</button>
            </div>}
          </div>
        </div></footer>
    </article>;
  }

  const now = Date.now();
  const weekly = stats?.weekTotal ?? 0;
  const weeklyCompleted = stats?.weekCompleted ?? 0;
  const weeklyFinished = stats?.weekFinished ?? 0;
  const pending = stats?.pending ?? 0;
  const unread = stats?.unread ?? 0;
  const active = plans.filter((plan) => plan.state !== "ended" || planStatus(plan).kind === "running" || planStatus(plan).kind === "review");
  const next = active.filter((plan) => !!plan.nextAt).sort((a, b) => a.nextAt! - b.nextAt!)[0];
  const ended = plans.filter((item) => !active.includes(item));
  const planCounts: Record<string, number> = { 全部: active.length };
  for (const plan of active) {
    const kind = planStatus(plan).kind;
    const label = kind === "running" ? "运行中" : kind === "review" ? "待确认" : kind === "paused" ? "已暂停" : kind === "failed" ? "失败" : "";
    if (label) planCounts[label] = (planCounts[label] ?? 0) + 1;
  }
  const displayPlans = active.filter((plan) => filter === "全部" || planStatus(plan).label === filter ||
    (filter === "待确认" && planStatus(plan).kind === "review") ||
    (filter === "已暂停" && planStatus(plan).kind === "paused") ||
    (filter === "失败" && planStatus(plan).kind === "failed") || (filter === "运行中" && planStatus(plan).kind === "running"));
  const selectedPlan = detail?.kind === "plan" ? plans.find((item) => item.id === detail.id) : undefined;
  const selectedRun = detail?.kind === "run" && runDetail?.id === detail.id ? runDetail : undefined;
  const deletingPending = deleting ? stats?.reviewByPlan[deleting.id] ?? 0 : 0;

  return <section className="schedule-page" aria-label="定时工作">
    {props.projectId && <p className="schedule-workspace">
      <span className="schedule-workspace-label">工作区</span>
      <strong>{props.state.projects?.find(p=>p.id===props.projectId)?.name ?? "已移除"}</strong>
    </p>}
    <div className="schedule-head"><nav aria-label="定时工作页签" role="tablist">
      {(["我的计划", "执行记录"] as const).map((item) => <button type="button" key={item} role="tab"
        aria-selected={tab === item} onClick={() => switchTab(item)}>{item}{item === "执行记录" && unread > 0 ? " " + unread : ""}</button>)}
      </nav><div>
      {tab === "执行记录" ? <button type="button" disabled={!total || working}
        onClick={() => void act(() => api.exportScheduleLog({ projectId: props.projectId, filter: recordFilter(filter), rangeDays: range }))}>导出记录</button> :
        <button type="button" disabled={!defaults} onClick={() => defaults && setSettings(defaults)}>运行设置</button>}
      <button className="schedule-primary" type="button" disabled={!snapshot} onClick={() => setChoice("new")}>＋ 新建定时工作</button>
    </div></div>
    <p className="schedule-sub">{tab === "我的计划" ? "创建和管理定时计划，让重复工作按设定的时间执行。" : "查看每次执行的触发时间、运行结果和产出去向。"}</p>
    {error && <InlineMessage tone="error" action={{ label: "重试", onClick: () => void refresh() }}>{error}</InlineMessage>}
    {!snapshot && !error && <p>正在读取计划…</p>}

    {snapshot && tab === "我的计划" && <>
      <div className="schedule-summary"><b className="schedule-summary-count">
        <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.1" /><path d="M8 4.6V8l2.5 1.6" /></svg>
        {active.filter((plan) => plan.state === "active").length} 个计划已启用</b>
        <span>{next ? <>下次 {clock(next.nextAt)} · <b className="schedule-next-name">{next.draft.name}</b>
          <em className="schedule-next-eta">· {until(next.nextAt!, now)}</em></> : "暂无即将执行的计划"}</span>
        <button type="button" className="schedule-link" onClick={() => switchTab("执行记录")}>本周 {weekly} 次 · 待确认 {pending}</button></div>
      <div className="schedule-filters">{["全部", "运行中", "待确认", "已暂停", "失败"].map((item) => <button key={item} type="button"
        aria-pressed={filter === item} onClick={() => setFilter(item)}>{item}
        {planCounts[item] ? <span className="schedule-filter-count">{planCounts[item]}</span> : null}</button>)}</div>
      {displayPlans.length ? <div className="schedule-plan-grid">{displayPlans.map(card)}</div> :
        <EmptyState className="schedule-empty"><strong>{plans.length ? "当前筛选下没有计划" : "还没有定时工作"}</strong>
        {!plans.length && <button type="button" className="schedule-primary" onClick={() => setChoice("new")}>新建一个定时工作</button>}</EmptyState>}
      {ended.length > 0 && <div className="schedule-ended"><button type="button" aria-expanded={endedOpen} onClick={() => setEndedOpen(!endedOpen)}>
        已结束的计划 · {ended.length} 份 <span>{endedOpen ? "收起" : "展开"}</span></button>
        {endedOpen && <div className="schedule-plan-grid">{ended.map(card)}</div>}</div>}
      <p className="schedule-note">关闭窗口后应用在后台运行（无启用计划时会退出）。完全退出、关机或睡眠期间不会执行；重新打开后，每个计划对错过的最近一次触发最多补跑一次，已过有效期的计划不再补跑。</p>
    </>}

    {snapshot && tab === "执行记录" && <>
      <div className="schedule-stats"><div><b>{weekly} 次</b><span>本周执行</span></div>
        <div><b>{weeklyFinished ? Math.round(weeklyCompleted / weeklyFinished * 100) + "%" : "—"}</b><span>本周完成率</span></div>
        <div><b>{pending} 份</b><span>待确认产出</span></div></div>
      <div className="schedule-filters">{["全部", "成功", "待确认", "失败", "未读"].map((item) => <button key={item} type="button"
        aria-pressed={filter === item} onClick={() => setFilter(item)}>{item}</button>)}
        <select aria-label="记录范围" value={range} onChange={(event) => setRange(Number(event.target.value))}>
          <option value={7}>近 7 天</option><option value={30}>近 30 天</option><option value={0}>全部时间</option></select></div>
      <div className="schedule-table-wrap"><table className="schedule-table"><thead><tr>
        <th>执行时间</th><th>计划与触发</th><th>状态</th><th>耗时</th><th>产出</th><th>操作</th>
      </tr></thead><tbody>{records.map((row) => <tr key={row.id}>
        <td>{clock(row.startedAt ?? row.plannedAt)}</td><td><b>{row.unread ? "• " : ""}{row.name}</b><small>{triggers[row.trigger]} · {expertName(row.expertId)}{row.deletedPlan ? " · 计划已删除" : ""}</small></td>
        <td><span className={"schedule-state " + row.status}>{statuses[row.status]}</span></td><td>{duration(row)}</td>
        <td className="schedule-result-cell">{row.result || (row.session ? "查看结果会话" : "—")}</td>
        <td><button type="button" className="schedule-link" onClick={() => openRun(row)}>{row.status === "review" ? "去确认" : "查看"}</button></td>
      </tr>)}{!records.length && <tr><td colSpan={6}>当前筛选下没有执行记录。</td></tr>}</tbody></table></div>
      {total > records.length && <div className="schedule-more-records">
        <small>已显示 {records.length} / 共 {total} 条</small>
        <button type="button" disabled={loadingRecords || !cursor} onClick={() => void moreRecords()}>
          {loadingRecords ? "加载中…" : "加载更多"}</button>
      </div>}
    </>}

    {choice === "new" && <ScheduleDialog title="新建定时工作" close={() => setChoice(undefined)}>
      <div className="schedule-create-choices">
        <button type="button" onClick={() => { setChoice(undefined); setEditor({ draft: base(), title: "新建定时工作" }); }}>
          <span className="schedule-choice-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M6.5 3.5h7l4 4v13h-11z" /><path d="M13.5 3.5v4h4" /><path d="M9.5 12h5M9.5 15.5h5" /></svg>
          </span>
          <span className="schedule-choice-text">
            <b>手动创建</b>
            <small>自己填写名称、指令与执行计划，适合已经想清楚要做什么、多久做一次。</small>
          </span>
        </button>
        <button type="button" className="recommended" onClick={() => { setDescription(""); setRecognitionError(""); setChoice("describe"); }}>
          <span className="schedule-choice-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M11.5 3.5l1.9 5.1 5.1 1.9-5.1 1.9-1.9 5.1-1.9-5.1-5.1-1.9 5.1-1.9z" />
              <path d="M18 15.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" />
            </svg>
          </span>
          <span className="schedule-choice-text">
            <b>通过对话创建</b>
            <small>用一句话描述工作，模型识别执行时间并推荐可用能力，确认后启用。</small>
          </span>
          <span className="schedule-choice-badge">推荐</span>
        </button></div>
    </ScheduleDialog>}
    {choice === "describe" && <ScheduleDialog title="用一句话创建定时工作" blocked={recognizing} close={() => setChoice(undefined)}>
      <form className="schedule-editor" onSubmit={(event) => { event.preventDefault(); void recognize(); }}>
        <label><textarea aria-label="工作要求" autoFocus required maxLength={8000} disabled={recognizing} value={description} onChange={(event) => {
          setDescription(event.target.value);
          setRecognitionError("");
        }}
          placeholder="例如：每周一 08:30 汇总教研动态，生成一页简报" /></label>
        <p className="schedule-note" role={recognizing ? "status" : undefined}>{recognizing
          ? "正在识别执行安排并匹配可用能力…"
          : "识别后可以检查并修改执行安排、专家、技能和连接器。"}</p>
        {recognitionError && <InlineMessage tone="error">{recognitionError}</InlineMessage>}
        <footer className="schedule-actions"><button type="button" disabled={recognizing} onClick={() => setChoice("new")}>返回</button>
          {recognitionError && <button type="button" onClick={() => {
            const prompt = description.trim();
            setChoice(undefined);
            setEditor({ draft: { ...base(), prompt, name: prompt.slice(0, 42) }, title: "新建定时工作" });
          }}>手动填写</button>}
          <button type="submit" className="schedule-primary" disabled={recognizing || !description.trim()}>{recognizing ? "识别中…" : "识别计划"}</button></footer>
      </form>
    </ScheduleDialog>}
    {editor && defaults && <ScheduleEditor seed={editor.draft} title={editor.title} catalog={props.catalog}
      projects={props.state.projects} workspaces={props.state.workspaces} connectorPlugins={props.connectorPlugins} defaults={defaults}
      focusLimit={editor.focusLimit} executedCount={editor.target?.count} recognitionNotes={editor.recognitionNotes}
      close={() => setEditor(undefined)} save={async (draft) => {
        await api.saveSchedule(draft, editor.target?.id, editor.target?.revision, editor.paused);
        setEditor(undefined); switchTab("我的计划"); await refresh(); notify("计划已保存");
      }} />}

    {selectedPlan && (() => {
      const status = planStatus(selectedPlan), blocked = resumeBlock(selectedPlan);
      const history = planRuns.runs;
      return <ScheduleDialog title="计划详情" hideTitle close={() => setDetail(undefined)} wide side>
        <div className="schedule-drawer-content schedule-plan-detail">
          <div className={"schedule-detail-hero " + status.kind}>
            <div className="schedule-detail-top">
              <span className={"schedule-state " + status.kind}>{status.label}</span>
              {selectedPlan.nextAt && <span className="schedule-detail-eta">{until(selectedPlan.nextAt, now)}</span>}
            </div>
            <h3>{selectedPlan.draft.name}</h3>
            <p className="schedule-detail-when">
              <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.1" /><path d="M8 4.6V8l2.5 1.6" /></svg>
              {scheduleFrequency(selectedPlan.draft)} {selectedPlan.draft.clock} · 北京时间
              <span>{selectedPlan.nextAt ? "下次 " + clock(selectedPlan.nextAt) : "暂无下次触发"}</span>
            </p>
          </div>
          {selectedPlan.reason && <p className={"schedule-detail-reason " + status.kind}>{selectedPlan.reason}</p>}
          {facts(selectedPlan.draft)}
          <section className="schedule-detail-section">
            <h4><span className="schedule-detail-mark" />它做什么</h4>
            <p className="schedule-detail-prompt">{selectedPlan.draft.prompt}</p>
          </section>
          <section className="schedule-detail-section">
            <h4><span className="schedule-detail-mark" />最近执行
              {planRuns.total > 0 && <small>共 {planRuns.total} 次</small>}</h4>
            {planRunsLoading ? <p className="schedule-detail-empty">正在读取执行记录…</p> :
              history.length ? <ul className="schedule-run-list">{history.slice(0, 6).map((row) =>
              <li className={"schedule-run-row " + row.status} key={row.id}>
                <span className="schedule-run-time">{clock(row.plannedAt)}</span>
                <span className={"schedule-state " + row.status}>{statuses[row.status]}</span>
                <span className="schedule-run-duration">{duration(row)}</span>
                <button type="button" className="schedule-link" onClick={() => openRun(row)}>查看</button>
              </li>)}</ul> : <p className="schedule-detail-empty">还没有执行记录，到点后会自动运行。</p>}
          </section>
          <footer className="schedule-actions">
            {selectedPlan.state !== "ended" ? (blocked ? <>
              <button type="button" onClick={() => clone(selectedPlan, false)}>另存为新计划</button>
              <button type="button" className="schedule-primary" onClick={() => blocked.kind === "count" ? increase(selectedPlan) : edit(selectedPlan)}>
                {blocked.kind === "count" ? "提高执行次数" : "编辑计划"}</button>
            </> : <>
              <button type="button" onClick={() => pause(selectedPlan)}>{selectedPlan.state === "paused" ? "启用计划" : "暂停计划"}</button>
              <button type="button" className="schedule-primary" onClick={() => edit(selectedPlan)}>编辑计划</button>
            </>) : <button type="button" className="schedule-primary" onClick={() => clone(selectedPlan, false)}>另存为新计划</button>}
          </footer>
        </div>
      </ScheduleDialog>;
    })()}
    {selectedRun && <ScheduleDialog title="执行详情" close={() => setDetail(undefined)} wide side>
      <div className="schedule-drawer-content schedule-run-detail">
        <div className={"schedule-detail-hero " + selectedRun.status}>
          <div className="schedule-detail-top">
            <span className={"schedule-state " + selectedRun.status}>{statuses[selectedRun.status]}</span>
            <span className="schedule-detail-eta">{triggers[selectedRun.trigger]} · {duration(selectedRun)}</span>
          </div>
          <h3>{selectedRun.name}</h3>
          <p className="schedule-detail-when">
            <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.1" /><path d="M8 4.6V8l2.5 1.6" /></svg>
            {clock(selectedRun.plannedAt)} · 北京时间
          </p>
        </div>
        <section className="schedule-detail-section">
          <h4><span className="schedule-detail-mark" />它做什么</h4>
          <p className="schedule-detail-prompt">{selectedRun.prompt}</p>
        </section>
        <section className="schedule-detail-section">
          <h4><span className="schedule-detail-mark" />{isFailed(selectedRun) ? "失败原因" : "产出"}</h4>
          <pre className="schedule-detail-output">{selectedRun.status === "discarded" ? "这份产出已放弃。" : selectedRun.result ??
            (selectedRun.session ? "可在结果会话查看完整记录。" : "暂无产出。")}</pre>
        </section>
        {selectedRun.runId && props.state.events.some((entry) => entry.run === selectedRun.runId) && <details>
          <summary>运行过程</summary><ol>{props.state.events.filter((entry) => entry.run === selectedRun.runId &&
            /^(run\.|tool\.finished|tool\.failed|artifact\.)/.test(entry.type)).slice(-20)
            .map((entry) => <li key={entry.seq}>{entry.text}</li>)}</ol></details>}
        {error && <InlineMessage tone="error">{error}</InlineMessage>}
        <footer className="schedule-actions">
          {selectedRun.session && selectedRun.status !== "discarded" && <button type="button" onClick={() => props.openSession(selectedRun.session!)}>打开结果会话</button>}
          {selectedRun.status === "review" && <>
            <button type="button" disabled={working} onClick={() => setDiscardRun(selectedRun)}>放弃产出</button>
            <button type="button" className="schedule-primary" disabled={working} onClick={() =>
              void act(() => api.reviewSchedule(selectedRun.id, true), "产出已确认")}>确认并归档</button>
          </>}
          {isFailed(selectedRun) && !selectedRun.deletedPlan &&
            <button type="button" disabled={working} className="schedule-primary" onClick={() => retry(selectedRun)}>重试这次执行</button>}
        </footer></div>
    </ScheduleDialog>}
    {manualConfirm && <ScheduleDialog title="立即执行一次？" close={() => setManualConfirm(undefined)} blocked={working}>
      <div className="schedule-drawer-content">
        <p>{manualRunNotice(manualConfirm)}</p>
        <footer className="schedule-actions"><button type="button" disabled={working} onClick={() => setManualConfirm(undefined)}>取消</button>
          <button type="button" className="schedule-primary" disabled={working} onClick={() => {
            const plan = manualConfirm; setManualConfirm(undefined); manual(plan);
          }}>立即执行</button></footer>
      </div>
    </ScheduleDialog>}
    {retryConfirm && <ScheduleDialog title="重试这次执行？" close={() => setRetryConfirm(undefined)} blocked={working}>
      <div className="schedule-drawer-content">
        <p>将按原计划重新执行一次，原失败记录会保留在列表中；重试不占用计划的执行次数。</p>
        <footer className="schedule-actions"><button type="button" disabled={working} onClick={() => setRetryConfirm(undefined)}>取消</button>
          <button type="button" className="schedule-primary" disabled={working} onClick={() => {
            const run = retryConfirm; setRetryConfirm(undefined); doRetry(run);
          }}>重试</button></footer>
      </div>
    </ScheduleDialog>}
    {discardRun && <ScheduleDialog title="放弃这份待确认产出？" close={() => setDiscardRun(undefined)} blocked={working}>
      <div className="schedule-drawer-content">
        <p>放弃后产出内容会清空并标记为已放弃，无法再确认或导出。</p>
        <footer className="schedule-actions"><button type="button" disabled={working} onClick={() => setDiscardRun(undefined)}>取消</button>
          <button type="button" className="schedule-danger" disabled={working} onClick={() => {
            const run = discardRun; setDiscardRun(undefined);
            void act(() => api.reviewSchedule(run.id, false), "产出已放弃");
          }}>放弃产出</button></footer>
      </div>
    </ScheduleDialog>}
    {pendingPlan && <ScheduleDialog title="待确认产出" close={() => setPendingPlan(undefined)} blocked={working}>
      <div className="schedule-drawer-content">
        <p>「{pendingPlan.draft.name}」的全部待确认产出：</p>
        {pendingLoading ? <p className="schedule-detail-empty">正在读取待确认产出…</p> :
          pendingRuns.length ? <ul className="schedule-run-list">{pendingRuns.map((run) =>
            <li className={"schedule-run-row " + run.status} key={run.id}>
              <span className="schedule-run-time">{clock(run.plannedAt)}</span>
              <span className={"schedule-state " + run.status}>{statuses[run.status]}</span>
              <span className="schedule-run-duration">{triggers[run.trigger]}</span>
              <button type="button" className="schedule-link" onClick={() => openRun(run)}>查看并确认</button>
            </li>)}</ul> :
          <p className="schedule-detail-empty">这个计划没有待确认产出了。</p>}
        <footer className="schedule-actions"><button type="button" onClick={() => setPendingPlan(undefined)}>关闭</button></footer>
      </div>
    </ScheduleDialog>}
    {deleting && <ScheduleDialog title={"删除「" + deleting.draft.name + "」？"} close={() => setDeleting(undefined)} blocked={working}>
      <div className="schedule-drawer-content"><p>删除后计划会停止，执行记录和已确认的产出仍可查阅。</p>
        <label className="schedule-option-check schedule-delete-option">
          <input type="checkbox" checked={discard} onChange={(event) => setDiscard(event.target.checked)} />
          <span>同时放弃{deletingPending > 0 ? " " + deletingPending + " 份" : ""}还没确认的产出
            <small>勾选后这些产出的内容会被清空，无法再确认或导出；不勾选则保留在执行记录中，仍可确认归档。</small>
          </span>
        </label>
        {error && <InlineMessage tone="error">{error}</InlineMessage>}
        <footer className="schedule-actions"><button type="button" onClick={() => setDeleting(undefined)}>取消</button>
          <button type="button" className="schedule-danger" disabled={working} onClick={() => void act(async () => {
            await api.removeSchedule(deleting.id, discard); setDeleting(undefined);
          }, "计划已删除")}>删除计划</button></footer></div>
    </ScheduleDialog>}
    {ending && <ScheduleDialog title={"结束「" + ending.draft.name + "」？"} close={() => setEnding(undefined)} blocked={working}>
      <div className="schedule-drawer-content">
        <p>结束后计划不再按时间执行，排队中的执行会取消，正在执行的一次会停止；已有的执行记录和产出仍可查阅。</p>
        <p className="schedule-note">已结束的计划不能恢复或编辑，如需继续使用，可在「更多」中另存为新计划。</p>
        {error && <InlineMessage tone="error">{error}</InlineMessage>}
        <footer className="schedule-actions"><button type="button" disabled={working} onClick={() => setEnding(undefined)}>取消</button>
          <button type="button" className="schedule-primary" disabled={working} onClick={() => void act(async () => {
            await api.endSchedule(ending.id); setEnding(undefined);
          }, "计划已结束")}>结束计划</button></footer></div>
    </ScheduleDialog>}
    {settings && <ScheduleDialog title="默认运行设置" close={() => setSettings(undefined)} blocked={working}>
      <div className="schedule-drawer-content"><p className="schedule-note">以下为默认设置，应用于未自定义的计划。</p>
        <RunOptions value={settings} change={setSettings} />
        <p className="schedule-note">同一计划有三份待确认产出或连续失败三次后自动暂停。</p>
        {error && <InlineMessage tone="error">{error}</InlineMessage>}
        <footer className="schedule-actions"><button type="button" onClick={() => setSettings(undefined)}>取消</button>
          <button type="button" className="schedule-primary" disabled={working} onClick={() => void act(async () => {
            await api.scheduleDefaults(settings); setSettings(undefined);
          }, "运行设置已保存")}>保存设置</button></footer></div>
    </ScheduleDialog>}
  </section>;
}
