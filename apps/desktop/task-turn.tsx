import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { skillActionLanguage, skillActionLanguageLabels, type Entry, type Run } from "../../packages/contracts";
import type { PendingItem } from "../../packages/contracts/pending";
import type { MediaPreviewRequest, MediaStatus } from "../../packages/contracts/media";
import { teamEventTypes } from "../../packages/contracts/team";
import type { CapabilityAssessment } from "../../packages/custom-experts/review";
import { isLive, projectTurn } from "./task-timeline";
import { ReplyMarkdown } from "./reply-markdown";
import { normalizeReportBody, reportHeading, reportTitleDetail } from "../../packages/agent-engine/report-spec";
import "./task-turn.css";
import { InlineMessage, StatusBadge, StatusText } from "./feedback";

function record(text: string) {
  try { return JSON.parse(text) ?? {}; } catch { return {}; }
}
type Answer = { choice: string; text: string };
type TurnProps = {
  run: Run; events: Entry[]; drafts: Map<string, Answer>;
  answer: (run: string, id: string, value: string) => Promise<void>;
  openLink: (url: string) => void;
  openMedia?: (request: MediaPreviewRequest) => void;
  artifactStates?: import("../../packages/contracts").Snapshot["artifactStates"];
  fileAction?: (id:string,action:"open"|"reveal"|"retry")=>void;
  referenceArtifact?: (id: string, title: string, at?: number) => void;
  openArtifactPreview?: (id: string, title: string) => void;
  openScheduleDraft?: (id: string) => void;
  openSchedulePlan?: (id: string, projectId?: string) => void;
  exportReport: (id: string) => void;
  errorText: (message: string) => string;
  revise?: () => void;
  /** 当前交互对应的待处理事项；用于显示截止时间与超时后的继续入口。 */
  pendingById?: Map<string, PendingItem>;
  resumePending?: (id: string, supplement: string) => Promise<void>;
  retryBatch?: (id: string) => Promise<void>;
};
const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });

/** 超时或中断后的继续入口：追问补一轮，批量文件审批重新预览。 */
function PendingRecovery(props: {
  item: PendingItem;
  resumePending: (id: string, supplement: string) => Promise<void>;
  retryBatch: (id: string) => Promise<void>;
  errorText: (message: string) => string;
}) {
  const { item, resumePending, retryBatch, errorText } = props;
  const [text, setText] = useState("");
  const [form, setForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  if (item.state !== "timed-out" && item.state !== "interrupted") return null;
  if (item.recover === "none") return null;
  async function run(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError("");
    try { await action(); }
    catch (e) { locked.current = false; setBusy(false); setError(errorText(String(e))); }
  }
  if (item.recover === "repreview")
    return <div className="task-recovery">
      <p className="task-recovery-note">审批已超时，原审批已失效。重新预览会再次核对目录、文件和权限，确认后才执行。</p>
      <div className="task-actions"><button type="button" className="primary" disabled={busy}
        onClick={() => void run(() => retryBatch(item.id))}>{busy ? "正在重新预览…" : "重新预览并确认"}</button></div>
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
    </div>;
  if (!form)
    return <div className="task-recovery">
      <div className="task-actions"><button type="button" className="primary"
        onClick={() => setForm(true)}>补充后继续</button></div>
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
    </div>;
  return <form className="task-recovery" onSubmit={event => {
    event.preventDefault();
    void run(() => resumePending(item.id, text));
  }}>
    <label className="task-free">补充说明
      <textarea rows={2} maxLength={8000} value={text} disabled={busy}
        placeholder="补充缺少的信息，或说明希望如何继续；留空则按原问题继续"
        onChange={event => setText(event.target.value)} />
    </label>
    <div className="task-actions">
      <button type="submit" className="primary" disabled={busy}>{busy ? "正在继续…" : "补充后继续"}</button>
      <button type="button" disabled={busy} onClick={() => setForm(false)}>取消</button>
    </div>
    {error && <InlineMessage tone="error">{error}</InlineMessage>}
  </form>;
}

function Interaction({ event, closed, run, drafts, answer, errorText, openLink, pending, resumePending, retryBatch }: Pick<TurnProps, "run"|"drafts"|"answer"|"errorText"|"openLink"|"resumePending"|"retryBatch"> &
  { event: Entry; closed?: Entry; pending?: PendingItem }) {
  const key = run.id + "/" + event.ref;
  const [input, setInput] = useState<Answer>(() => drafts.get(key) ?? { choice: "", text: "" });
  const [sending, setSending] = useState(false), [error, setError] = useState("");
  const locked = useRef(false);
  const approval = event.type === "interaction.approval";
  const scope = event.type.endsWith("scope");
  const info = useMemo(() => scope || event.type.endsWith("options") ? record(event.text) : {}, [event, scope]);
  const options: string[] = Array.isArray(info.options) ? info.options.filter((v: unknown) => typeof v === "string") : [];
  const scopeRows: CapabilityAssessment[] = Array.isArray(info.assessment)
    ? info.assessment.filter((v: CapabilityAssessment) => v && typeof v.requirement === "string" && typeof v.detail === "string") : [];
  const prerequisites: string[] = Array.isArray(info.prerequisites) && info.coverage !== "blocked"
    ? info.prerequisites.filter((value: unknown): value is string => typeof value === "string" && Boolean(value.trim())) : [];
  const interactive = event.type !== "expert.scope";
  const open = interactive && isLive(run.status) && run.status !== "cancelling" && !closed;
  const report = approval && /^保存(Word 报告|Markdown 报告|PDF 报告|PowerPoint 演示文稿)？/.exec(event.text);
  const preview = approval ? event.text.slice(event.text.indexOf("\n") < 0 ? event.text.length : event.text.indexOf("\n")).trim() : "";
  const textReport = Boolean(report && /^(Word|Markdown)/.test(report[1]));
  const reportPreview = useMemo(() => {
    if (!textReport || !preview) return;
    try { return normalizeReportBody(preview); } catch { return undefined; }
  }, [textReport, preview]);
  const confirmedTitle = event.detail?.startsWith(reportTitleDetail) ? event.detail.slice(reportTitleDetail.length) : undefined;
  const reportTitle = textReport && (confirmedTitle || (reportPreview && reportHeading(reportPreview)));
  const title = reportTitle ? `生成「${reportTitle}」？` : report ? "生成这份 " + report[1] + "？" : scope ? "核对本次可执行范围"
    : typeof info.question === "string" ? info.question : event.text.split("\n")[0];
  const receipt = closed?.text || (run.status === "interrupted" ? "运行中断，未确认" : "交互已结束");
  const [receiptStatus, ...receiptParts] = receipt.split(" · ");
  const receiptDetail = receiptParts.join(" · ").trim();
  const questionDetail = !scope && !approval && !options.length && event.text.includes("\n")
    ? event.text.slice(event.text.indexOf("\n") + 1).trim() : "";
  const detailLabel = report ? /^(PDF|PowerPoint)/.test(report[1]) ? "预览内容提纲" : "预览报告内容" : "查看详情";
  const collapseLabel = report ? "收起预览" : "收起详情";
  const hasDetails = Boolean(preview || questionDetail || receiptDetail || scopeRows.length || prerequisites.length ||
    (scope && info.coverage === "blocked"));
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { if (!open) drafts.delete(key); }, [open, drafts, key]);
  function change(next: Answer) { drafts.set(key, next); setInput(next); }
  async function send(value: string) {
    if (!open || locked.current || !value.trim()) return;
    locked.current = true; setSending(true); setError("");
    try { await answer(run.id, event.ref, value); }
    catch (e) { locked.current = false; setSending(false); setError(errorText(String(e))); }
  }
  const kind = scope ? "能力核对" : approval ? "操作审批" : "补充信息";
  const status = open ? sending ? "正在提交…" : "待你处理" : interactive ? receiptStatus : "评估结果";
  const showBody = open || !interactive || expanded;
  const previewContent = textReport ? reportPreview
    ? <ReplyMarkdown text={reportPreview} openLink={openLink} />
    : <InlineMessage tone="warning">这份报告的正文格式无法预览。</InlineMessage>
    : <pre>{preview}</pre>;
  return <section className={"task-card" + (open ? " awaiting" : "")} data-interaction-id={event.ref}
    data-awaiting={open || undefined} aria-label={kind} tabIndex={-1}>
    <div className="task-card-head"><span className="task-mark" aria-hidden="true">{scope ? "≡" : approval ? "◇" : "?"}</span>
      <span>{kind}</span><StatusBadge tone={open && !sending ? "success" : "info"} className="task-badge">{status}</StatusBadge></div>
    <h3>{title}</h3>
    {open && pending && <p className="task-deadline">
      截止 {clock.format(pending.expiresAt)} · {approval ? "审批等待约 110 秒" : "最长等待 15 分钟"}
    </p>}
    {!open && pending && resumePending && retryBatch &&
      <PendingRecovery item={pending} resumePending={resumePending} retryBatch={retryBatch} errorText={errorText} />}
    {!open && interactive && hasDetails && <button type="button" className="receipt-toggle" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>
      {expanded ? collapseLabel : detailLabel} <span aria-hidden="true">{expanded ? "⌃" : "⌄"}</span>
    </button>}
    {showBody && <>
      {open && report && <p>生成后可在本次任务中另存为文件。</p>}
      {preview && (open && (report || !run.approvalMode)
        ? <details><summary>{report ? detailLabel : "查看操作详情"}</summary>{previewContent}</details>
        : previewContent)}
      {questionDetail && <p>{questionDetail}</p>}
      {!open && receiptDetail && <p>
        {receiptStatus === "已回答" && <strong>你的回答　</strong>}{receiptDetail}
      </p>}
      {scope && <><dl className="scope-lines">{scopeRows.map((row, index) => <div key={index}>
        <dt><span data-level={row.status}>{{supported:"可完成", conditional:"需要条件", unsupported:"暂不支持"}[row.status]}</span>{row.requirement}</dt>
        <dd>{row.detail}</dd></div>)}</dl>
        {prerequisites.length > 0 &&
          <details><summary>开工条件</summary><ul>{prerequisites.map(value => <li key={value}>{value}</li>)}</ul></details>}
        {info.coverage === "blocked" && <p>当前能力无法完成这些要求，请在对话中调整需求。</p>}</>}
      {open && <fieldset disabled={sending} className="task-decisions">
        {approval || scope ? <div className="task-actions">
          <button className="primary" onClick={() => void send(scope ? "approve-scope" : "allow")}>
            {scope ? "按可行范围继续" : report ? "允许本次生成" : "允许本次操作"}</button>
          {approval && event.detail === "session-approval" &&
            <button type="button" onClick={() => void send("allow-session")}>本会话允许此对象</button>}
          <button onClick={() => void send(scope ? "revise-scope" : "deny")}>{scope ? "调整需求" : "拒绝"}</button></div>
          : <form onSubmit={e => { e.preventDefault(); void send(input.choice || (options.length ? "text:" : "") + input.text.trim()); }}>
            {options.map((opt, i) => <label key={i} className="task-option">
              <span>{opt}</span><input type="radio" name={key} checked={input.choice === "option:" + i}
                onChange={() => change({choice:"option:" + i, text:""})}/></label>)}
            <label className="task-free">{options.length ? "或填写自己的回答" : "你的回答"}
              <textarea rows={2} maxLength={options.length ? 7995 : 8000} value={input.text}
                onChange={e => change({choice:"", text:e.target.value})}/></label>
            <button className="primary" disabled={!input.choice && !input.text.trim()}>提交回答</button>
          </form>}
      </fieldset>}
      {error && open && <InlineMessage tone="error">{error}</InlineMessage>}
    </>}
  </section>;
}
export function DraftConfirmation({
  name, skill, actions = [], busy, confirm, defer,
}: {
  name: string;
  skill: boolean;
  actions?: import("../../packages/contracts").SkillAction[];
  busy: boolean;
  confirm: () => void;
  defer: () => void;
}) {
  const title = useId();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  const action = skill ? "安装" : "启用";

  function continueEditing() {
    setDismissed(true);
    defer();
  }

  return (
    <section className="task-card awaiting task-confirmation" role="dialog" aria-modal="false"
      aria-labelledby={title} onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) continueEditing();
      }}>
      <div className="task-card-head">
        <span className="task-mark" aria-hidden="true">◇</span>
        <span>等待确认</span>
      </div>
      <h3 id={title}>{action}{skill ? "技能" : "专家"}「{name}」？</h3>
      <p>确认后可在「{skill ? "我的技能" : "我的专家"}」中使用。</p>
      {actions.length > 0 && <details>
        <summary>查看脚本动作 · {actions.length} 项</summary>
        {actions.map((item, index) => <section key={item.id + ":" + index}>
          <h4>{item.id}</h4>
          <p>{item.description}</p>
          <p>输入 · {item.input}</p>
          <p>输出 · {item.output}</p>
          <details><summary>{skillActionLanguageLabels[skillActionLanguage(item)]} 源码及 {item.cases.length} 项测试样例</summary>
            <pre>{item.script}</pre>
            <pre>{JSON.stringify(item.cases, null, 2)}</pre>
          </details>
        </section>)}
      </details>}
      <div className="task-actions task-confirmation-actions">
        <button type="button" className="primary" disabled={busy} onClick={confirm}>确认{action}</button>
        <button type="button" disabled={busy} onClick={continueEditing}>继续修改</button>
      </div>
    </section>
  );
}

const scheduleTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short",
});
const workDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" });

function WorkCard({ event, events, openArtifactPreview, openScheduleDraft, openSchedulePlan }: {
  event: Entry; events: Entry[];
} & Pick<TurnProps, "openArtifactPreview" | "openScheduleDraft" | "openSchedulePlan">) {
  if (event.type === "schedule.draft") {
    const saved = events.find(entry => entry.type === "schedule.draft-saved" && entry.ref === event.ref);
    const value = record(saved?.text ?? event.text);
    const scope = [value.project, value.folder, ...(Array.isArray(value.files) ? value.files : [])].filter(Boolean);
    return <section className="task-card" aria-label="定时计划">
      <div className="task-card-head">{saved ? "定时计划" : "定时计划草稿"}</div>
      <h3>{value.name}</h3>
      <p>{value.prompt}</p>
      <dl className="scope-lines">
        <div><dt>执行时间</dt><dd>{value.frequency} {value.clock} · 北京时间</dd></div>
        <div><dt>下次执行</dt><dd>{value.nextAt ? scheduleTime.format(value.nextAt) : "待确认执行时间"}</dd></div>
        <div><dt>资料范围</dt><dd>{scope.join("、") || "请在编辑时确认"}</dd></div>
        <div><dt>结果去向</dt><dd>{value.project ? "项目成果 · " + value.project : "本地任务成果"}{value.confirmOutput ? " · 待审核" : ""}</dd></div>
      </dl>
      {!saved && Array.isArray(value.notes) && value.notes.map((note: string) => <p key={note}>{note}</p>)}
      <div className="task-actions">
        {saved ? <button type="button" onClick={() => openSchedulePlan?.(value.planId, saved.detail ?? undefined)}>查看计划</button>
          : <button type="button" className="primary" onClick={() => openScheduleDraft?.(event.ref)}>编辑并确认</button>}
      </div>
    </section>;
  }
  const value = record(event.text);
  if (event.type === "work.search") {
    const hits = Array.isArray(value.hits) ? value.hits as import("../../packages/agent-engine/work-tools").WorkHit[] : [];
    return <section className="task-card" aria-label="查找结果">
      <h3>查找结果 · {value.total ?? hits.length} 项{value.page > 1 ? " · 第 " + value.page + " 页" : ""}</h3>
      {!hits.length ? <p>没有找到符合条件的资料。</p> : <ul className="task-work-rows">{hits.map(hit => {
        const label = { materials: "当前资料", library: "资料库", history: "历史成果", team: "团队资料" }[hit.source];
        return <li key={hit.ref}>
          {hit.source === "history" && openArtifactPreview ? <button type="button"
            onClick={() => openArtifactPreview(hit.ref.slice("artifact:".length), hit.name)}>{hit.name}</button> : <strong>{hit.name}</strong>}
          <p>{[label, hit.context, hit.at ? workDate.format(hit.at) : ""].filter(Boolean).join(" · ")}</p>
          {hit.snippet && <p>{hit.snippet}</p>}
        </li>;
      })}</ul>}
    </section>;
  }
  const operations = Array.isArray(value.operations) ? value.operations as Array<{
    kind: "mkdir" | "rename" | "copy" | "move"; from?: string; to: string;
    status: "ready" | "done" | "undone" | "conflict" | "failed" | "running"; reason?: string; canUndo?: boolean;
  }> : [];
  return <section className="task-card" aria-label="批量文件整理">
    <h3>{event.type === "file.batch-preview" ? "文件操作预览" : "文件整理结果"}</h3>
    {value.interrupted && <p>批次执行中断。请核对已处理的文件，再预览剩余操作。</p>}
    <ul className="task-work-rows">{operations.map((item, index) => <li key={index}>
      <strong>{{ mkdir: "新建文件夹", rename: "改名", copy: "复制", move: "移动" }[item.kind]} · {item.from ? item.from + " → " : ""}{item.to}</strong>
      <p>{{ ready: "待确认", done: "已完成", undone: "已撤销", conflict: "将跳过", failed: "失败", running: "执行中断，需核对" }[item.status]}
        {item.reason ? " · " + item.reason : item.canUndo ? " · 可在对话中要求撤销" : ""}</p>
    </li>)}</ul>
  </section>;
}

export function TaskTurn(props: TurnProps) {
  const { run, events, errorText } = props;
  const turn = useMemo(() => projectTurn(run, events), [run, events]);
  // 产物操作菜单：同一时间只展开一个。用 fixed + 视口坐标，避免被滚动容器裁剪
  const [menu, setMenu] = useState<{ seq: number; left: number; top: number; up: boolean }>();
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(undefined);
    document.addEventListener("click", close);
    // 滚动或改变窗口大小时位置会失效，直接收起
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [menu]);
  const team = new Map<string, string>();
  const media = new Map<string, MediaStatus>();
  for (const event of events) {
    if (event.type === "media.status") {
      const status = record(event.text) as MediaStatus;
      if (typeof status.name === "string") media.set(event.ref, status);
    }
    if (event.type === teamEventTypes[0] || event.type === teamEventTypes[1])
      team.set(`${event.type}:${event.ref}`, event.text);
  }
  return <>
    {run.taskReference && <span className="task-reference-used">
      本轮引用 {run.taskReference.title} · {run.taskReference.taskTitle}
      {run.taskReference.projectName ? ` · ${run.taskReference.projectName}` : ""}
    </span>}
    {media.size > 0 && <div className="task-media-progress" aria-label="媒体附件">
      {[...media].map(([id, item]) => <div className="task-media-progress-row" key={id}>
        {item.state === "ready" && props.openMedia ?
          <button type="button" title="预览原文件" onClick={() => props.openMedia?.({ runId: run.id, mediaId: id })}>{item.name}</button> :
          <strong>{item.name}</strong>}
        {isLive(run.status) && ["uploading", "processing"].includes(item.state) &&
          <progress value={item.progress} max={100} aria-label={item.message} />}
        <StatusText tone={item.state === "failed" ? "danger" : "muted"}>
          {isLive(run.status) || ["ready", "failed"].includes(item.state) ? item.message : "解析未完成"}
        </StatusText>
      </div>)}
    </div>}
    {team.size > 0 && <details className="task-team-progress" open={isLive(run.status)}>
      <summary>本地团队进度</summary>
      <ul>{[...team].map(([key, text]) => <li key={key}>{text}</li>)}</ul>
    </details>}
    {turn.timeline.map(({ kind, event: e }) => {
      if (kind === "progress") return <div className="task-progress" key={e.seq}>
        <ReplyMarkdown text={e.text} openLink={props.openLink} />
      </div>;
      if (["schedule.draft", "work.search", "file.batch-preview", "file.batch-result"].includes(e.type))
        return <WorkCard key={e.seq} event={e} {...props} />;
      if (e.type.startsWith("interaction.") || e.type === "expert.scope")
        return <Interaction key={e.seq} event={e} closed={turn.closed.get(e.ref)} {...props}
          pending={props.pendingById?.get(e.ref)} />;
      if (e.type === "citation.added") {
        const c = record(e.text);
        if (typeof c.mediaId === "string") return <details key={e.seq} className="task-media-citation">
          <summary>引用 · {String(c.title ?? "")}{c.range ? " · " + c.range : ""}
            {props.openMedia && <button type="button" onClick={event => {
              event.stopPropagation();
              props.openMedia?.({ runId: run.id, mediaId: c.mediaId, startMs: typeof c.startMs === "number" ? c.startMs : undefined });
            }}>{c.range ? "跳转播放" : "查看原图"}</button>}
          </summary><p>{String(c.snippet ?? "")}</p>
        </details>;
        return <details key={e.seq}><summary>引用 · {String(c.title ?? "来源")}</summary><p>{String(c.snippet ?? "")}</p>
          <small>{e.ref} · {String(c.document ?? "")}</small></details>;
      }
      return <p className="message" key={e.seq}>{e.text}</p>;
    })}
    {run.status === "running" && run.liveText?.trim() && <div className="task-progress" data-live-answer>
      <ReplyMarkdown text={run.liveText} openLink={props.openLink} />
    </div>}
    {turn.liveStatus && <StatusText className="task-execution-status" tone="muted">{turn.liveStatus}</StatusText>}
    {turn.final && <div className="turn-result" data-unread-run={run.status === "completed" && run.unread ? run.id : undefined}>
      <ReplyMarkdown text={turn.final} openLink={props.openLink} artifactLink={reference => {
        if (!props.openArtifactPreview) return;
        const id = /^artifact:([a-f0-9-]+)$/i.exec(reference)?.[1];
        const artifact = turn.artifacts.find(item => {
          const state = props.artifactStates?.[item.ref];
          return state?.state === "saved" && (id === item.ref || reference === state.name);
        });
        return artifact && (() => props.openArtifactPreview?.(artifact.ref, props.artifactStates?.[artifact.ref]?.title || artifact.detail || artifact.text));
      }} />
    </div>}
    {!turn.final && run.status === "completed" && run.unread &&
      <div className="turn-result" data-unread-run={run.id} aria-hidden="true" />}
    {!isLive(run.status) && run.status !== "completed" && <StatusText tone={run.status === "failed" ? "danger" : "warning"} className="task-status">
      {run.status === "failed" ? "任务失败" : run.status === "interrupted" ? "待重试" : "任务已停止"}{run.result && " · " + errorText(run.result)}
      {props.revise && <button className="task-revise" onClick={props.revise}>修改后重试</button>}</StatusText>}
    {turn.artifacts.map(e => {
      const state = props.artifactStates?.[e.ref];
      const title = state?.title || e.detail || e.text;
      const saved = state?.state === "saved";
      const openMenu = menu?.seq === e.seq;
      const revision = events.find(event => event.type === "artifact.revision" && event.ref === e.ref);
      return <div className="task-output" key={e.seq}>
      <span className="task-mark" aria-hidden="true">▤</span><div className="task-output-main">
      {props.openArtifactPreview && saved
        ? <button type="button" className="task-output-name" title={"预览 " + title}
            onClick={() => props.openArtifactPreview?.(e.ref, title)}>{title}</button>
        : <strong>{title}</strong>}
      {/* 已保存不再展示；进行中、失败、待批准等状态照旧显示 */}
      {!saved && <StatusText as="span" className="task-output-state" tone={state?.state === "failed" ? "danger" : "muted"}>{state?.message || (state?.state === "review" ? "定时产出尚未批准" : state?.state === "pending" ? "正在保存…" : e.detail ? e.text : "任务产物")}</StatusText>}</div>
      <div className="task-output-more" onClick={event => event.stopPropagation()}>
        <button type="button" className="task-output-more-btn" aria-label="更多操作" title="更多操作"
          aria-haspopup="menu" aria-expanded={openMenu}
          onClick={(event) => {
            event.stopPropagation();
            if (openMenu) { setMenu(undefined); return; }
            const rect = event.currentTarget.getBoundingClientRect();
            const width = 184;
            const height = 176;
            // 靠近视口底部时向上展开，避免最后一条记录的菜单被遮住
            const up = rect.bottom + 8 + height > window.innerHeight;
            setMenu({
              seq: e.seq,
              left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
              top: up ? rect.top - 8 : rect.bottom + 8,
              up,
            });
          }}>⋯</button>
      </div>
      {openMenu && menu && createPortal(<div className="task-output-menu" role="menu" aria-label="产物操作"
        style={{ position: "fixed", left: menu.left, ...(menu.up ? { bottom: window.innerHeight - menu.top } : { top: menu.top }) }}
        onClick={event => event.stopPropagation()}>
        {props.fileAction && state?.state === "failed" &&
          <button type="button" role="menuitem" onClick={() => { setMenu(undefined); props.fileAction!(e.ref, "retry"); }}>重试保存</button>}
        {revision && props.openArtifactPreview && <button type="button" role="menuitem" onClick={() => {
          setMenu(undefined); props.openArtifactPreview?.(revision.text, "原版本");
        }}>预览原版本</button>}
        {props.fileAction && saved && <>
          <button type="button" role="menuitem" onClick={() => { setMenu(undefined); props.fileAction!(e.ref, "open"); }}>打开文件</button>
          <button type="button" role="menuitem" onClick={() => { setMenu(undefined); props.fileAction!(e.ref, "reveal"); }}>打开所在文件夹</button>
        </>}
        {props.referenceArtifact && saved && e.text !== "PowerPoint 演示文稿" &&
          <button type="button" role="menuitem" onClick={() => { setMenu(undefined); props.referenceArtifact?.(e.ref, title, e.at ?? undefined); }}>引用到输入框</button>}
        <button type="button" role="menuitem" disabled={state?.state === "review" || state?.state === "pending"}
          onClick={() => { setMenu(undefined); props.exportReport(e.ref); }}>另存为</button>
      </div>, document.body)}
      </div>; })}
  </>;
}
