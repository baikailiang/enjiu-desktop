import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Entry, Run } from "../../packages/contracts";
import type { CapabilityAssessment } from "../../packages/custom-experts/review";
import { isLive, projectTurn } from "./task-timeline";
import "./task-turn.css";

function record(text: string) {
  try { return JSON.parse(text) ?? {}; } catch { return {}; }
}
type Answer = { choice: string; text: string };
type TurnProps = {
  run: Run; events: Entry[]; drafts: Map<string, Answer>;
  answer: (run: string, id: string, value: string) => Promise<void>;
  artifactStates?: import("../../packages/contracts").Snapshot["artifactStates"];
  fileAction?: (id:string,action:"open"|"reveal"|"retry")=>void;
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
  const report = approval && /^保存(Word 报告|Markdown 报告)？/.exec(event.text);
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
      <span>{kind}</span><span className="task-badge" role="status">{open ? "待你处理" : interactive ? receipt.split(" · ")[0] : "评估结果"}</span></div>
    <h3>{title}</h3>
    {!open && interactive && <button type="button" className="receipt-toggle" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{receipt} {expanded ? "⌃" : "⌄"}</button>}
    {showBody && <>
      {approval && <>{report && <p>生成后可在本次任务中另存为文件。</p>}
        {preview && <details><summary>{report ? "预览报告内容" : "查看操作详情"}</summary><pre>{preview}</pre></details>}</>}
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
      {sending && open && <p role="status">正在提交…</p>}
      {error && open && <p role="alert">{error}</p>}
    </>}
  </section>;
}
function Elapsed({ start, duration }: { start?: number; duration?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!start || duration !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [start, duration]);
  if (!start) return null;
  const seconds = Math.max(0, Math.floor((duration ?? now - start) / 1000));
  return <small>{seconds < 60 ? seconds + " 秒" : Math.floor(seconds / 60) + " 分 " + seconds % 60 + " 秒"}</small>;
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
  const [expanded, setExpanded] = useState(false), [limit, setLimit] = useState(12);
  return <>
    {(turn.steps.length > 0 || turn.pending.length > 0 || (isLive(run.status) && !turn.liveText)) &&
      <div className="task-activity">
        <button type="button" className="task-summary" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <span aria-hidden="true">{expanded ? "⌄" : "›"}</span><b>{turn.summary}</b>
          {(turn.duration !== undefined || isLive(run.status)) && <Elapsed start={turn.start} duration={turn.duration}/>}</button>
        {expanded && <div className="task-track">{turn.steps.slice(0, limit).map(step => <div key={step.seq} data-step={step.status}>
          <span>{step.label}{step.detail && <small>{step.detail}</small>}</span>
          <em>{{running:"进行中",done:"已完成",failed:"失败",unknown:"已记录"}[step.status]}</em>
          {step.error && <p>{errorText(step.error)}</p>}</div>)}
          {turn.steps.length > limit && <button onClick={() => setLimit(limit + 24)}>查看更多步骤</button>}
          {!turn.steps.length && <p>尚无工具步骤</p>}
        </div>}
      </div>}
    {turn.liveText && <p className="message">{turn.liveText}</p>}
    {turn.cards.map(e => {
      if (e.type.startsWith("interaction.") || e.type === "expert.scope")
        return <Interaction key={e.seq} event={e} closed={turn.closed.get(e.ref)} {...props}/>;
      if (e.type === "citation.added") {
        const c = record(e.text);
        return <details key={e.seq}><summary>引用 · {String(c.title ?? "来源")}</summary><p>{String(c.snippet ?? "")}</p>
          <small>{e.ref} · {String(c.document ?? "")}</small></details>;
      }
      return <p className="message" key={e.seq}>{e.text}</p>;
    })}
    {turn.final && <p className="message task-final">{turn.final}</p>}
    {!isLive(run.status) && run.status !== "completed" && <p className="task-status" role="status">
      {run.status === "failed" ? "任务失败" : run.status === "interrupted" ? "任务中断" : "任务已停止"}{run.result && " · " + errorText(run.result)}
      {props.revise && <button className="task-revise" onClick={props.revise}>修改后重试</button>}</p>}
    {turn.artifacts.map(e => <div className="task-output" key={e.seq}>
      <span className="task-mark" aria-hidden="true">▤</span><div><strong>{e.detail || e.text}</strong>
      <small>{props.artifactStates?.[e.ref]?.message || (props.artifactStates?.[e.ref]?.state === "review" ? "定时产出尚未批准" : e.detail ? e.text : "任务产物")}</small></div>
      {props.fileAction && props.artifactStates?.[e.ref]?.state === "failed" && <button onClick={()=>props.fileAction!(e.ref,"retry")}>重试保存</button>}
      {props.fileAction && props.artifactStates?.[e.ref]?.state !== "review" && <><button onClick={()=>props.fileAction!(e.ref,"open")}>打开文件</button>
      <button onClick={()=>props.fileAction!(e.ref,"reveal")}>所在文件夹</button></>}
      <button disabled={props.artifactStates?.[e.ref]?.state === "review"} onClick={() => props.exportReport(e.ref)}>另存为</button></div>)}
  </>;
}
