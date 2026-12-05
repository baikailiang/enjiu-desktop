import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Entry, Run } from "../../packages/contracts";
import type { MediaPreviewRequest, MediaStatus } from "../../packages/contracts/media";
import { teamEventTypes } from "../../packages/contracts/team";
import type { CapabilityAssessment } from "../../packages/custom-experts/review";
import { isLive, projectTurn } from "./task-timeline";
import { ReplyMarkdown } from "./reply-markdown";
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
  exportReport: (id: string) => void;
  errorText: (message: string) => string;
  revise?: () => void;
};
function Interaction({ event, closed, run, drafts, answer, errorText }: Pick<TurnProps, "run"|"drafts"|"answer"|"errorText"> &
  { event: Entry; closed?: Entry }) {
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
  const interactive = event.type !== "expert.scope";
  const open = interactive && isLive(run.status) && run.status !== "cancelling" && !closed;
  const report = approval && /^保存(Word 报告|Markdown 报告|PDF 报告|PowerPoint 演示文稿)？/.exec(event.text);
  const title = report ? "生成这份 " + report[1] + "？" : scope ? "核对本次可执行范围"
    : typeof info.question === "string" ? info.question : event.text.split("\n")[0];
  const preview = approval ? event.text.slice(event.text.indexOf("\n") < 0 ? event.text.length : event.text.indexOf("\n")).trim() : "";
  const receipt = closed?.text || (run.status === "interrupted" ? "运行中断，未确认" : "交互已结束");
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
  const showBody = open || !interactive || expanded;
  return <section className={"task-card" + (open ? " awaiting" : "")} data-interaction-id={event.ref}
    data-awaiting={open || undefined} aria-label={kind} tabIndex={-1}>
    <div className="task-card-head"><span className="task-mark" aria-hidden="true">{scope ? "≡" : approval ? "◇" : "?"}</span>
      <span>{kind}</span><StatusBadge tone={open ? "success" : "info"} className="task-badge">{open ? "待你处理" : interactive ? receipt.split(" · ")[0] : "评估结果"}</StatusBadge></div>
    <h3>{title}</h3>
    {!open && interactive && <button type="button" className="receipt-toggle" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{receipt} {expanded ? "⌃" : "⌄"}</button>}
    {showBody && <>
      {approval && <>{report && <p>生成后可在本次任务中另存为文件。</p>}
        {preview && (open && !report && run.approvalMode ? <pre>{preview}</pre>
          : <details><summary>{report ? /^(PDF|PowerPoint)/.test(report[1]) ? "预览内容提纲" : "预览报告内容" : "查看操作详情"}</summary><pre>{preview}</pre></details>)}</>}
      {!scope && !approval && !options.length && event.text.includes("\n") && <p>{event.text.slice(event.text.indexOf("\n") + 1)}</p>}
      {scope && <><dl className="scope-lines">{scopeRows.map((row, index) => <div key={index}>
        <dt><span data-level={row.status}>{{supported:"可完成", conditional:"需要条件", unsupported:"暂不支持"}[row.status]}</span>{row.requirement}</dt>
        <dd>{row.detail}</dd></div>)}</dl>
        {Array.isArray(info.prerequisites) && info.prerequisites.length > 0 && info.coverage !== "blocked" &&
          <details><summary>开工条件</summary><ul>{info.prerequisites.filter((v: unknown) => typeof v === "string").map((v: string) => <li key={v}>{v}</li>)}</ul></details>}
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
      {sending && open && <StatusText tone="info">正在提交…</StatusText>}
      {error && open && <InlineMessage tone="error">{error}</InlineMessage>}
    </>}
  </section>;
}
export function DraftConfirmation({
  name, skill, busy, confirm, defer,
}: {
  name: string;
  skill: boolean;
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
      <div className="task-actions task-confirmation-actions">
        <button type="button" className="primary" disabled={busy} onClick={confirm}>确认{action}</button>
        <button type="button" disabled={busy} onClick={continueEditing}>继续修改</button>
      </div>
    </section>
  );
}

export function TaskTurn(props: TurnProps) {
  const { run, events, errorText } = props;
  const turn = useMemo(() => projectTurn(run, events), [run, events]);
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
      if (e.type.startsWith("interaction.") || e.type === "expert.scope")
        return <Interaction key={e.seq} event={e} closed={turn.closed.get(e.ref)} {...props}/>;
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
    {turn.liveStatus && <StatusText className="task-execution-status" tone="muted">{turn.liveStatus}</StatusText>}
    {turn.final && <div className="turn-result" data-unread-run={run.status === "completed" && run.unread ? run.id : undefined}>
      <ReplyMarkdown text={turn.final} openLink={props.openLink} />
    </div>}
    {!turn.final && run.status === "completed" && run.unread &&
      <div className="turn-result" data-unread-run={run.id} aria-hidden="true" />}
    {!isLive(run.status) && run.status !== "completed" && <StatusText tone={run.status === "failed" ? "danger" : "warning"} className="task-status">
      {run.status === "failed" ? "任务失败" : run.status === "interrupted" ? "待重试" : "任务已停止"}{run.result && " · " + errorText(run.result)}
      {props.revise && <button className="task-revise" onClick={props.revise}>修改后重试</button>}</StatusText>}
    {turn.artifacts.map(e => {
      const state = props.artifactStates?.[e.ref];
      return <div className="task-output" key={e.seq}>
      <span className="task-mark" aria-hidden="true">▤</span><div><strong>{e.detail || e.text}</strong>
      <StatusText as="span" className="task-output-state" tone={state?.state === "failed" ? "danger" : "muted"}>{state?.message || (state?.state === "review" ? "定时产出尚未批准" : state?.state === "pending" ? "正在保存…" : state?.state === "saved" ? "已保存" : e.detail ? e.text : "任务产物")}</StatusText></div>
      {props.fileAction && state?.state === "failed" && <button onClick={()=>props.fileAction!(e.ref,"retry")}>重试保存</button>}
      {props.fileAction && state?.state === "saved" && <><button onClick={()=>props.fileAction!(e.ref,"open")}>打开文件</button>
      <button onClick={()=>props.fileAction!(e.ref,"reveal")}>所在文件夹</button></>}
      {props.referenceArtifact && state?.state === "saved" && e.text !== "PowerPoint 演示文稿" &&
        <button onClick={() => props.referenceArtifact?.(e.ref, e.detail || e.text, e.at ?? undefined)}>引用到输入框</button>}
      <button disabled={state?.state === "review" || state?.state === "pending"} onClick={() => props.exportReport(e.ref)}>另存为</button></div>})}
  </>;
}
