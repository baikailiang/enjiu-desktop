import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { skillActionLanguage, skillActionLanguageLabels, type Entry, type Run } from "../../packages/contracts";
import type { PendingItem } from "../../packages/contracts/pending";
import type { MediaPreviewRequest, MediaStatus } from "../../packages/contracts/media";
import { teamEventTypes } from "../../packages/contracts/team";
import type { CapabilityAssessment } from "../../packages/custom-experts/review";
import { dockableInteraction, draftReplyText, isLive, projectTurn, type DraftCheckAttempt } from "./task-timeline";
import { businessMarkdownText, businessProseText, businessScopeText, businessToolText } from "./internal-terms";
import { ReplyMarkdown } from "./reply-markdown";
import { normalizeReportBody, reportHeading, reportTitleDetail } from "../../packages/agent-engine/report-spec";
import type { WorkSearchEvent, WorkSource } from "../../packages/agent-engine/work-tools";
import "./task-turn.css";
import { InlineMessage, StatusBadge, StatusText } from "./feedback";
import { MaskIcon } from "./mask-icon";

function record(text: string) {
  try { return JSON.parse(text) ?? {}; } catch { return {}; }
}
type Answer = { choice: string; text: string };
type TurnProps = {
  run: Run; events: Entry[]; drafts: Map<string, Answer>;
  answer: (run: string, id: string, value: string) => Promise<void>;
  answerTrialFiles?: (run: string, id: string, note: string) => Promise<boolean>;
  retryTrial?: (supplement: string, pickWorkspace: boolean) => Promise<boolean>;
  openLink: (url: string) => void;
  openMedia?: (request: MediaPreviewRequest) => void;
  artifactStates?: import("../../packages/contracts").Snapshot["artifactStates"];
  fileAction?: (id:string,action:"open"|"reveal"|"retry")=>void;
  referenceArtifact?: (id: string, title: string, at?: number) => void;
  openArtifactPreview?: (id: string, title: string) => void;
  openScheduleDraft?: (id: string) => void;
  openSchedulePlan?: (id: string, projectId?: string) => void;
  exportReport: (id: string) => void;
  exportMarkdown?: (id: string, format: "docx" | "pdf") => void;
  markdownExporting?: Set<string>;
  errorText: (message: string) => string;
  revise?: () => void;
  /** 当前交互对应的待处理事项；用于显示截止时间与超时后的继续入口。 */
  pendingById?: Map<string, PendingItem>;
  resumePending?: (id: string, supplement: string) => Promise<void>;
  retryBatch?: (id: string) => Promise<void>;
  /** 悬停回复时复制正文；key 用于区分同一批里的不同消息。 */
  copyText?: (key: string, text: string) => void;
  copiedKey?: string;
  /** 回复完成时间，悬停时显示在回复下方。 */
  replyAt?: number | null;
  /** 属于本轮回复的尾部内容（如启用确认卡），悬停元信息显示在其后。 */
  tail?: ReactNode;
  /** 仅在能够确认本轮由该专家回答时传入的静态身份标识。 */
  expertIdentity?: { name: string; tint: string; ink: string };
  /** 普通会话中挂到输入框上方的交互面板。 */
  interactionDock?: {
    target: HTMLElement | null;
    activeKey?: string;
    nav?: { index: number; total: number; onPrev: () => void; onNext: () => void };
  };
};
const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });

function replyTimeText(at?: number | null) {
  if (!at) return "";
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 超时或中断后的继续入口：追问补一轮，批量文件审批重新预览。 */
function PendingRecovery(props: {
  item: PendingItem;
  resumePending: (id: string, supplement: string) => Promise<void>;
  retryBatch: (id: string) => Promise<void>;
  errorText: (message: string) => string;
  trial?: boolean;
}) {
  const { item, resumePending, retryBatch, errorText, trial } = props;
  const [text, setText] = useState("");
  const [form, setForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  if (item.state !== "timed-out" && item.state !== "interrupted") return null;
  if (item.recover === "none") return null;
  const supplementLabel = trial ? "补充后重新试运行" : "补充后继续";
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
        onClick={() => setForm(true)}>{supplementLabel}</button></div>
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
    </div>;
  return <form className="task-recovery" onSubmit={event => {
    event.preventDefault();
    void run(() => resumePending(item.id, text));
  }}>
    <label className="task-free">补充说明
      <textarea rows={2} maxLength={8000} value={text} disabled={busy}
        placeholder={trial ? "填写给原试运行的补充信息" : "补充缺少的信息，或说明希望如何继续；留空则按原问题继续"}
        onChange={event => setText(event.target.value)} />
    </label>
    <div className="task-actions">
      <button type="submit" className="primary" disabled={busy || (trial && !text.trim())}>{busy ? "正在继续…" : supplementLabel}</button>
      <button type="button" disabled={busy} onClick={() => setForm(false)}>取消</button>
    </div>
    {error && <InlineMessage tone="error">{error}</InlineMessage>}
  </form>;
}

function readScope(info: ReturnType<typeof record>) {
  const rows: CapabilityAssessment[] = Array.isArray(info.assessment)
    ? info.assessment.filter((value: CapabilityAssessment) => value && typeof value.requirement === "string" &&
      typeof value.detail === "string") : [];
  const blocked = info.coverage === "blocked";
  const prerequisites: string[] = Array.isArray(info.prerequisites) && !blocked
    ? info.prerequisites.filter((value: unknown): value is string => typeof value === "string" && Boolean(value.trim())) : [];
  return { rows, prerequisites, blocked };
}

function ScopeDetails({ rows, prerequisites, blocked }: ReturnType<typeof readScope>) {
  return <>
    {rows.length > 0 && <dl className="scope-lines">{rows.map(row => <div key={row.requirement}>
      <dt><span data-level={row.status}>{{supported:"可完成", conditional:"需要条件", unsupported:"暂不支持"}[row.status]}</span>{businessScopeText(row.requirement)}</dt>
      <dd>{businessScopeText(row.detail)}</dd>
    </div>)}</dl>}
    {prerequisites.length > 0 &&
      <details><summary>开工条件</summary><ul>{prerequisites.map(value => <li key={value}>{businessToolText(value)}</li>)}</ul></details>}
    {blocked && <p>当前能力无法完成这些要求，请在对话中调整需求。</p>}
  </>;
}

type InteractionDockProps = {
  target: HTMLElement | null;
  selected: boolean;
  nav?: { index: number; total: number; onPrev: () => void; onNext: () => void };
};

function InteractionGlyph({ kind }: { kind: "question" | "options" | "approval" | "scope" }) {
  const common = {
    viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.65,
    strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true,
  };
  if (kind === "options")
    return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></svg>;
  if (kind === "approval")
    return <svg {...common}><path d="m12 2 8 4v6c0 5-5 8-8 10-3-2-8-5-8-10V6Z" /><path d="m8 12 3 3 5-6" /></svg>;
  if (kind === "scope")
    return <svg {...common}><path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5m4-3 3 3 5-6" /></svg>;
  return <svg {...common}><path d="M14 5l5 5M4 20l5-1 12-12-5-5L4 14Z" /></svg>;
}

function InteractionNavGlyph({ direction }: { direction: "prev" | "next" }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={direction === "prev" ? "m15 5-7 7 7 7" : "m9 5 7 7-7 7"} />
  </svg>;
}

function growInteractionTextarea(textarea: HTMLTextAreaElement) {
  textarea.style.height = "auto";
  textarea.style.height = Math.min(88, textarea.scrollHeight + 2) + "px";
}

function Interaction({ event, closed, run, drafts, answer, answerTrialFiles, errorText, openLink, pending, resumePending, retryBatch, interactionDock }: Pick<TurnProps, "run"|"drafts"|"answer"|"answerTrialFiles"|"errorText"|"openLink"|"resumePending"|"retryBatch"> &
  { event: Entry; closed?: Entry; pending?: PendingItem; interactionDock?: InteractionDockProps }) {
  const key = run.id + "/" + event.ref;
  const [input, setInput] = useState<Answer>(() => drafts.get(key) ?? { choice: "", text: "" });
  const [sending, setSending] = useState(false), [error, setError] = useState("");
  const locked = useRef(false);
  const approval = event.type === "interaction.approval";
  const localReadApproval = approval && event.detail === "local-material-read";
  const scope = event.type.endsWith("scope");
  const info = useMemo(() => scope || event.type.endsWith("options") ? record(event.text) : {}, [event, scope]);
  const options: string[] = Array.isArray(info.options) ? info.options.filter((v: unknown) => typeof v === "string") : [];
  const trialQuestion = run.trial && (event.detail === "trial-question" || event.detail === "trial-files");
  const allowFiles = trialQuestion && info.allowFiles === true && answerTrialFiles;
  const assessment = scope ? readScope(info) : undefined;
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
  const hasDetails = Boolean(preview || questionDetail || receiptDetail || assessment?.rows.length ||
    assessment?.prerequisites.length || assessment?.blocked);
  const [expanded, setExpanded] = useState(false);
  const [custom, setCustom] = useState(() => {
    const initial = drafts.get(key);
    return Boolean(initial && !initial.choice && initial.text);
  });
  const customInputRef = useRef<HTMLTextAreaElement>(null);
  const docked = Boolean(interactionDock && dockableInteraction(event.type));
  const dockedOpen = Boolean(docked && open && interactionDock?.selected);
  const wasDockedOpen = useRef(false);
  useLayoutEffect(() => {
    if (dockedOpen) {
      wasDockedOpen.current = true;
      return;
    }
    if (!wasDockedOpen.current) return;
    wasDockedOpen.current = false;
    const activeElement = document.activeElement;
    if (activeElement && activeElement !== document.body && activeElement.isConnected) return;
    requestAnimationFrame(() => {
      const next = document.querySelector<HTMLElement>(
        ".interaction-dock .interaction-panel h3, .interaction-dock .interaction-panel input, " +
        ".interaction-dock .interaction-panel textarea, .interaction-dock .interaction-panel button",
      );
      if (next) {
        next.focus({ preventScroll: true });
        return;
      }
      document.querySelector<HTMLElement>(".conversation-footer .token-input")?.focus({ preventScroll: true });
    });
  }, [dockedOpen]);
  useLayoutEffect(() => {
    if (dockedOpen && customInputRef.current) growInteractionTextarea(customInputRef.current);
  }, [dockedOpen, custom, input.text]);
  useEffect(() => {
    if (dockedOpen && custom) customInputRef.current?.focus({ preventScroll: true });
  }, [dockedOpen, custom]);
  useEffect(() => { if (!open) drafts.delete(key); }, [open, drafts, key]);
  function change(next: Answer) { drafts.set(key, next); setInput(next); }
  async function send(value: string, files = false) {
    if (!open || locked.current || (!files && !value.trim())) return;
    locked.current = true; setSending(true); setError("");
    try {
      if (!files) await answer(run.id, event.ref, value);
      else if (!(await answerTrialFiles?.(run.id, event.ref, value))) {
        locked.current = false;
        setSending(false);
      }
    }
    catch (e) { locked.current = false; setSending(false); setError(errorText(String(e))); }
  }
  const kind = scope ? "能力核对" : localReadApproval ? "资料授权" : approval ? "操作审批" : trialQuestion ? "试运行补充信息" : "补充信息";
  const status = open ? sending ? "正在提交…" : "待你处理" : interactive ? receiptStatus : "评估结果";
  const showBody = open || !interactive || expanded;
  const previewContent = textReport ? reportPreview
    ? <ReplyMarkdown text={reportPreview} openLink={openLink} />
    : <InlineMessage tone="warning">这份报告的正文格式无法预览。</InlineMessage>
    : <pre>{preview}</pre>;
  if (docked) {
    const isOptions = event.type.endsWith("options") || options.length > 0;
    const typeLabel = scope ? "需要确认范围" : approval ? "需要授权" : isOptions ? "需要你选择" : "需要补充信息";
    const glyphKind: "question" | "options" | "approval" | "scope" =
      scope ? "scope" : approval ? "approval" : isOptions ? "options" : "question";
    const descriptionText = report ? "生成后可在本次任务中另存为文件。"
      : approval ? (preview ? businessProseText(preview) : "")
      : questionDetail ? businessProseText(questionDetail) : "";
    const deadlineAt = typeof pending?.expiresAt === "number" && Number.isFinite(pending.expiresAt)
      ? pending.expiresAt : undefined;
    const canSubmitAnswer = Boolean(input.choice || input.text.trim());
    const submitValue = input.choice || (isOptions ? "text:" : "") + input.text.trim();

    if (open) {
      if (!interactionDock?.selected || !interactionDock.target) return null;
      const nav = interactionDock.nav;
      const sheet = <section className="interaction-panel" data-interaction-id={event.ref}
        data-awaiting="true" aria-label={kind} aria-busy={sending || undefined} tabIndex={-1}>
        <div className="interaction-top">
          <div className="interaction-type">
            <InteractionGlyph kind={glyphKind} /><span>{typeLabel}</span>
          </div>
          <div className="interaction-head-right">
            {deadlineAt !== undefined && <time dateTime={new Date(deadlineAt).toISOString()}>截止 {clock.format(deadlineAt)}</time>}
            {nav && nav.total > 1 && <div className="interaction-nav">
              <button type="button" aria-label="上一项" onClick={nav.onPrev}><InteractionNavGlyph direction="prev" /></button>
              <span>{nav.index + 1} / {nav.total}</span>
              <button type="button" aria-label="下一项" onClick={nav.onNext}><InteractionNavGlyph direction="next" /></button>
            </div>}
          </div>
        </div>
        <div className="interaction-body" aria-disabled={sending || undefined}>
          <div className="interaction-fields">
            <h3 className="interaction-question" tabIndex={-1}>{businessProseText(title)}</h3>
            {descriptionText && <p className="interaction-desc">{descriptionText}</p>}
            {report && preview && <details className="interaction-detail">
              <summary>{detailLabel}</summary>
              <div className="interaction-detail-body">{previewContent}</div>
            </details>}
            {assessment && <div className="interaction-scope"><ScopeDetails {...assessment} /></div>}
            {isOptions && <div className="interaction-choices" role="radiogroup" aria-label={businessProseText(title)}>
              {options.map((opt, index) => <label key={index} className="interaction-choice">
                <input type="radio" name={key} value={opt} checked={input.choice === "option:" + index} disabled={sending}
                  onChange={() => {
                    setCustom(false);
                    setError("");
                    change({ choice: "option:" + index, text: "" });
                  }} />
                <span>{businessProseText(opt)}</span>
              </label>)}
            </div>}
            {((isOptions && custom) || (!isOptions && !approval && !scope)) &&
              <textarea ref={customInputRef} className="interaction-textarea" rows={1}
                disabled={sending} maxLength={isOptions ? 7995 : 8000} value={input.text}
                placeholder={isOptions ? "填写其他核对口径" : "请填写你的回答"}
                aria-label="本次回答"
                onChange={event => {
                  setError("");
                  change({ choice: "", text: event.target.value });
                }} />}
          </div>
          {error && <div className="interaction-error" role="alert">{error}</div>}
          <div className="interaction-line">
            {isOptions && <button type="button" className="interaction-link" disabled={sending}
              onClick={() => {
                setError("");
                if (custom) {
                  setCustom(false);
                  change({ choice: "", text: "" });
                } else {
                  setCustom(true);
                  change({ choice: "", text: input.text });
                }
              }}>{custom ? "返回选项" : "自行填写"}</button>}
            <div className="interaction-actions">
              {approval || scope ? <>
                <button type="button" className="interaction-button secondary" disabled={sending}
                  onClick={() => void send(scope ? "revise-scope" : "deny")}>{scope ? "调整需求" : "拒绝"}</button>
                {approval && event.detail === "session-approval" && <button type="button"
                  className="interaction-button secondary" disabled={sending}
                  onClick={() => void send("allow-session")}>本会话允许此对象</button>}
                <button type="button" className="interaction-button primary" disabled={sending}
                  onClick={() => void send(scope ? "approve-scope" : "allow")}>
                  {sending ? "提交中…" : scope ? "按可行范围继续" : localReadApproval ? "允许读取" : report ? "允许本次生成" : "允许本次操作"}
                </button>
              </> : <button type="button" className="interaction-button primary"
                disabled={sending || !canSubmitAnswer}
                onClick={() => void send(submitValue)}>{sending ? "提交中…" : "提交回答"}</button>}
            </div>
          </div>
        </div>
      </section>;
      return createPortal(sheet, interactionDock.target);
    }

    const receiptProse = (() => {
      const raw = receipt.trim();
      const status = receiptStatus.trim();
      const detail = receiptDetail.trim();
      if (approval) {
        if (status === "已允许本次操作") return localReadApproval ? "你已允许本次读取。" : "你已允许本次操作。";
        if (status === "本会话已授权") return "你已授权本会话允许此操作。";
        if (status === "已拒绝") return localReadApproval ? "你已拒绝本次读取。" : "你已拒绝本次操作。";
        if (status === "审批已超时") return "审批已超时，未获得许可。";
        if (status === "等待超时") return "等待超时。";
        if (status === "已中断" || status === "运行中断，未确认")
          return run.status === "cancelled" ? "任务已取消，本次操作未确认。" : "任务已中断，本次操作未确认。";
      } else if (scope) {
        if (status === "已确认可行范围") return "你已确认可行范围。";
        if (status === "已选择调整需求") return "你已选择调整需求。";
        if (status === "等待超时") return "等待超时。";
        if (status === "已中断" || status === "运行中断，未确认")
          return run.status === "cancelled" ? "任务已取消，范围确认未完成。" : "任务已中断，范围确认未完成。";
      } else if (isOptions) {
        if (status === "已回答" || status.startsWith("已回答")) {
          if (!detail) return "你已回答。";
          return options.includes(detail) ? `你选择了「${detail}」。` : `你已回答：${detail}。`;
        }
        if (status === "等待超时") return "等待超时。";
        if (status === "已中断" || status === "运行中断，未确认")
          return run.status === "cancelled" ? "任务已取消，本次回答未确认。" : "任务已中断，本次回答未确认。";
      } else {
        if (status === "已回答") return "你已回答。";
        if (status === "等待超时") return "等待超时。";
        if (status === "已中断" || status === "运行中断，未确认")
          return run.status === "cancelled" ? "任务已取消，本次回答未确认。" : "任务已中断，本次回答未确认。";
      }
      if (!raw || status === "交互已结束") return "交互已结束。";
      return /[。！？.!?]$/.test(raw) ? raw : raw + "。";
    })();
    const hasReceiptDetails = Boolean(preview || questionDetail || assessment?.rows.length ||
      assessment?.prerequisites.length || assessment?.blocked);
    return <div className="interaction-receipt" data-interaction-id={event.ref}>
      <p className="interaction-receipt-text">{receiptProse}</p>
      {hasReceiptDetails && <details className="interaction-receipt-more">
        <summary>{detailLabel}</summary>
        <div className="interaction-receipt-detail">
          {preview && (textReport ? previewContent : <p className="interaction-detail-text">{businessProseText(preview)}</p>)}
          {questionDetail && <p className="interaction-detail-text">{businessProseText(questionDetail)}</p>}
          {assessment && <ScopeDetails {...assessment} />}
        </div>
      </details>}
      {!open && pending && resumePending && retryBatch &&
        <PendingRecovery item={pending} resumePending={resumePending} retryBatch={retryBatch} errorText={errorText} trial={run.trial} />}
    </div>;
  }
  return <section className={"task-card" + (open ? " awaiting" : "")} data-interaction-id={event.ref}
    data-awaiting={open || undefined} aria-label={kind} tabIndex={-1}>
    <div className="task-card-head"><span className="task-mark" aria-hidden="true">{scope ? "≡" : approval ? "◇" : "?"}</span>
      <span>{kind}</span><StatusBadge tone={open && !sending ? "success" : "info"} className="task-badge">{status}</StatusBadge></div>
    <h3>{businessProseText(title)}</h3>
    {open && pending && <p className="task-deadline">
      截止 {clock.format(pending.expiresAt)} · {approval ? "审批等待约 110 秒" : "最长等待 15 分钟"}
    </p>}
    {!open && pending && resumePending && retryBatch &&
      <PendingRecovery item={pending} resumePending={resumePending} retryBatch={retryBatch} errorText={errorText} trial={run.trial} />}
    {!open && interactive && hasDetails && <button type="button" className="receipt-toggle" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>
      {expanded ? collapseLabel : detailLabel} <span aria-hidden="true">{expanded ? "⌃" : "⌄"}</span>
    </button>}
    {showBody && <>
      {open && report && <p>生成后可在本次任务中另存为文件。</p>}
      {preview && (open && !localReadApproval && (report || !run.approvalMode)
        ? <details><summary>{report ? detailLabel : "查看操作详情"}</summary>{previewContent}</details>
        : previewContent)}
      {questionDetail && <p>{businessProseText(questionDetail)}</p>}
      {!open && receiptDetail && <p>
        {receiptStatus === "已回答" && <strong>你的回答　</strong>}{receiptDetail}
      </p>}
      {assessment && <ScopeDetails {...assessment} />}
      {open && <fieldset disabled={sending} className="task-decisions">
        {approval || scope ? <div className="task-actions">
          <button className="primary" onClick={() => void send(scope ? "approve-scope" : "allow")}>
            {scope ? "按可行范围继续" : localReadApproval ? "允许读取" : report ? "允许本次生成" : "允许本次操作"}</button>
          {approval && event.detail === "session-approval" &&
            <button type="button" onClick={() => void send("allow-session")}>本会话允许此对象</button>}
          <button onClick={() => void send(scope ? "revise-scope" : "deny")}>{scope ? "调整需求" : "拒绝"}</button></div>
          : <form onSubmit={e => { e.preventDefault(); void send(input.choice || (event.type.endsWith("options") ? "text:" : "") + input.text.trim()); }}>
            {options.map((opt, i) => <label key={i} className="task-option">
              <span>{businessProseText(opt)}</span><input type="radio" name={key} checked={input.choice === "option:" + i}
                onChange={() => change({choice:"option:" + i, text:""})}/></label>)}
            <label className="task-free">{options.length ? "或填写自己的回答" : "你的回答"}
              <textarea rows={2} maxLength={allowFiles ? 4000 : event.type.endsWith("options") ? 7995 : 8000} value={input.text}
                onChange={e => change({choice:"", text:e.target.value})}/></label>
            {allowFiles && <button type="button" onClick={() => {
              const note = input.choice ? options[Number(input.choice.slice("option:".length))] ?? "" : input.text.trim();
              void send(note, true);
            }}>添加资料并继续试运行</button>}
            <button className="primary" disabled={!input.choice && !input.text.trim()}>提交回答</button>
          </form>}
      </fieldset>}
      {error && open && <InlineMessage tone="error">{error}</InlineMessage>}
    </>}
  </section>;
}

function draftSaveLabel(attempt: DraftCheckAttempt) {
  const revision = attempt.saved?.detail ?? attempt.outcome?.detail;
  return revision && /^[1-9]\d*$/.test(revision) ? `草稿 r${revision} 已保存` : "草稿已保存";
}

function DraftCheckCard({ attempts, lastSaved, run, awaitingInput, errorText }: {
  attempts: DraftCheckAttempt[];
  lastSaved?: DraftCheckAttempt;
  run: Run;
  awaitingInput: boolean;
  errorText: TurnProps["errorText"];
}) {
  const latest = attempts.at(-1);
  if (!latest) return null;
  const failed = latest.outcome?.type === "tool.failed";
  const failureReason = (attempt: DraftCheckAttempt) => attempt.outcome?.type === "tool.failed"
    ? errorText(attempt.outcome.text.replace(/^expert_draft_patch · /, "").split("，实际结果：", 1)[0]) : "";
  const failure = failureReason(latest);
  if (isLive(run.status)) {
    if (run.status !== "running" || awaitingInput) return null;
    let progress = "正在核对本次可执行范围…";
    if (failed) progress = /的样例 \d+ (?:未通过|执行失败)/.test(failure)
      ? "脚本样例未通过，助手正在处理…" : "草稿提交未通过，助手正在处理…";
    else if (latest === lastSaved) progress = `${draftSaveLabel(latest)}，正在整理结果…`;
    else if (latest.testing && !latest.tested) progress = "正在验证脚本样例…";
    return <StatusText className="task-execution-status">{progress}</StatusText>;
  }
  const scope = (lastSaved ?? latest).scope;
  const title = lastSaved ? draftSaveLabel(lastSaved) : failed ? "本轮草稿未保存" : "本轮保存未确认";
  return <section className="task-card" aria-label="草稿验证">
    <h3>{title}</h3>
    {lastSaved?.tested && <p>{lastSaved.tested.text}</p>}
    {scope && <ScopeDetails {...readScope(record(scope.text))} />}
    {failure && <InlineMessage tone="warning">
      {lastSaved && (latest === lastSaved ? "保存后的处理失败。" : "最后一次修改未保存。")} {failure}
    </InlineMessage>}
    {lastSaved && latest !== lastSaved && !latest.outcome && !latest.saved &&
      <InlineMessage tone="warning">最后一次修改的保存状态未确认。</InlineMessage>}
    {attempts.length > 1 && <details className="draft-check-history">
      <summary>查看验证过程 · {attempts.length} 次提交</summary>
      <ol>{attempts.map(attempt => {
        const saved = attempt.saved || attempt.outcome?.type === "tool.finished";
        const reason = failureReason(attempt);
        return <li key={attempt.started.seq}>
          <strong>{saved ? draftSaveLabel(attempt) : reason ? "未保存" : "保存未确认"}</strong>
          {attempt.tested && <p>{attempt.tested.text}</p>}
          {reason && <p>{reason}</p>}
        </li>;
      })}</ol>
    </details>}
  </section>;
}

function TrialRetry({ retry, errorText }: { retry: NonNullable<TurnProps["retryTrial"]>; errorText: TurnProps["errorText"] }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  async function submit(pickWorkspace: boolean) {
    if (locked.current || !text.trim()) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      if (await retry(text.trim(), pickWorkspace)) {
        setOpen(false);
        setText("");
      }
    } catch (e) { setError(errorText(String(e))); }
    finally { locked.current = false; setBusy(false); }
  }
  if (!open) return <button type="button" className="task-revise" onClick={() => setOpen(true)}>补充后重新试运行</button>;
  return <form className="task-card task-recovery" onSubmit={event => { event.preventDefault(); void submit(false); }}>
    <label className="task-free">给这次试运行的补充
      <textarea rows={2} maxLength={8000} value={text} disabled={busy} onChange={event => setText(event.target.value)} />
    </label>
    <div className="task-actions">
      <button className="primary" disabled={busy || !text.trim()}>{busy ? "正在启动…" : "重新试运行"}</button>
      <button type="button" disabled={busy || !text.trim()} onClick={() => void submit(true)}>更换资料目录并试运行</button>
      <button type="button" disabled={busy} onClick={() => setOpen(false)}>取消</button>
    </div>
    {error && <InlineMessage tone="error">{error}</InlineMessage>}
  </form>;
}
export function DraftConfirmation({
  name, skill, actions = [], wordTemplate, wordTemplates, chooseWordTemplate, busy, error, confirm, defer,
}: {
  name: string;
  skill: boolean;
  actions?: import("../../packages/contracts").SkillAction[];
  wordTemplate?: string | null;
  wordTemplates: string[];
  chooseWordTemplate: (name: string | null) => void;
  busy: boolean;
  error?: string;
  confirm: () => void;
  defer: () => void;
}) {
  const title = useId();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  const action = skill ? "安装" : "启用";
  const missingTemplate = typeof wordTemplate === "string" && !wordTemplates.includes(wordTemplate);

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
      {!skill && (wordTemplate !== undefined || wordTemplates.length > 0) && (
        <div className="draft-word-template">
          {missingTemplate ? <p role="status">待添加 Word 模板 · {wordTemplate}</p>
            : wordTemplate === null ? <p role="status">Word 报告将使用默认排版。</p>
            : typeof wordTemplate === "string" ? <p role="status">已添加 Word 模板 · {wordTemplate}</p>
            : <p role="status">已添加 Word 模板 · {wordTemplates.join("、")}</p>}
          {wordTemplates.length > 0 && (
            <label>
              Word 报告模板
              <select value={wordTemplate ?? ""} disabled={busy} onChange={event => chooseWordTemplate(event.target.value || null)}>
                <option value="">{wordTemplate === undefined ? "选择已添加的模板" : "默认排版"}</option>
                {missingTemplate && <option value={wordTemplate} disabled>{wordTemplate}（待添加）</option>}
                {wordTemplates.map(file => <option key={file} value={file}>{file}</option>)}
              </select>
            </label>
          )}
          {missingTemplate && wordTemplates.length === 0 && (
            <button type="button" disabled={busy} onClick={() => chooseWordTemplate(null)}>改用默认排版</button>
          )}
        </div>
      )}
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
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
      <div className="task-actions task-confirmation-actions">
        <button type="button" className="primary" disabled={busy || missingTemplate} onClick={confirm}>确认{action}</button>
        <button type="button" disabled={busy} onClick={continueEditing}>继续修改</button>
      </div>
    </section>
  );
}

const scheduleTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short",
});
const workDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" });
const workSourceLabels: Record<WorkSource, string> = {
  materials: "当前资料", library: "资料库", history: "历史成果", team: "团队资料",
};

function WorkCard({ event, events, openArtifactPreview, openScheduleDraft, openSchedulePlan, errorText }: {
  event: Entry; events: Entry[];
} & Pick<TurnProps, "openArtifactPreview" | "openScheduleDraft" | "openSchedulePlan" | "errorText">) {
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
    const search = value as WorkSearchEvent;
    const hits = Array.isArray(search.hits) ? search.hits : [];
    const total = search.total ?? hits.length;
    const criteria = search.purpose === "supporting" ? undefined : search.criteria;
    const sources = criteria?.sources.map(source => workSourceLabels[source]).filter(Boolean).join("、");
    const unavailable = criteria?.unavailableSources?.map(source => workSourceLabels[source]).filter(Boolean).join("、");
    const date = criteria?.after && criteria.before ? `${criteria.after} 至 ${criteria.before}`
      : criteria?.after ? `${criteria.after} 起` : criteria?.before ? `${criteria.before} 及以前` : "";
    const heading = criteria?.query ? `查找「${criteria.query}」` : date ? "按时间查找" : "查找结果";
    const scope = [sources && "范围 · " + sources, date && "时间 · " + date,
      criteria?.extensions.length ? "文件类型 · " + criteria.extensions.map(extension => extension.toUpperCase()).join("、") : ""]
      .filter(Boolean).join("　");
    const unavailableOnly = Boolean(unavailable && !sources);
    const outcome = search.error ? "未完成" : unavailableOnly ? "暂无法查找"
      : `${total} 项${(search.page ?? 1) > 1 ? ` · 第 ${search.page} 页` : ""}`;
    return <section className="task-card" aria-label="查找结果">
      <h3>{heading} · {outcome}</h3>
      {scope && <p>{scope}</p>}
      {unavailable && <p>{unavailable}当前不可查找。</p>}
      {search.error ? <p>{errorText(search.error)}</p> : !hits.length ? !unavailableOnly &&
        <p>{total > 0 ? "本页没有可显示的结果。" : "没有找到符合条件的资料。"}</p> : <ul className="task-work-rows">{hits.map(hit => {
        return <li key={hit.ref}>
          {hit.source === "history" && openArtifactPreview ? <button type="button"
            onClick={() => openArtifactPreview(hit.ref.slice("artifact:".length), hit.name)}>{hit.name}</button> : <strong>{hit.name}</strong>}
          <p>{[workSourceLabels[hit.source], hit.context, hit.at ? workDate.format(hit.at) : ""].filter(Boolean).join(" · ")}</p>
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

function elapsedText(seconds: number) {
  if (seconds < 60) return seconds + " 秒";
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes + " 分" + (rest ? " " + rest + " 秒" : "");
}

export function TaskTurn(props: TurnProps) {
  const { run, events, errorText } = props;
  const turn = useMemo(() => projectTurn(run, events), [run, events]);
  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isLive(run.status)) return;
    setClockNow(Date.now());
    const timer = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [run.status]);
  const startedAt = events.find(event => event.type === "run.started" || event.type === "run.queued")?.at ?? events[0]?.at;
  const elapsedSeconds = startedAt && isLive(run.status) ? Math.max(0, Math.floor((clockNow - startedAt) / 1000)) : 0;
  const replyWrapRef = useRef<HTMLDivElement>(null);
  const replyFooterHeight = useRef(32);
  const replyTime = replyTimeText(props.replyAt);
  const replyCopied = props.copiedKey === run.id + ":reply";
  const liveReply = run.status === "running" ? draftReplyText(run.liveText ?? "", run) : "";
  const handoff = useMemo(() => {
    if (run.status !== "running" || turn.final) return undefined;
    const last = turn.timeline.at(-1);
    if (!last || last.kind !== "progress" || last.event.type !== "message.delta") return undefined;
    const text = draftReplyText(last.event.text, run);
    if (!text.trim()) return undefined;
    const blocked = events.some((event) => event.seq > last.event.seq && (
      event.type.startsWith("interaction.") || event.type.startsWith("expert.") || event.type.startsWith("team.") ||
      ["tool.started", "tool.finished", "tool.failed", "artifact.created", "artifact.revision",
        "artifact.save_failed", "work.search", "schedule.draft", "file.batch-preview", "file.batch-result",
        "citation.added", "runtime.phase", "task.resumed", "task.resume-waiting", "media.status",
        "message.progress", "message.delta"].includes(event.type)
    ));
    return blocked ? undefined : { item: last, text };
  }, [events, run, turn]);
  const streamedReply = liveReply.trim() ? liveReply : handoff?.text ?? "";
  const identityName = props.expertIdentity?.name.trim() ?? "";
  const hasAssistantText = Boolean(turn.final.trim() || streamedReply.trim() ||
    turn.timeline.some(item => item.kind === "progress" && item.event.text.trim()));
  // 复制内容：有终稿时复制终稿；失败/中断等没有终稿的轮次复制可见的进度正文。
  const replyBody = turn.final || turn.timeline
    .filter(item => item.kind === "progress" && item.event.text.trim())
    .map(item => item.event.text)
    .join("\n\n");
  const replyCopy = businessMarkdownText(replyBody);
  const showReplyMeta = !isLive(run.status) && Boolean(replyBody || replyTime);
  useLayoutEffect(() => {
    const wrap = replyWrapRef.current;
    if (!wrap) return;
    const status = wrap.querySelector<HTMLElement>(":scope > .task-execution-status");
    if (status) {
      const sync = () => {
        replyFooterHeight.current = Math.max(32, status.getBoundingClientRect().height);
      };
      sync();
      const observer = new ResizeObserver(sync);
      observer.observe(status);
      return () => observer.disconnect();
    }
    const meta = wrap.querySelector<HTMLElement>(":scope > .reply-meta");
    if (meta && replyFooterHeight.current > 32) meta.style.minHeight = replyFooterHeight.current + "px";
  }, [run.status, turn.liveStatus, streamedReply, showReplyMeta]);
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
    <div className="reply-wrap" ref={replyWrapRef}>
    {identityName && hasAssistantText && props.expertIdentity && <div className="reply-identity">
      <span className="reply-identity-avatar" aria-hidden="true"
        style={{ background: props.expertIdentity.tint, color: props.expertIdentity.ink }}>{identityName.slice(0, 1)}</span>
      <span className="reply-identity-name">{identityName}</span>
    </div>}
    {turn.timeline.map(({ kind, event: e }) => {
      if (handoff && kind === handoff.item.kind && e.seq === handoff.item.event.seq) return null;
      // 放弃创建的提示不进入回复内容。
      if (e.type === "expert.discarded") return null;
      if (kind === "draft-check") return <DraftCheckCard key={run.id + ":draft-check"} attempts={turn.draftChecks}
        lastSaved={turn.lastSavedDraftCheck} run={run} awaitingInput={turn.awaitingInput} errorText={errorText} />;
      if (kind === "progress") return <div className="task-progress" key={e.seq}>
        <ReplyMarkdown text={businessMarkdownText(e.text)} openLink={props.openLink} />
      </div>;
      if (["schedule.draft", "work.search", "file.batch-preview", "file.batch-result"].includes(e.type))
        return <WorkCard key={e.seq} event={e} {...props} />;
      if (e.type.startsWith("interaction.") || e.type === "expert.scope") {
        const interactionKey = run.id + "/" + e.ref;
        const dock = props.interactionDock && dockableInteraction(e.type) ? {
          target: props.interactionDock.target,
          selected: props.interactionDock.activeKey === interactionKey,
          nav: props.interactionDock.activeKey === interactionKey ? props.interactionDock.nav : undefined,
        } : undefined;
        return <Interaction key={e.seq} event={e} closed={turn.closed.get(e.ref)} {...props}
          interactionDock={dock} pending={props.pendingById?.get(e.ref)} />;
      }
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
      return <p className="task-prose task-note" key={e.seq}>{e.text}</p>;
    })}
    {streamedReply.trim() && <div className="task-progress" data-live-answer>
      <ReplyMarkdown text={businessMarkdownText(streamedReply)} openLink={props.openLink} />
    </div>}
    {turn.liveStatus && <StatusText className="task-execution-status" tone="muted">{turn.liveStatus}{elapsedSeconds >= 3 ? " · 已用 " + elapsedText(elapsedSeconds) : ""}</StatusText>}
    {turn.final && <div className="turn-result" data-unread-run={run.status === "completed" && run.unread ? run.id : undefined}>
        <ReplyMarkdown text={businessMarkdownText(turn.final)} openLink={props.openLink} artifactLink={reference => {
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
    {props.retryTrial && !isLive(run.status) && !events.some(event => {
      if (!event.type.startsWith("interaction.")) return false;
      const item = props.pendingById?.get(event.ref);
      return item?.recover === "supplement" && (item.state === "timed-out" || item.state === "interrupted");
    }) && <TrialRetry retry={props.retryTrial} errorText={errorText} />}
    {turn.artifacts.map(e => {
      const state = props.artifactStates?.[e.ref];
      const title = state?.title || e.detail || e.text;
      const saved = state?.state === "saved";
      const markdownExportable = state?.format === "md" && Boolean(props.exportMarkdown);
      const exportingWord = Boolean(props.markdownExporting?.has(e.ref + ":docx"));
      const exportingPdf = Boolean(props.markdownExporting?.has(e.ref + ":pdf"));
      const openMenu = menu?.seq === e.seq;
      const revision = events.find(event => event.type === "artifact.revision" && event.ref === e.ref);
      return <div className="task-output" key={e.seq}>
      <span className="task-mark" aria-hidden="true"><MaskIcon icon="composer/picker-local-file" className="task-mark-icon" /></span><div className="task-output-main">
      {props.openArtifactPreview && saved
        ? <button type="button" className="task-output-name" title={"预览 " + title}
            onClick={() => props.openArtifactPreview?.(e.ref, title)}>{title}</button>
        : <strong>{title}</strong>}
      {/* 已保存不再展示；进行中、失败、待批准等状态照旧显示 */}
      {!saved && <StatusText as="span" className="task-output-state" tone={state?.state === "failed" ? "danger" : "muted"}>{state?.message || (
        state?.state === "review" ? "定时产出尚未批准"
          : state?.state === "pending" ? "正在保存…"
            : state?.state === "trial" ? "试运行预览 · 可另存为"
              : state?.state === "unsaved" ? "未保存 · 可另存为"
                : e.detail ? e.text : "任务产物")}</StatusText>}</div>
      <div className="task-output-more" onClick={event => event.stopPropagation()}>
        <button type="button" className="task-output-more-btn" aria-label="更多操作" title="更多操作"
          aria-haspopup="menu" aria-expanded={openMenu}
          onClick={(event) => {
            event.stopPropagation();
            if (openMenu) { setMenu(undefined); return; }
            const rect = event.currentTarget.getBoundingClientRect();
            const width = 184;
            const itemCount = (props.fileAction && state?.state === "failed" ? 1 : 0) +
              (revision && props.openArtifactPreview ? 1 : 0) +
              (props.fileAction && saved ? 2 : 0) +
              (props.referenceArtifact && saved && e.text !== "PowerPoint 演示文稿" ? 1 : 0) +
              1 + (markdownExportable ? 3 : 0);
            const height = 16 + itemCount * 38;
            // 靠近视口底部时向上展开，避免最后一条记录的菜单被遮住
            const up = rect.bottom + 8 + height > window.innerHeight;
            setMenu({
              seq: e.seq,
              left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
              top: up ? rect.top - 8 : rect.bottom + 8,
              up,
            });
          }}><MaskIcon icon="sidebar/more" className="task-output-more-icon" /></button>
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
        {markdownExportable && <>
          <div className="task-output-sep" role="separator" />
          <button type="button" role="menuitem" disabled={exportingWord}
            onClick={() => { setMenu(undefined); props.exportMarkdown?.(e.ref, "docx"); }}>
            {exportingWord ? "正在导出 Word…" : "导出为 Word"}
          </button>
          <button type="button" role="menuitem" disabled={exportingPdf}
            onClick={() => { setMenu(undefined); props.exportMarkdown?.(e.ref, "pdf"); }}>
            {exportingPdf ? "正在导出 PDF…" : "导出为 PDF"}
          </button>
        </>}
      </div>, document.body)}
      </div>; })}
    {turn.confirmation && <InlineMessage tone="success">{turn.confirmation.text}</InlineMessage>}
    {props.tail}
    {showReplyMeta && <div className="reply-meta">
      {replyCopy && <button type="button" className="prompt-copy" title={replyCopied ? "已复制" : "复制"}
        aria-label={replyCopied ? "已复制" : "复制这条回复"}
        onClick={() => props.copyText?.(run.id + ":reply", replyCopy)}>
        {replyCopied
          ? <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor"
              strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m3.4 8.3 2.9 2.9 6.3-6.3" />
            </svg>
          : <MaskIcon icon="message/copy" className="prompt-copy-icon" />}
      </button>}
      {replyTime && <time dateTime={new Date(props.replyAt!).toISOString()}>{replyTime}</time>}
    </div>}
    </div>
  </>;
}
