import { useEffect, useRef, useState } from "react";
import type { Api } from "../../packages/contracts";
import type { TaskReferenceCandidate, TaskReferenceChoices, TaskReferenceQuery, TaskReferenceSource } from "../../packages/contracts/task-references";
import { friendlyError } from "./feedback";
import { taskReferenceIntent, taskReferenceSuggestion } from "./task-reference-intent";
import "./task-reference-composer.css";

type ReferencePanel = {
  scope: string;
  message?: string;
  otherTasks: boolean;
  candidates?: TaskReferenceCandidate[];
  pendingTasks?: TaskReferenceChoices["pendingTasks"];
  error?: string;
};

export function useTaskReferenceDraft(scope: string, message: string, query: TaskReferenceQuery, list: Api["taskReferences"], allowAuto: boolean) {
  const [selections, setSelections] = useState(new Map<string, { source: TaskReferenceSource; message?: string }>());
  const [panelState, setPanel] = useState<ReferencePanel>();
  const [skipAuto, setSkipAuto] = useState<{ scope: string; message: string }>();
  const [sendPlain, setSendPlain] = useState<{ scope: string; message: string }>();
  const lookup = useRef(0);
  const current = useRef({ scope, message });
  current.current = { scope, message };
  const here = (entry: { scope: string; message?: string } | undefined) =>
    entry?.scope === scope && (entry.message === undefined || entry.message === message);
  const currentSelection = selections.get(scope);
  const selected = currentSelection && (currentSelection.message === undefined || currentSelection.message === message)
    ? currentSelection.source : undefined;
  const panel = here(panelState) ? panelState : undefined;
  const plain = here(sendPlain);
  const skip = here(skipAuto);
  const { sessionId, projectId } = query;

  useEffect(() => {
    if (!allowAuto || !sessionId || selected || panel || plain || skip) return;
    const intent = taskReferenceIntent(message);
    if (!intent) return;
    const id = lookup.current;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void list({ sessionId, projectId }).then(result => {
        if (cancelled || lookup.current !== id || current.current.scope !== scope || current.current.message !== message) return;
        const suggestion = taskReferenceSuggestion(result, intent, sessionId);
        const auto = suggestion.auto;
        if (auto)
          setSelections(map => new Map(map).set(scope, { source: auto, message }));
      }).catch(() => { /* The submit action reports query failures. */ });
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [allowAuto, sessionId, projectId, scope, message, list, selected, panel, plain, skip]);

  function close() {
    lookup.current++;
    setPanel(undefined);
  }

  function setSelection(next?: { source: TaskReferenceSource; message?: string }) {
    setSelections(map => {
      const updated = new Map(map);
      if (next) updated.set(scope, next);
      else updated.delete(scope);
      return updated;
    });
  }

  function clear() {
    close();
    setSelection(undefined);
    setSkipAuto(undefined);
    setSendPlain(undefined);
  }

  function choose(source: TaskReferenceSource) {
    close();
    setSelection({ source });
    setSendPlain(undefined);
  }

  function remove() {
    close();
    setSelection(undefined);
    setSkipAuto({ scope, message });
  }

  async function open(draft?: string, otherTasks = draft === undefined || !query.sessionId) {
    const id = ++lookup.current;
    const next = { scope, message: draft, otherTasks };
    const stillHere = () => lookup.current === id && current.current.scope === scope &&
      (draft === undefined || current.current.message === draft);
    setPanel(next);
    try {
      const result = await list({ ...query, includeOtherTasks: otherTasks });
      if (!stillHere()) return;
      const intent = draft === undefined ? undefined : taskReferenceIntent(draft);
      const suggestion = taskReferenceSuggestion(result, intent, otherTasks ? undefined : query.sessionId);
      if (suggestion.auto && draft !== undefined && !here(skipAuto)) {
        setSelection({ source: suggestion.auto, message: draft });
        setPanel(undefined);
      } else {
        setPanel({ ...next, candidates: suggestion.choices, pendingTasks: result.pendingTasks });
      }
    } catch (error) {
      if (stillHere()) setPanel({ ...next, error: friendlyError(error, "无法读取本机任务记录，请重试") });
    }
  }

  function ready(text: string, hasOneExplicitFile: boolean) {
    if (panel) return false;
    const intent = taskReferenceIntent(text);
    if (selected || plain || !intent || (intent.when === "latest" && intent.target !== "reply" && hasOneExplicitFile)) return true;
    void open(text);
    return false;
  }

  function continueWithoutReference() {
    setSendPlain({ scope, message });
    close();
  }

  return { selected, panel, open, close, clear, choose, remove, ready, continueWithoutReference };
}

const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function TaskReferenceControl({ draft, disabled, openArtifact }: {
  draft: ReturnType<typeof useTaskReferenceDraft>;
  disabled: boolean;
  openArtifact: (id: string) => void;
}) {
  const { panel } = draft;
  if (!panel) return null;
  return <div className="task-references">
    <section className="task-reference-panel" aria-label="选择任务引用" onKeyDown={(event) => {
      if (event.key === "Escape") { event.stopPropagation(); draft.close(); }
    }}>
      <header><strong>{panel.message ? "这句话指哪一个？" : "引用历史任务或产物"}</strong>
        <button type="button" aria-label="关闭引用选择" onClick={draft.close}>×</button></header>
      {panel.error ? <p role="alert">{panel.error}</p> : !panel.candidates ? <p role="status">正在查找本机记录…</p>
        : panel.candidates.length ? <ul>{panel.candidates.map(item => <li key={`${item.kind}:${item.id}`}>
          <button type="button" className="task-reference-option" data-reference-id={item.id}
            disabled={disabled || item.availability !== "ready"} onClick={() => draft.choose(item)}>
            <strong>{item.title}{item.availability === "pending" ? " · 尚未生成" : item.availability === "unavailable" ? " · 不可读取" : ""}</strong>
            <small>{[item.taskTitle, item.projectName, item.at ? dateFormat.format(item.at) : undefined].filter(Boolean).join(" · ")}</small>
            {item.preview && <span>{item.preview}</span>}
          </button>
          {item.kind === "artifact" && item.availability === "ready" && <button type="button" className="task-reference-open"
            aria-label={`打开文件 ${item.title}`} onClick={() => openArtifact(item.id)}>打开</button>}
        </li>)}</ul> : !panel.pendingTasks?.length && <p role="status">没有找到可引用的记录。可以调整描述或添加本地文件。</p>}
      {Boolean(panel.pendingTasks?.length) && <ul>{panel.pendingTasks?.map(task => <li key={task.runId}>
        <button type="button" disabled><strong>{task.taskTitle}</strong>
          <small>{task.projectName ? `${task.projectName} · ` : ""}任务进行中，尚无已保存产物</small></button>
      </li>)}</ul>}
      <footer>
        {panel.error || panel.pendingTasks?.length || panel.candidates?.some(item => item.availability === "pending") ?
          <button type="button" onClick={() => void draft.open(panel.message, panel.otherTasks)}>重新查找</button> : null}
        {!panel.otherTasks && <button type="button" onClick={() => void draft.open(panel.message, true)}>查看其他任务</button>}
        {panel.message && panel.candidates?.length === 0 && !panel.pendingTasks?.length &&
          <button type="button" onClick={draft.continueWithoutReference}>不引用，继续编辑</button>}
      </footer>
    </section>
  </div>;
}
