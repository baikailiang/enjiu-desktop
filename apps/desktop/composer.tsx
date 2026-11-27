import { useEffect, useRef } from "react";

export interface InlineChip {
  key: string;
  label: string;
  onRemove: () => void;
}

export function TokenInput(props: {
  value: string;
  version: number;
  chips: InlineChip[];
  placeholder: string;
  disabled?: boolean;
  autoFocus?: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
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
      aria-label={props.placeholder}
      data-placeholder={props.placeholder}
      onInput={read}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          props.onSubmit();
        }
      }}
    />
  );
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