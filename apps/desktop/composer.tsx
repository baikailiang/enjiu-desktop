import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { MaskIcon } from "./mask-icon";
import type { ProjectIcon } from "../../packages/contracts/projects";
import {
  asDictationError,
  beginDictation,
  maxRecordingMs,
  requestDictation,
  type DictationClip,
  type DictationSession,
} from "./dictation";

export interface InlineChip {
  key: string;
  label: string;
  kind?: "skill" | "file";
  /** 与选择列表一致的图标与配色；缺省时沿用文件图标。 */
  icon?: string;
  tint?: string;
  ink?: string;
  onRemove: () => void;
}

/** 行内标签的纯文本定位；位置只用于前端展示，不进入提交内容。 */
export interface ChipTarget {
  offset: number;
  order: number;
}

/** 录音开始时记下的光标位置；转写完成后优先插回这里。 */
export interface ComposerAnchor {
  range: Range;
}

/** 输入框暴露给语音输入与行内资源的最小能力。 */
export interface ComposerEditor {
  capture(): ComposerAnchor | null;
  /** 插回原光标；原位置已无法定位时追加到末尾。 */
  insert(anchor: ComposerAnchor | null, text: string): "caret" | "end" | "gone";
  focus(): void;
  /** 读取当前正文光标对应的纯文本偏移和同位置标签顺序。 */
  captureChipTarget(): ChipTarget | null;
  /** 为目标资源登记固定插入点；null 表示回到默认末尾。 */
  placeInlineChip(key: string, target: ChipTarget | null): void;
}

type TokenInputProps = {
  value: string;
  version: number;
  chips: InlineChip[];
  inlineChips?: InlineChip[];
  inlinePlacements?: Record<string, ChipTarget>;
  onInlinePlacementsChange?: (placements: Record<string, ChipTarget>) => void;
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

type ScannedInlineChip = { node: Element; key: string; offset: number; order: number };

/** 按纯文本语义扫描输入框里的文字与行内标签，忽略零宽占位。 */
function scanInlineContent(root: Node) {
  let text = "";
  const chips: ScannedInlineChip[] = [];
  const counts = new Map<number, number>();
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += (node.nodeValue ?? "").replace(/\u200b/g, "").replace(/\u00a0/g, " ");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    if (element.classList.contains("inline-chip") || element.classList.contains("tchip")) {
      const offset = text.length;
      const order = counts.get(offset) ?? 0;
      counts.set(offset, order + 1);
      chips.push({
        node: element,
        key: element.getAttribute("data-inline-key") ?? element.getAttribute("data-key") ?? "",
        offset,
        order,
      });
      return;
    }
    if (element.tagName === "BR") {
      text += "\n";
      return;
    }
    const block = /^(DIV|P|LI)$/.test(element.tagName);
    if (block && text && !text.endsWith("\n")) text += "\n";
    for (const child of Array.from(element.childNodes)) walk(child);
    if (block && text && !text.endsWith("\n")) text += "\n";
  };
  if (root.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
    for (const child of Array.from(root.childNodes)) walk(child);
  } else if (root.nodeType === Node.ELEMENT_NODE) {
    for (const child of Array.from(root.childNodes)) walk(child);
  } else walk(root);
  return { text, chips };
}

function isZeroWidthText(node: Node | null): boolean {
  return Boolean(node && node.nodeType === Node.TEXT_NODE && (node.nodeValue ?? "").replace(/\u200b/g, "") === "");
}

function locatePlainTextPoint(editor: HTMLElement, offset: number): { node: Text; offset: number } | { parent: Node; before: Node | null } | null {
  let remaining = Math.max(0, offset);
  let result: { node: Text; offset: number } | { parent: Node; before: Node | null } | null = null;
  let fallback: { parent: Node; before: Node | null } | null = null;
  const visit = (nodes: NodeListOf<ChildNode>): boolean => {
    for (const child of Array.from(nodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const raw = child.nodeValue ?? "";
        const rawIndex = [0];
        let visible = 0;
        for (let index = 0; index < raw.length; index++) {
          if (raw[index] === "\u200b") continue;
          visible++;
          rawIndex.push(index + 1);
        }
        if (remaining <= visible) {
          result = { node: child as Text, offset: rawIndex[remaining] ?? raw.length };
          return true;
        }
        remaining -= visible;
        fallback = { parent: child.parentNode!, before: child.nextSibling };
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const element = child as Element;
        if (element.classList.contains("inline-chip") || element.classList.contains("tchip")) continue;
        if (element.tagName === "BR") {
          if (remaining === 0) {
            result = { parent: element.parentNode!, before: element };
            return true;
          }
          remaining -= 1;
          fallback = { parent: element.parentNode!, before: element.nextSibling };
          continue;
        }
        if (visit(element.childNodes)) return true;
      }
    }
    return false;
  };
  if (visit(editor.childNodes) && result) return result;
  return fallback;
}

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
  const inline = useRef(props.inlineChips ?? []);
  const inlineMode = props.inlineChips !== undefined;
  const inlineRemove = useRef(new Map<string, () => void>());
  text.current = props.value;
  chips.current = props.chips;
  remove.current = props.chips;
  inline.current = props.inlineChips ?? [];
  inlineRemove.current = new Map(inline.current.map((chip) => [chip.key, chip.onRemove]));
  const chipKey = props.chips.map((chip) => chip.key + ":" + chip.label).join("|");
  const inlineKey = inline.current.map((chip) => chip.key + ":" + chip.label + ":" + (chip.kind ?? "")).join("|");
  const pendingTargets = useRef(new Map<string, { target: ChipTarget; focus: boolean }>());
  const placements = useRef(new Map<string, ChipTarget>());
  const savedPlacements = useRef(props.inlinePlacements ?? {});
  savedPlacements.current = props.inlinePlacements ?? {};
  const lastText = useRef(props.value);
  const lastCaret = useRef<ChipTarget | null>(null);
  const composing = useRef(false);
  const removedByUser = useRef(new Set<string>());
  const mounted = useRef(false);
  const prevVersion = useRef(props.version);
  const prevChipKey = useRef(chipKey);
  const prevInlineKey = useRef(inlineKey);

  function placeEnd(editor: HTMLElement) {
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  function placeCaretAfterNode(node: Node, editor: HTMLElement) {
    let anchor: Node = node;
    if (isZeroWidthText(node.nextSibling)) anchor = node.nextSibling!;
    const range = document.createRange();
    range.setStartAfter(anchor);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    if (document.activeElement !== editor) editor.focus({ preventScroll: true });
  }

  function buildInlineChipNode(chip: InlineChip) {
    const node = document.createElement("span");
    node.className = "inline-chip";
    node.contentEditable = "false";
    node.dataset.inlineKey = chip.key;
    node.dataset.kind = chip.kind ?? "file";
    node.title = chip.label;
    const icon = document.createElement("span");
    icon.className = "inline-chip-icon";
    icon.setAttribute("aria-hidden", "true");
    if (chip.icon) {
      icon.dataset.kind = chip.kind ?? "file";
      if (chip.tint) icon.style.background = chip.tint;
      if (chip.ink) icon.style.color = chip.ink;
      const glyph = document.createElement("span");
      glyph.className = "icon-mask inline-chip-glyph";
      const source = `url("./icons/${chip.icon}.svg")`;
      glyph.style.setProperty("-webkit-mask-image", source);
      glyph.style.setProperty("mask-image", source);
      icon.appendChild(glyph);
    } else {
      icon.innerHTML = chip.kind === "skill"
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7z"/><path d="m18 16 .7 2.3L21 19l-2.3.7L18 22l-.7-2.3L15 19l2.3-.7z"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
    }
    const label = document.createElement("span");
    label.className = "inline-chip-label";
    label.textContent = chip.label;
    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "inline-chip-remove";
    removeButton.textContent = "×";
    removeButton.title = "移除引用";
    removeButton.setAttribute("aria-label", "移除 " + chip.label);
    removeButton.addEventListener("mousedown", (event) => event.preventDefault());
    removeButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (node.dataset.removing === "1") return;
      node.dataset.removing = "1";
      removedByUser.current.add(chip.key);
      inlineRemove.current.get(chip.key)?.();
    });
    node.append(icon, label, removeButton);
    return node;
  }

  function scanPlacements(editor: HTMLElement) {
    const next = new Map<string, ChipTarget>();
    for (const chip of scanInlineContent(editor).chips)
      if (chip.key) next.set(chip.key, { offset: chip.offset, order: chip.order });
    placements.current = next;
  }

  function notifyPlacements() {
    if (!props.onInlinePlacementsChange) return;
    const record: Record<string, ChipTarget> = {};
    for (const [key, target] of placements.current) record[key] = { ...target };
    props.onInlinePlacementsChange(record);
  }

  function removeInlineChipNode(node: Element, editor: HTMLElement) {
    const parent = node.parentNode;
    if (!parent) return;
    const separator = isZeroWidthText(node.nextSibling) ? node.nextSibling : null;
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const inside = Boolean(range && (node.contains(range.startContainer) || (separator && separator.contains(range.startContainer))));
    if (inside) {
      const previous = node.previousSibling;
      const fallback = document.createRange();
      if (previous && previous.nodeType === Node.TEXT_NODE) {
        fallback.setStart(previous, (previous.nodeValue ?? "").length);
      } else {
        fallback.setStart(parent, Array.from(parent.childNodes).indexOf(node as ChildNode));
      }
      fallback.collapse(true);
      node.remove();
      separator?.parentNode?.removeChild(separator);
      selection?.removeAllRanges();
      selection?.addRange(fallback);
      return;
    }
    node.remove();
    separator?.parentNode?.removeChild(separator);
  }

  function adjustPendingTargets(previous: string, current: string) {
    if (previous === current) return;
    const max = Math.min(previous.length, current.length);
    let prefix = 0;
    while (prefix < max && previous[prefix] === current[prefix]) prefix++;
    let suffix = 0;
    while (suffix < previous.length - prefix && suffix < current.length - prefix &&
      previous[previous.length - 1 - suffix] === current[current.length - 1 - suffix]) suffix++;
    const oldEnd = previous.length - suffix;
    const delta = current.length - suffix - prefix;
    for (const entry of pendingTargets.current.values()) {
      if (entry.target.offset >= oldEnd) entry.target.offset = Math.max(0, entry.target.offset + delta);
      else if (entry.target.offset > prefix) entry.target.offset = prefix;
    }
  }

  function targetForRange(editor: HTMLElement, range: Range): ChipTarget | null {
    if (!editor.contains(range.startContainer)) return null;
    const element = range.startContainer.nodeType === Node.ELEMENT_NODE
      ? range.startContainer as Element : range.startContainer.parentElement;
    if (element?.closest(".inline-chip, .tchip")) return null;
    const before = document.createRange();
    before.selectNodeContents(editor);
    try { before.setEnd(range.startContainer, range.startOffset); } catch { return null; }
    const scanned = scanInlineContent(before.cloneContents());
    const offset = scanned.text.length;
    return { offset, order: scanned.chips.filter((chip) => chip.offset === offset).length };
  }

  function rememberCaretFromSelection() {
    const editor = ref.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    const target = targetForRange(editor, range);
    if (target) lastCaret.current = target;
  }

  function insertInlineChipNode(editor: HTMLElement, chip: InlineChip, target: ChipTarget) {
    const node = buildInlineChipNode(chip);
    const separator = document.createTextNode("\u200b");
    const scanned = scanInlineContent(editor);
    const candidates = scanned.chips.filter((item) => item.offset === target.offset);
    const beforeChip = target.order < candidates.length ? candidates[target.order].node : null;
    if (beforeChip) {
      const parent = beforeChip.parentNode!;
      parent.insertBefore(node, beforeChip);
      parent.insertBefore(separator, beforeChip);
      return node;
    }
    if (candidates.length) {
      const last = candidates[candidates.length - 1].node;
      const anchor = isZeroWidthText(last.nextSibling) ? last.nextSibling! : last;
      const parent = anchor.parentNode!;
      const reference = anchor.nextSibling;
      parent.insertBefore(node, reference);
      parent.insertBefore(separator, reference);
      return node;
    }
    const point = locatePlainTextPoint(editor, target.offset);
    if (point && "node" in point) {
      const right = point.node.splitText(Math.min(point.offset, point.node.length));
      const parent = right.parentNode!;
      parent.insertBefore(node, right);
      parent.insertBefore(separator, right);
    } else if (point && "parent" in point) {
      point.parent.insertBefore(node, point.before);
      point.parent.insertBefore(separator, point.before);
    } else {
      editor.appendChild(node);
      editor.appendChild(separator);
    }
    return node;
  }

  function rebuildInline() {
    const editor = ref.current;
    if (!editor) return;
    editor.innerHTML = "";
    const value = text.current;
    const active = inline.current;
    const explicit: Array<{ chip: InlineChip; target: ChipTarget; seq: number }> = [];
    const auto: Array<{ chip: InlineChip; seq: number }> = [];
    active.forEach((chip, seq) => {
      const pending = pendingTargets.current.get(chip.key);
      if (pending) {
        explicit.push({
          chip,
          target: {
            offset: Math.max(0, Math.min(value.length, pending.target.offset)),
            order: Math.max(0, pending.target.order),
          },
          seq,
        });
        pendingTargets.current.delete(chip.key);
        return;
      }
      const saved = savedPlacements.current[chip.key];
      if (saved && saved.offset <= value.length) {
        explicit.push({
          chip,
          target: { offset: Math.max(0, saved.offset), order: Math.max(0, saved.order) },
          seq,
        });
      } else auto.push({ chip, seq });
    });
    let endOrder = explicit.filter((item) => item.target.offset === value.length).length;
    const items = [
      ...explicit,
      ...auto.map((item) => ({ chip: item.chip, target: { offset: value.length, order: endOrder++ }, seq: item.seq })),
    ].sort((a, b) => a.target.offset - b.target.offset || a.target.order - b.target.order || a.seq - b.seq);
    let cursor = 0;
    for (const item of items) {
      const point = Math.max(cursor, Math.min(value.length, item.target.offset));
      if (point > cursor) editor.appendChild(document.createTextNode(value.slice(cursor, point)));
      cursor = point;
      editor.appendChild(buildInlineChipNode(item.chip));
      editor.appendChild(document.createTextNode("\u200b"));
    }
    if (cursor < value.length) editor.appendChild(document.createTextNode(value.slice(cursor)));
    editor.classList.toggle("empty", !value && !active.length);
    lastText.current = value;
    lastCaret.current = null;
    placements.current.clear();
    scanPlacements(editor);
    notifyPlacements();
    if (props.autoFocus || document.activeElement === editor) {
      editor.focus({ preventScroll: true });
      placeEnd(editor);
    }
  }

  function syncInlineChips() {
    const editor = ref.current;
    if (!editor || composing.current) return;
    const active = inline.current;
    const activeKeys = new Set(active.map((chip) => chip.key));
    const existing = new Map<string, Element>();
    let changed = false;
    for (const node of Array.from(editor.querySelectorAll(".inline-chip"))) {
      const key = node.getAttribute("data-inline-key") ?? "";
      if (!key || !activeKeys.has(key)) {
        removeInlineChipNode(node, editor);
        changed = true;
      } else existing.set(key, node);
    }
    for (const key of Array.from(removedByUser.current)) if (!activeKeys.has(key)) removedByUser.current.delete(key);
    let focusNode: Element | null = null;
    for (const chip of active) {
      if (existing.has(chip.key) || removedByUser.current.has(chip.key)) continue;
      const pending = pendingTargets.current.get(chip.key);
      let target = pending?.target;
      if (pending) pendingTargets.current.delete(chip.key);
      if (!target) {
        const scanned = scanInlineContent(editor);
        const offset = scanned.text.length;
        target = { offset, order: scanned.chips.filter((item) => item.offset === offset).length };
      }
      const node = insertInlineChipNode(editor, chip, target);
      existing.set(chip.key, node);
      changed = true;
      if (pending?.focus) focusNode = node;
    }
    if (!changed) return;
    scanPlacements(editor);
    notifyPlacements();
    editor.classList.toggle("empty", !inline.current.length && !scanInlineContent(editor).text);
    if (focusNode && document.activeElement !== editor) placeCaretAfterNode(focusNode, editor);
  }

  function rebuildLegacy() {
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

  function rebuild() {
    if (inlineMode) rebuildInline();
    else rebuildLegacy();
  }

  function read() {
    const editor = ref.current;
    if (!editor) return;
    const clone = editor.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".tchip, .inline-chip").forEach((node) => node.remove());
    const value = (clone.innerText || "")
      .replace(/\u200b/g, "")
      .replace(/\u00a0/g, " ")
      .replace(/\n+$/, "");
    const previous = lastText.current;
    lastText.current = value;
    if (inlineMode) {
      adjustPendingTargets(previous, value);
      const activeKeys = new Set(inline.current.map((chip) => chip.key));
      for (const node of Array.from(editor.querySelectorAll(".inline-chip"))) {
        const key = node.getAttribute("data-inline-key") ?? "";
        if (!activeKeys.has(key)) removeInlineChipNode(node, editor);
      }
      const domKeys = new Set(Array.from(editor.querySelectorAll(".inline-chip")).map((node) => node.getAttribute("data-inline-key") ?? ""));
      for (const key of Array.from(removedByUser.current)) if (!activeKeys.has(key)) removedByUser.current.delete(key);
      for (const chip of inline.current) {
        if (!domKeys.has(chip.key) && !removedByUser.current.has(chip.key)) {
          removedByUser.current.add(chip.key);
          inlineRemove.current.get(chip.key)?.();
        }
      }
      scanPlacements(editor);
      notifyPlacements();
      rememberCaretFromSelection();
    }
    props.onChange(value);
    editor.classList.toggle("empty", !value && !chips.current.length && !inline.current.length);
  }

  function capture(): ComposerAnchor | null {
    const editor = ref.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount) return null;
    const node = selection.anchorNode;
    if (!node || !editor.contains(node)) return null;
    const anchor = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    // 光标落在附件/引用标签里时不作为插入点，按「定位不到」处理
    if (anchor?.closest(".tchip, .inline-chip")) return null;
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
      if (inlineMode) {
        range.selectNodeContents(editor);
        range.collapse(false);
      } else {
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

  function captureChipTarget(): ChipTarget | null {
    const editor = ref.current;
    if (!editor) return null;
    const selection = window.getSelection();
    if (selection?.rangeCount) {
      const range = selection.getRangeAt(0);
      if (editor.contains(range.startContainer)) {
        const target = targetForRange(editor, range);
        if (target) {
          lastCaret.current = target;
          return target;
        }
        return null;
      }
    }
    return lastCaret.current ? { ...lastCaret.current } : null;
  }

  function placeInlineChip(key: string, target: ChipTarget | null) {
    if (!target) {
      pendingTargets.current.delete(key);
      return;
    }
    pendingTargets.current.set(key, {
      target: { offset: Math.max(0, Math.round(target.offset)), order: Math.max(0, Math.round(target.order)) },
      focus: true,
    });
  }

  function previousMeaningful(node: Node, editor: HTMLElement): Node | null {
    let current: Node | null = node;
    while (current && current !== editor) {
      let previous = current.previousSibling;
      while (previous && isZeroWidthText(previous)) previous = previous.previousSibling;
      if (previous) return previous;
      current = current.parentNode;
    }
    return null;
  }

  function nextMeaningful(node: Node, editor: HTMLElement): Node | null {
    let current: Node | null = node;
    while (current && current !== editor) {
      let next = current.nextSibling;
      while (next && isZeroWidthText(next)) next = next.nextSibling;
      if (next) return next;
      current = current.parentNode;
    }
    return null;
  }

  function adjacentInlineChip(editor: HTMLElement, range: Range, key: string): Element | null {
    if (!range.collapsed) return null;
    const container = range.startContainer;
    let candidate: Node | null = null;
    if (key === "Backspace") {
      if (container.nodeType === Node.TEXT_NODE) {
        const before = (container.nodeValue ?? "").slice(0, range.startOffset).replace(/\u200b/g, "");
        if (!before.length) candidate = previousMeaningful(container, editor);
      } else if (container.nodeType === Node.ELEMENT_NODE) {
        const child = (container as Element).childNodes[range.startOffset - 1] ?? null;
        candidate = child ? (isZeroWidthText(child) ? previousMeaningful(child, editor) : child) : previousMeaningful(container, editor);
      }
    } else {
      if (container.nodeType === Node.TEXT_NODE) {
        const after = (container.nodeValue ?? "").slice(range.startOffset).replace(/\u200b/g, "");
        if (!after.length) candidate = nextMeaningful(container, editor);
      } else if (container.nodeType === Node.ELEMENT_NODE) {
        const child = (container as Element).childNodes[range.startOffset] ?? null;
        candidate = child ? (isZeroWidthText(child) ? nextMeaningful(child, editor) : child) : nextMeaningful(container, editor);
      }
    }
    const element = candidate?.nodeType === Node.ELEMENT_NODE
      ? candidate as Element
      : candidate?.parentElement?.closest(".inline-chip") ?? null;
    return element?.classList.contains("inline-chip") ? element : null;
  }

  // 通过一层转发保持对外接口稳定，同时始终调用最新一次渲染里的闭包
  const latest = useRef({
    capture,
    insert,
    focus: () => ref.current?.focus({ preventScroll: true }),
    captureChipTarget,
    placeInlineChip,
  });
  latest.current = {
    capture,
    insert,
    focus: () => ref.current?.focus({ preventScroll: true }),
    captureChipTarget,
    placeInlineChip,
  };
  const api = useRef<ComposerEditor>({
    capture: () => latest.current.capture(),
    insert: (anchor, value) => latest.current.insert(anchor, value),
    focus: () => latest.current.focus(),
    captureChipTarget: () => latest.current.captureChipTarget(),
    placeInlineChip: (key, target) => latest.current.placeInlineChip(key, target),
  });

  useLayoutEffect(() => {
    if (props.editorRef) props.editorRef.current = api.current;
    return () => {
      if (props.editorRef) props.editorRef.current = null;
    };
  }, [props.editorRef]);

  useLayoutEffect(() => {
    const versionChanged = props.version !== prevVersion.current;
    const inlineChanged = inlineKey !== prevInlineKey.current;
    const chipChanged = chipKey !== prevChipKey.current;
    if (!mounted.current) {
      mounted.current = true;
      prevVersion.current = props.version;
      prevChipKey.current = chipKey;
      prevInlineKey.current = inlineKey;
      rebuild();
      return;
    }
    if (versionChanged) {
      prevVersion.current = props.version;
      prevChipKey.current = chipKey;
      prevInlineKey.current = inlineKey;
      pendingTargets.current.clear();
      removedByUser.current.clear();
      lastCaret.current = null;
      rebuild();
      return;
    }
    if (inlineMode) {
      if (inlineChanged) {
        prevInlineKey.current = inlineKey;
        syncInlineChips();
      }
    } else if (chipChanged) {
      prevChipKey.current = chipKey;
      rebuild();
    }
  }, [props.version, chipKey, inlineKey, inlineMode]);

  const rememberRef = useRef(rememberCaretFromSelection);
  rememberRef.current = rememberCaretFromSelection;
  useEffect(() => {
    if (!inlineMode) return;
    const update = () => rememberRef.current();
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, [inlineMode]);

  return (
    <div
      ref={ref}
      className="token-input empty"
      data-inline={inlineMode ? "" : undefined}
      contentEditable={!props.disabled}
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="true"
      aria-label={props.label ?? props.placeholder}
      data-placeholder={props.placeholder}
      onInput={read}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => {
        composing.current = false;
        rememberCaretFromSelection();
      }}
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
        if (props.disabled || event.nativeEvent.isComposing)
          return;
        if (inlineMode && (event.key === "Backspace" || event.key === "Delete")) {
          const editor = ref.current;
          const selection = window.getSelection();
          if (editor && selection?.rangeCount) {
            const chip = adjacentInlineChip(editor, selection.getRangeAt(0), event.key);
            if (chip) {
              event.preventDefault();
              const key = chip.getAttribute("data-inline-key") ?? "";
              if (key && !removedByUser.current.has(key)) {
                removedByUser.current.add(key);
                inlineRemove.current.get(key)?.();
              }
              return;
            }
          }
        }
        if (event.key !== "Enter")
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
  mode, add, approval, send, controls, selection, ownership, references, dictation, attachments, sessionLayout,
  editorRef: externalEditorRef, entryMode, forceExpanded, ...input
}: Omit<TokenInputProps, "chips" | "editorRef"> & {
  mode: "ask" | "do";
  sessionLayout?: boolean;
  entryMode?: "new-chat" | "new-task";
  forceExpanded?: boolean;
  editorRef?: RefObject<ComposerEditor | null>;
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
  const localEditorApi = useRef<ComposerEditor | null>(null);
  const editorApi = externalEditorRef ?? localEditorApi;
  const rootRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [wrapped, setWrapped] = useState(false);
  const newChatLayout = mode === "ask" && (entryMode === "new-chat" || sessionLayout);
  const expanded = newChatLayout && (Boolean(forceExpanded) || wrapped);
  const voice = useDictation({
    draft: dictation?.draft,
    enabled: Boolean(dictation),
    disabled: input.disabled,
    maskIcon: Boolean(entryMode || sessionLayout),
    editor: editorApi,
  });
  useLayoutEffect(() => {
    if (!newChatLayout) {
      setWrapped(false);
      return;
    }
    const root = rootRef.current;
    const measure = measureRef.current;
    if (!root || !measure) return;
    const check = () => {
      const box = root.querySelector<HTMLElement>(".askbox");
      if (!box) return;
      const style = getComputedStyle(box);
      const innerWidth = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const widthOf = (selector: string, fallback: number) =>
        root.querySelector<HTMLElement>(selector)?.getBoundingClientRect().width || fallback;
      const plus = widthOf(".asktools-main .plusbtn", 32);
      const voiceWidth = widthOf(".asktools-end .dictation", 32);
      const sendWidth = widthOf(".asktools-end .send", 32);
      const gap = 6;
      const compactEditorWidth = Math.max(72, innerWidth - plus - voiceWidth - sendWidth - gap * 3);
      measure.style.width = compactEditorWidth + "px";
      measure.textContent = input.value || " ";
      const lineHeight = parseFloat(getComputedStyle(measure).lineHeight) || 22;
      const editorEl = root.querySelector<HTMLElement>(".token-input");
      const hasVisibleContent = Boolean(input.value.trim() || (editorEl?.textContent ?? "").replace(/\u200b/g, "").trim());
      const hardBreak = hasVisibleContent && (
        input.value.includes("\n") ||
        (editorEl?.innerText ?? "").includes("\n") ||
        Boolean(editorEl?.querySelector("br, div"))
      );
      const wraps = hardBreak || measure.getBoundingClientRect().height > lineHeight + 1;
      setWrapped((current) => current === wraps ? current : wraps);
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(root);
    return () => observer.disconnect();
  }, [newChatLayout, input.value, forceExpanded, expanded]);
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
  const recordingSlot = Boolean(voice.recording);
  return <div
    ref={rootRef}
    className="task-composer"
    data-mode={mode}
    data-entry-layout={newChatLayout ? "new-chat" : undefined}
    data-entry-surface={sessionLayout ? "" : undefined}
    data-session-layout={sessionLayout ? "" : undefined}
    // 点击发送等于结束当前草稿：先作废这次录音/转写，迟到的结果不会再插进来
    onClickCapture={(event) => {
      const node = event.target;
      if (node instanceof Element && node.closest(".send")) voice.cancel();
    }}
  >
    {newChatLayout ? (
      <>
        <div className={"askbox " + (expanded ? "expanded" : "compact")}
          data-expanded={expanded ? "" : undefined} data-compact={expanded ? undefined : ""}>
          <div className="asked">{editor}{attachments}</div>
          <div className="asktools-main">{add}{approval}{controls}</div>
          <div className="asktools-end">
            {voice.recording ?? voice.control}
            {recordingSlot ? voice.stopControl : send}
          </div>
        </div>
        {ownership && <div className="ownership-bar">{ownership}</div>}
      </>
    ) : sessionLayout ? (
      <div className="docard">
        <div className="do-row">{editor}</div>
        {attachments}
        <div className="dotools">
          <div className="dotools-main">{add}{approval}{controls}</div>
          <div className="dotools-actions">
            {voice.recording ?? voice.control}
            {recordingSlot ? voice.stopControl : send}
          </div>
        </div>
        {ownership && <div className="ownership-bar">{ownership}</div>}
      </div>
    ) : mode === "ask" ? (
      <div className="askbox">
        <div className="askmain">
          {add}{editor}{voice.recording ?? voice.control}
          {recordingSlot ? voice.stopControl : send}
        </div>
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
          <div className="dotools-actions">
            {voice.recording ?? voice.control}
            {recordingSlot ? voice.stopControl : send}
          </div>
        </div>
        {ownership && <div className="ownership-bar">{ownership}</div>}
      </div>
    )}
    {selection && <div className="entry-selection">{selection}</div>}
    {references}
    {newChatLayout && <span ref={measureRef} className="ask-measure" aria-hidden="true" />}
  </div>;
}

type DictationPhase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "recording"; startedAt: number }
  | { kind: "transcribing" }
  | { kind: "failed"; message: string; retry?: DictationClip };

function MicGlyph({ mask }: { mask?: boolean }) {
  if (mask) return <MaskIcon icon="composer/composer-mic" className="dictation-glyph" />;
  return (
    <svg className="dictation-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="3.4" width="6" height="10.6" rx="3" />
      <path d="M5.6 11.2a6.4 6.4 0 0 0 12.8 0M12 17.6V21M9 21h6" />
    </svg>
  );
}

const dictationWaveHeights = [10, 18, 7, 22, 13, 20, 9, 16];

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
  maskIcon?: boolean;
  editor: RefObject<ComposerEditor | null>;
}): { control: ReactNode; recording: ReactNode; stopControl: ReactNode; cancel: () => void } {
  const [phase, setPhase] = useState<DictationPhase>({ kind: "idle" });
  const token = useRef(0);
  const session = useRef<DictationSession | null>(null);
  const clip = useRef<DictationClip | undefined>(undefined);
  const anchor = useRef<ComposerAnchor | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  function reset() {
    setPhase((current) => (current.kind === "idle" ? current : { kind: "idle" }));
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
      if (info.code === "cancelled" || info.code === "empty") {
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
      const info = asDictationError(error);
      if (info.code === "empty") {
        reset();
        return;
      }
      setPhase({ kind: "failed", message: info.message });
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
      if (Date.now() - startedAt >= maxRecordingMs) void stopRef.current();
    };
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  useEffect(() => {
    if (phase.kind !== "failed") return;
    const timer = window.setTimeout(() => {
      setPhase((current) => (current.kind === "failed" ? { kind: "idle" } : current));
    }, 8_000);
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (!props.enabled) return { control: null, recording: null, stopControl: null, cancel };

  const recording = phase.kind === "recording" ? (
    <div className="dictation is-recording" data-phase="recording">
      <div className="dictation-wave" aria-hidden="true">
        <div className="dictation-wave-track">
          {[0, 1].map((copy) => (
            <span className="dictation-wave-set" key={copy}>
              {dictationWaveHeights.map((height, index) => (
                <i key={index} className="dictation-wave-bar" style={{ height }} />
              ))}
            </span>
          ))}
        </div>
      </div>
    </div>
  ) : null;

  const stopControl = phase.kind === "recording" ? (
    <button
      type="button"
      className="dictation-stop"
      aria-label="停止录音"
      title="停止录音并转成文字"
      // 不抢焦点：输入框里的光标位置要保持住，转写回来才知道插到哪
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void stop()}
    >
      <span className="dictation-stop-square" aria-hidden="true" />
    </button>
  ) : null;

  const control = phase.kind === "recording" ? null : (
    <div className="dictation" data-phase={phase.kind}>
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
      {phase.kind === "failed" && (
        <button type="button" className="dictation-link" aria-label="关闭语音输入提示" onClick={reset}>
          关闭
        </button>
      )}
      {phase.kind === "transcribing" && (
        <button
          type="button"
          className="dictation-link"
          aria-label="取消本次语音输入"
          onClick={cancel}
        >
          取消
        </button>
      )}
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
          <MicGlyph mask={props.maskIcon} />
        )}
      </button>
    </div>
  );

  return { control, recording, stopControl, cancel };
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
  /** 对应侧栏分组是否展开，用于显示与侧栏一致的文件夹状态图标。 */
  expanded?: boolean;
}

export function OwnershipBar(props: {  options: OwnershipOption[];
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
        {selected
          ? <MaskIcon icon={selected.expanded ? "sidebar/folder-expand" : "sidebar/folder-collapse"} className="ownership-glyph" />
          : <MaskIcon icon="composer/picker-group" className="ownership-glyph" />}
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
              <MaskIcon icon="composer/picker-search" />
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
                      <MaskIcon icon={item.expanded ? "sidebar/folder-expand" : "sidebar/folder-collapse"} className="ownership-glyph" />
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
                <MaskIcon icon="composer/composer-add" />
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
                <MaskIcon icon="composer/picker-folder-collapse" />
                <span>{props.picking ? "正在选择…" : "选择本地文件夹"}</span>
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

export function ReadonlyOwnership(props: {
  kind: "group" | "project" | "none";
  name: string;
  path?: string;
  expanded?: boolean;
}) {
  return (
    <div className="ownership is-readonly">
      <span className="ownership-readonly" title={props.path ?? props.name}>
        <MaskIcon
          icon={props.kind === "none"
            ? "composer/picker-group"
            : props.expanded ? "sidebar/folder-expand" : "sidebar/folder-collapse"}
          className="ownership-glyph"
        />
        <span className="ownership-name">{props.name}</span>
      </span>
    </div>
  );
}
