import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { approvalModeLabels, type ApprovalMode } from "../../packages/contracts";
import "./task-approval-control.css";

const modes: ApprovalMode[] = ["always", "auto", "full"];
const descriptions: Record<ApprovalMode, string> = {
  always: "执行命令、覆盖或删除文件、访问新站点前询问",
  auto: "低风险操作直接执行，其他操作先询问",
  full: "本轮可直接访问文件、终端和网络",
};
const readDescriptions: Record<ApprovalMode, string> = {
  always: "读取消息中指定的本地资料前询问",
  auto: "直接读取明确指定的文件，读取整个目录前询问",
  full: "直接读取消息中明确指定的文件和文件夹",
};

function ModeIcon({ mode }: { mode: ApprovalMode }) {
  return <svg viewBox="0 0 16 16" width="16" height="16" fill="none"
    stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {mode === "full" ? <>
      <path d="M8 2.2 14.4 13H1.6L8 2.2Z" /><path d="M8 6v3m0 2h.01" />
    </> : mode === "always" ? <>
      <path d="M8 2 3 4v3.5c0 3 2.1 5.2 5 6.5 2.9-1.3 5-3.5 5-6.5V4L8 2Z" />
      <path d="m6 8 1.3 1.3L10 6.7" />
    </> : <>
      <circle cx="8" cy="8" r="5.7" /><path d="m7 5.7 3.3 2.3L7 10.3V5.7Z" />
    </>}
  </svg>;
}

export function TaskApprovalControl(props: {
  value: ApprovalMode;
  disabled: boolean;
  readOnly?: boolean;
  hint?: string;
  onOpen: () => void;
  onChange: (mode: ApprovalMode) => void;
}) {
  const { value, disabled, onOpen, onChange } = props;
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const visible = open && !disabled;

  useLayoutEffect(() => {
    if (!visible || !button.current || !menu.current) return;
    const trigger = button.current;
    const panel = menu.current;
    const place = () => {
      const { left, top, bottom } = trigger.getBoundingClientRect();
      const below = window.innerHeight - bottom - 16;
      const above = top - 16;
      const upward = above >= Math.min(panel.scrollHeight, 180) || above >= below;
      panel.style.maxHeight = Math.max(64, upward ? above : below) + "px";
      panel.style.left = Math.max(8, Math.min(left, window.innerWidth - panel.offsetWidth - 8)) + "px";
      panel.style.top = (upward ? top - panel.offsetHeight - 6 : bottom + 6) + "px";
    };
    place();
    panel.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node &&
        !button.current?.contains(event.target) && !menu.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [visible]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  function close() {
    setOpen(false);
    button.current?.focus();
  }

  return <>
    <button ref={button} type="button" className="task-approval-trigger" data-mode={value}
      aria-label={"操作审批：" + approvalModeLabels[value]} aria-haspopup="menu"
      title={props.hint} aria-description={props.hint}
      aria-expanded={visible} aria-controls={visible ? id : undefined} disabled={disabled}
      onKeyDown={event => {
        if (event.key === "ArrowDown" && !visible) {
          event.preventDefault();
          onOpen();
          setOpen(true);
        }
      }}
      onClick={() => {
        if (!visible) onOpen();
        setOpen(!visible);
      }}>
      <ModeIcon mode={value} />
      <span>{approvalModeLabels[value]}</span>
      <svg className="task-approval-chevron" viewBox="0 0 12 12" width="12" height="12"
        aria-hidden="true"><path d="m3 5 3 3 3-3" fill="none" stroke="currentColor" /></svg>
    </button>
    {visible && createPortal(<div ref={menu} id={id} role="menu" aria-label="操作审批" className="task-approval-menu"
      onBlur={event => {
        if (event.relatedTarget && event.relatedTarget !== button.current &&
          !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        const entries = Array.from(event.currentTarget.querySelectorAll("button"));
        const index = entries.indexOf(document.activeElement as HTMLButtonElement);
        const last = entries.length - 1;
        if (event.key === "Escape" || event.key === "Tab") {
          if (event.key === "Escape") event.preventDefault();
          close();
        } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const next = event.key === "Home" ? 0 : event.key === "End" ? last
            : (index + (event.key === "ArrowUp" ? -1 : 1) + entries.length) % entries.length;
          entries[next]?.focus();
        }
      }}>
      {modes.map(mode => <button type="button" role="menuitemradio" aria-checked={mode === value}
        tabIndex={mode === value ? 0 : -1} key={mode} data-mode={mode}
        onClick={() => { onChange(mode); close(); }}>
        <ModeIcon mode={mode} />
        <span><strong>{approvalModeLabels[mode]}</strong><small>{(props.readOnly ? readDescriptions : descriptions)[mode]}</small></span>
        {mode === value && <span className="task-approval-check" aria-hidden="true">✓</span>}
      </button>)}
    </div>, document.body)}
  </>;
}
