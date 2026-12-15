import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import type { ProjectIcon } from "../../packages/contracts/projects";
import { WorkspaceGlyph } from "./workspace-navigation";
import {
  asDictationError,
  beginDictation,
  formatDuration,
  maxRecordingMs,
  requestDictation,
  type DictationClip,
  type DictationSession,
} from "./dictation";

export interface InlineChip {
  key: string;
  label: string;
  onRemove: () => void;
}

/** 录音开始时记下的光标位置；转写完成后优先插回这里。 */
export interface ComposerAnchor {
  range: Range;
}

/** 输入框暴露给语音输入的最小能力。 */
export interface ComposerEditor {
  capture(): ComposerAnchor | null;
  /** 插回原光标；原位置已无法定位时追加到末尾。 */
  insert(anchor: ComposerAnchor | null, text: string): "caret" | "end" | "gone";
  focus(): void;
}

type TokenInputProps = {
  value: string;
  version: number;
  chips: InlineChip[];
  placeholder: string;
  disabled?: boolean;
  autoFocus?: boolean;
  label?: string;
  inputRef?: RefObject<HTMLDivElement | null>;
  editorRef?: RefObject<ComposerEditor | null>;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** 粘贴事件里带着文件时接管；普通文本和网址仍按原样粘贴。 */
  onPasteFiles?: (files: File[]) => void;
  /** 浏览器没给出文件项时，请主进程读剪贴板里的文件列表。 */
  onPasteClipboard?: () => void;
};

/** 取剪贴板里的纯文本；只有 HTML 时降级成去掉标签的文本。 */
function clipboardText(data: DataTransfer) {
  const text = data.getData("text/plain");
  if (text) return text;
  const html = data.getData("text/html");
  if (!html) return "";
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content.textContent ?? "";
}

/** 按纯文本插入到光标处：用 insertHTML 既去掉外来样式，也让每次粘贴形成独立撤销步骤。 */
function insertPlainText(text: string) {
  const html = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r\n?/g, "\n")
    .replace(/\n/g, "<br>");
  if (document.execCommand("insertHTML", false, html)) return;
  const selection = window.getSelection();
  if (!selection?.rangeCount) return;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

export function TokenInput(props: TokenInputProps) {
  const localRef = useRef<HTMLDivElement>(null);
  const ref = props.inputRef ?? localRef;
  const text = useRef(props.value);
  const chips = useRef(props.chips);
  const remove = useRef(props.chips);
  text.current = props.value;
  chips.current = props.chips;
  remove.current = props.chips;
  const chipKey = props.chips.map((chip) => chip.key + ":" + chip.label).join("|");

  function rebuild() {
    const editor = ref.current;
    if (!editor) return;
    editor.innerHTML = "";
    if (text.current) editor.appendChild(document.createTextNode(text.current));
    for (const chip of chips.current) {
      const node = document.createElement("span");
      node.className = "tchip";
      node.contentEditable = "false";
      node.dataset.key = chip.key;
      node.appendChild(document.createTextNode(chip.label));
      const x = document.createElement("button");
      x.type = "button";
      x.textContent = "×";
      x.title = "移出这次任务";
      x.setAttribute("aria-label", "移出 " + chip.label);
      x.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const current = remove.current.find((item) => item.key === chip.key);
        current?.onRemove();
      });
      node.appendChild(x);
      editor.appendChild(node);
      editor.appendChild(document.createTextNode("\u200b"));
    }
    editor.classList.toggle("empty", !text.current && !chips.current.length);
    if (props.autoFocus || document.activeElement === editor) {
      editor.focus({ preventScroll: true });
      placeEnd(editor);
    }
  }

  function placeEnd(editor: HTMLElement) {
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  function read() {
    const editor = ref.current;
    if (!editor) return;
    const clone = editor.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".tchip").forEach((node) => node.remove());
    const value = (clone.innerText || "")
      .replace(/\u200b/g, "")
      .replace(/\u00a0/g, " ")
      .replace(/\n+$/, "");
    props.onChange(value);
    editor.classList.toggle("empty", !value && !chips.current.length);
  }

  function capture(): ComposerAnchor | null {
    const editor = ref.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount) return null;
    const node = selection.anchorNode;
    if (!node || !editor.contains(node)) return null;
    const anchor = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    // 光标落在附件/引用标签里时不作为插入点，按「定位不到」处理
    if (anchor?.closest(".tchip")) return null;
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(true);
    return { range };
  }

  function insert(anchor: ComposerAnchor | null, value: string): "caret" | "end" | "gone" {
    const editor = ref.current;
    if (!editor) return "gone";
    editor.focus({ preventScroll: true });
    // 草稿在录音期间被重建过（例如换了提示词）时，原光标节点已脱离文档，改为追加
    const original =
      anchor && editor.contains(anchor.range.startContainer) ? anchor.range.cloneRange() : null;
    // 录音期间在光标处打字会让 range 跟着扩张；重新收拢，避免插入时误删新输入的文字
    original?.collapse(true);
    const range = original ?? document.createRange();
    if (!original) {
      // 追加到正文末尾；有附件标签时插到第一个标签之前，保持「文字在前、标签在后」
      const chip = editor.querySelector(".tchip");
      if (chip) {
        range.setStartBefore(chip);
        range.collapse(true);
      } else {
        range.selectNodeContents(editor);
        range.collapse(false);
      }
    }
    range.deleteContents();
    const node = document.createTextNode(value);
    range.insertNode(node);
    const caret = document.createRange();
    caret.setStartAfter(node);
    caret.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(caret);
    read();
    editor.classList.remove("empty");
    return original ? "caret" : "end";
  }

  // 通过一层转发保持对外接口稳定，同时始终调用最新一次渲染里的闭包
  const latest = useRef({ capture, insert, focus: () => ref.current?.focus({ preventScroll: true }) });
  latest.current = { capture, insert, focus: () => ref.current?.focus({ preventScroll: true }) };
  const api = useRef<ComposerEditor>({
    capture: () => latest.current.capture(),
    insert: (anchor, value) => latest.current.insert(anchor, value),
    focus: () => latest.current.focus(),
  });

  useLayoutEffect(() => {
    if (props.editorRef) props.editorRef.current = api.current;
    return () => {
      if (props.editorRef) props.editorRef.current = null;
    };
  }, [props.editorRef]);

  useLayoutEffect(() => {
    rebuild();
  }, [chipKey, props.version]);

  return (
    <div
      ref={ref}
      className="token-input empty"
      contentEditable={!props.disabled}
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="true"
      aria-label={props.label ?? props.placeholder}
      data-placeholder={props.placeholder}
      onInput={read}
      onPaste={(event) => {
        if (props.disabled) return;
        const data = event.clipboardData;
        if (!data) return;
        const fromFiles = Array.from(data.files ?? []);
        const fromItems = fromFiles.length
          ? []
          : Array.from(data.items ?? [])
              .filter((item) => item.kind === "file")
              .map((item) => item.getAsFile())
              .filter((file): file is File => Boolean(file));
        const files = fromFiles.length ? fromFiles : fromItems;
        if (files.length && props.onPasteFiles) {
          event.preventDefault();
          props.onPasteFiles(files);
          return;
        }
        // 资源管理器复制的文件有时只留下 CF_HDROP，交给主进程按文件名读取
        if (!files.length && props.onPasteClipboard && Array.from(data.types ?? []).includes("Files")) {
          event.preventDefault();
          props.onPasteClipboard();
          return;
        }
        // 从网页、文档复制来的内容常带 white-space:nowrap 等内联样式，按原样粘贴会让文字
        // 单行向右延伸、看不全；统一转成纯文本插入，让输入框按自身宽度自动换行。
        const plain = clipboardText(data);
        if (plain) {
          event.preventDefault();
          insertPlainText(plain);
        }
      }}
      onKeyDown={(event) => {
        if (props.disabled || event.key !== "Enter" || event.nativeEvent.isComposing)
          return;
        if (event.altKey) {
          event.preventDefault();
          const selection = window.getSelection();
          if (!selection || !selection.rangeCount) return;
          const range = selection.getRangeAt(0);
          range.deleteContents();
          const br = document.createElement("br");
          range.insertNode(br);
          const anchor = document.createTextNode("\u200b");
          br.parentNode?.insertBefore(anchor, br.nextSibling);
          range.setStart(anchor, 0);
          range.collapse(true);
          selection.removeAllRanges();
          selection.addRange(range);
          read();
          return;
        }
        if (event.shiftKey) return;
        event.preventDefault();
        props.onSubmit();
      }}
    />
  );
}

export function TaskComposer({
  mode, add, approval, send, controls, selection, ownership, references, dictation, attachments, ...input
}: Omit<TokenInputProps, "chips"> & {
  mode: "ask" | "do";
  add: ReactNode;
  send: ReactNode;
  approval?: ReactNode;
  controls?: ReactNode;
  selection?: ReactNode;
  ownership?: ReactNode;
  references?: ReactNode;
  /** 附件卡片：放在输入框内部、文字编辑区下方。 */
  attachments?: ReactNode;
  /** 当前草稿编号：切换聊天或新建任务后，迟到的转写结果不得写进来。 */
  dictation?: { draft: string };
}) {
  const editorApi = useRef<ComposerEditor | null>(null);
  const voice = useDictation({
    draft: dictation?.draft,
    enabled: Boolean(dictation),
    disabled: input.disabled,
    editor: editorApi,
  });
  const editor = (
    <TokenInput
      {...input}
      onSubmit={() => {
        voice.cancel();
        input.onSubmit();
      }}
      chips={[]}
      editorRef={editorApi}
    />
  );
  return <div
    className="task-composer"
    data-mode={mode}
    // 点击发送等于结束当前草稿：先作废这次录音/转写，迟到的结果不会再插进来
    onClickCapture={(event) => {
      const node = event.target;
      if (node instanceof Element && node.closest(".send")) voice.cancel();
    }}
  >
    {mode === "ask" ? (
      <div className="askbox">
        <div className="askmain">{add}{editor}{voice.control}{send}</div>
        {attachments}
        {(approval || controls) && <div className="askmeta">{approval}{controls}</div>}
        {ownership && <div className="ownership-bar">{ownership}</div>}
      </div>
    ) : (
      <div className="docard">
        <div className="do-row">{editor}</div>
        {attachments}
        <div className="dotools">
          <div className="dotools-main">{add}{approval}{controls}</div>
          <div className="dotools-actions">{voice.control}{send}</div>
        </div>
        {ownership && <div className="ownership-bar">{ownership}</div>}
      </div>
    )}
    {selection && <div className="entry-selection">{selection}</div>}
    {references}
  </div>;
}

type DictationPhase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "recording"; startedAt: number }
  | { kind: "transcribing" }
  | { kind: "failed"; message: string; retry?: DictationClip };

function MicGlyph() {
  return (
    <svg className="dictation-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="3.4" width="6" height="10.6" rx="3" />
      <path d="M5.6 11.2a6.4 6.4 0 0 0 12.8 0M12 17.6V21M9 21h6" />
    </svg>
  );
}

/**
 * 输入框旁的语音输入：点麦克风录音，停止后交给主进程转写，结果插回草稿。
 *
 * 每次录音带一个编号，转写回来时如果草稿已经切换（换聊天、重新新建、
 * 已发送）或用户取消，就丢弃这次结果，绝不写进新的输入框。
 */
function useDictation(props: {
  draft?: string;
  enabled: boolean;
  disabled?: boolean;
  editor: RefObject<ComposerEditor | null>;
}): { control: ReactNode; cancel: () => void } {
  const [phase, setPhase] = useState<DictationPhase>({ kind: "idle" });
  const [elapsed, setElapsed] = useState(0);
  const token = useRef(0);
  const session = useRef<DictationSession | null>(null);
  const clip = useRef<DictationClip | undefined>(undefined);
  const anchor = useRef<ComposerAnchor | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  function reset() {
    setPhase((current) => (current.kind === "idle" ? current : { kind: "idle" }));
    setElapsed(0);
  }

  function cancel() {
    token.current += 1;
    session.current?.cancel();
    session.current = null;
    const active = clip.current;
    clip.current = undefined;
    anchor.current = null;
    if (active) void window.desk.dictationCancel(active.id).catch(() => undefined);
    reset();
  }

  async function upload(captured: DictationClip, current: number) {
    try {
      const text = await requestDictation(captured, props.draft ?? "");
      if (token.current !== current) return;
      props.editor.current?.insert(anchor.current, text);
      clip.current = undefined;
      anchor.current = null;
      reset();
    } catch (error) {
      if (token.current !== current) return;
      clip.current = undefined;
      const info = asDictationError(error);
      if (info.code === "cancelled") {
        reset();
        return;
      }
      setPhase({
        kind: "failed",
        message: info.message,
        retry: info.retryable ? captured : undefined,
      });
    }
  }

  async function start() {
    if (!props.enabled || props.disabled) return;
    const running = phaseRef.current.kind;
    if (running === "starting" || running === "recording" || running === "transcribing") return;
    const current = ++token.current;
    // 光标在开始录音时就记下，转写期间继续打字也不影响插入位置
    anchor.current = props.editor.current?.capture() ?? null;
    setElapsed(0);
    setPhase({ kind: "starting" });
    try {
      const started = await beginDictation();
      if (token.current !== current) {
        started.cancel();
        return;
      }
      session.current = started;
      setPhase({ kind: "recording", startedAt: started.startedAt });
    } catch (error) {
      if (token.current !== current) return;
      setPhase({ kind: "failed", message: asDictationError(error).message });
    }
  }

  async function stop() {
    const active = session.current;
    if (!active) return;
    const current = token.current;
    session.current = null;
    setPhase({ kind: "transcribing" });
    let captured: DictationClip;
    try {
      captured = await active.stop();
    } catch (error) {
      if (token.current !== current) return;
      setPhase({ kind: "failed", message: asDictationError(error).message });
      return;
    }
    if (token.current !== current) return;
    clip.current = captured;
    await upload(captured, current);
  }

  function retry() {
    const current = phaseRef.current;
    if (current.kind !== "failed" || !current.retry) return;
    const captured = current.retry;
    const next = ++token.current;
    clip.current = captured;
    setPhase({ kind: "transcribing" });
    void upload(captured, next);
  }

  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  // 切到另一条聊天 / 重新新建任务：这次录音和转写都不再属于输入框
  useEffect(() => {
    cancelRef.current();
  }, [props.draft]);

  useEffect(
    () => () => {
      token.current += 1;
      session.current?.cancel();
      session.current = null;
      const active = clip.current;
      clip.current = undefined;
      if (active) void window.desk.dictationCancel(active.id).catch(() => undefined);
    },
    [],
  );

  const startedAt = phase.kind === "recording" ? phase.startedAt : 0;
  const stopRef = useRef(stop);
  stopRef.current = stop;
  useEffect(() => {
    if (!startedAt) return;
    const tick = () => {
      const passed = Date.now() - startedAt;
      setElapsed(passed);
      if (passed >= maxRecordingMs) void stopRef.current();
    };
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  if (!props.enabled) return { control: null, cancel };

  const control = (
    <div className="dictation" data-phase={phase.kind}>
      {phase.kind === "recording" && (
        <span className="dictation-time" aria-label="录音时长">
          {formatDuration(elapsed)}
        </span>
      )}
      {phase.kind === "transcribing" && (
        <span className="dictation-note" role="status">
          正在转写…
        </span>
      )}
      {phase.kind === "failed" && (
        <span className="dictation-note error" role="alert" title={phase.message}>
          {phase.message}
        </span>
      )}
      {phase.kind === "failed" && phase.retry && (
        <button type="button" className="dictation-link" onClick={retry}>
          重试
        </button>
      )}
      {(phase.kind === "recording" || phase.kind === "transcribing") && (
        <button
          type="button"
          className="dictation-link"
          aria-label="取消本次语音输入"
          onClick={cancel}
        >
          取消
        </button>
      )}
      {phase.kind === "recording" ? (
        <button
          type="button"
          className="dictation-stop"
          aria-label="停止录音"
          title="停止录音并转成文字"
          // 不抢焦点：输入框里的光标位置要保持住，转写回来才知道插到哪
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void stop()}
        >
          <span className="dictation-stop-dot" aria-hidden="true" />
          <span>停止录音</span>
        </button>
      ) : (
        <button
          type="button"
          className="dictation-mic"
          disabled={props.disabled || phase.kind === "starting" || phase.kind === "transcribing"}
          aria-label="语音输入"
          title="语音输入：点击开始录音，说完再点停止"
          // 不抢焦点：点麦克风时输入框的光标还在原位，转写结果才能插回这里
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void start()}
        >
          {phase.kind === "starting" ? (
            <span className="dictation-spin" aria-hidden="true" />
          ) : (
            <MicGlyph />
          )}
        </button>
      )}
    </div>
  );

  return { control, cancel };
}

export function ModeSwitch(props: {
  mode: "ask" | "do";
  onChange: (mode: "ask" | "do") => void;
}) {
  return (
    <div className="mode-switch" role="group" aria-label="工作方式">
      {(
        [
          ["ask", "问一问"],
          ["do", "帮我做"],
        ] as const
      ).map(([value, label]) => (
        <button
          type="button"
          key={value}
          className={props.mode === value ? "on" : ""}
          onClick={() => props.onChange(value)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** 新建聊天与新建任务共用的归属选择：普通分组或关联本地文件夹的分组。 */
export type OwnershipChoice =
  | { kind: "none" }
  | { kind: "group"; id: string }
  | { kind: "project"; id: string };

export interface OwnershipOption {
  kind: "group" | "project";
  id: string;
  name: string;
  /** 关联本地目录的完整路径，用于悬停提示与搜索。 */
  path?: string;
  icon?: ProjectIcon;
  color?: string;
}

export function OwnershipBar(props: {
  options: OwnershipOption[];
  value: OwnershipChoice;
  disabled?: boolean;
  picking?: boolean;
  onSelect: (value: OwnershipChoice) => void;
  onCreateGroup: () => void;
  onPickFolder: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [anchor, setAnchor] = useState<{
    left: number;
    width: number;
    top?: number;
    bottom?: number;
  }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const current = props.value;
  const selected =
    current.kind === "none"
      ? undefined
      : props.options.find((item) => item.kind === current.kind && item.id === current.id);

  useEffect(() => {
    if (!open) return;
    function keydown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }
    function dismiss(event: PointerEvent) {
      const node = event.target as Node;
      if (!menu.current?.contains(node) && !trigger.current?.contains(node)) setOpen(false);
    }
    document.addEventListener("keydown", keydown);
    document.addEventListener("pointerdown", dismiss);
    return () => {
      document.removeEventListener("keydown", keydown);
      document.removeEventListener("pointerdown", dismiss);
    };
  }, [open]);

  function toggle() {
    if (open) {
      setOpen(false);
      return;
    }
    if (props.disabled) return;
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(320, Math.max(248, rect.width));
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const upward = below < 300 && above > below;
    setQuery("");
    setAnchor({
      left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
      width,
      ...(upward
        ? { bottom: Math.max(12, window.innerHeight - rect.top + 6) }
        : { top: rect.bottom + 6 }),
    });
    setOpen(true);
  }

  const text = query.trim().toLowerCase();
  const matched = props.options.filter(
    (item) =>
      !text ||
      item.name.toLowerCase().includes(text) ||
      (item.path ?? "").toLowerCase().includes(text),
  );
  const label =
    selected?.name ??
    (props.value.kind === "none" ? "选择分组" : "分组不可用");

  return (
    <div className="ownership">
      <button
        type="button"
        ref={trigger}
        className={"ownership-trigger" + (selected ? " on" : "")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={selected ? "分组：" + label + "，点击切换" : "选择分组"}
        title={selected?.path ?? label}
        disabled={props.disabled}
        onClick={toggle}
      >
        <WorkspaceGlyph icon={selected?.icon ?? "folder"} color={selected?.color} size={16} />
        <span className="ownership-name">{label}</span>
        <svg className="ownership-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor"
          strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
        </svg>
      </button>
      {selected && (
        <button
          type="button"
          className="ownership-clear"
          aria-label="清除分组选择"
          title="清除分组选择"
          disabled={props.disabled}
          onClick={() => props.onSelect({ kind: "none" })}
        >
          ×
        </button>
      )}
      {open && anchor &&
        createPortal(
          <div
            ref={menu}
            className="ownership-menu"
            role="menu"
            aria-label="选择分组"
            style={anchor}
          >
            <label className="ownership-find">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
                strokeLinecap="round" aria-hidden="true">
                <circle cx="7.2" cy="7.2" r="4.4" />
                <path d="m10.6 10.6 3 3" />
              </svg>
              <input
                type="search"
                autoFocus
                value={query}
                placeholder="搜索分组或本地路径"
                aria-label="搜索分组或本地路径"
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <div className="ownership-list">
              {matched.length ? (
                matched.map((item) => {
                  const on = current.kind !== "none" && current.kind === item.kind && current.id === item.id;
                  return (
                    <button
                      type="button"
                      key={item.kind + ":" + item.id}
                      className={"ownership-row" + (on ? " on" : "")}
                      role="menuitemradio"
                      aria-checked={on}
                      title={item.path ?? item.name}
                      onClick={() => {
                        props.onSelect({ kind: item.kind, id: item.id });
                        setOpen(false);
                      }}
                    >
                      <WorkspaceGlyph icon={item.icon ?? "folder"} color={item.color} size={16} />
                      <span className="ownership-col">
                        <span className="ownership-row-name">{item.name}</span>
                      </span>
                      {on && <span className="ownership-tick" aria-hidden="true">✓</span>}
                    </button>
                  );
                })
              ) : (
                <p className="ownership-empty">没有匹配的分组</p>
              )}
            </div>
            <div className="ownership-foot">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  props.onCreateGroup();
                }}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"
                  strokeLinecap="round" aria-hidden="true">
                  <path d="M8 3v10M3 8h10" />
                </svg>
                <span>新建分组</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={props.picking}
                onClick={() => {
                  setOpen(false);
                  props.onPickFolder();
                }}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
                  strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M1.8 4.4h4.1l1.3 1.5h7v6.4a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z" />
                </svg>
                <span>{props.picking ? "正在选择…" : "选择本地文件夹"}</span>
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
