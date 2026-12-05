import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

export interface InlineChip {
  key: string;
  label: string;
  onRemove: () => void;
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
  onChange: (value: string) => void;
  onSubmit: () => void;
};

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
  mode, add, approval, send, controls, selection, references, ...input
}: Omit<TokenInputProps, "chips"> & {
  mode: "ask" | "do";
  add: ReactNode;
  send: ReactNode;
  approval?: ReactNode;
  controls?: ReactNode;
  selection?: ReactNode;
  references?: ReactNode;
}) {
  const editor = <TokenInput {...input} chips={[]} />;
  return <div className="task-composer" data-mode={mode}>
    {mode === "ask" ? (
      <div className="askbox">
        <div className="askmain">{add}{editor}{send}</div>
        {controls && <div className="askmeta">{controls}</div>}
      </div>
    ) : (
      <div className="docard">
        <div className="do-row">{editor}</div>
        <div className="dotools">{add}{approval}{controls}<span className="askgrow" />{send}</div>
      </div>
    )}
    {selection && <div className="entry-selection">{selection}</div>}
    {references}
  </div>;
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
