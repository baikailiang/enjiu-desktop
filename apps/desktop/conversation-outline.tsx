import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Run } from "../../packages/contracts";
import "./conversation-outline.css";

const TICK_GAP = 14;
const TICK_TOP = 6;

export function ConversationOutline({
  turns,
  container,
}: {
  turns: Run[];
  container: React.RefObject<HTMLElement | null>;
}) {
  const [active, setActive] = useState(0),
    [hovered, setHovered] = useState<number | null>(null),
    [highlight, setHighlight] = useState<number | null>(null),
    [panelTop, setPanelTop] = useState(0);
  const tickRefs = useRef<Array<HTMLButtonElement | null>>([]),
    panel = useRef<HTMLDivElement | null>(null),
    root = useRef<HTMLDivElement | null>(null),
    closeTimer = useRef<number | null>(null);

  function clearClose() {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }

  function scheduleClose() {
    clearClose();
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setHovered(null);
      setHighlight(null);
    }, 180);
  }

  useEffect(() => () => clearClose(), []);

  const items = useMemo(
    () =>
      turns.map((run, index) => ({
        id: run.id,
        index,
        prompt: (run.prompt || "未命名任务").trim(),
      })),
    [turns],
  );

  useEffect(() => {
    if (hovered !== null && hovered >= items.length) setHovered(null);
  }, [hovered, items.length]);

  function placePanel() {
    const host = root.current,
      tick = hovered === null ? null : tickRefs.current[hovered],
      box = panel.current;
    if (!host || !tick || !box) return;
    const hostRect = host.getBoundingClientRect(),
      tickRect = tick.getBoundingClientRect(),
      max = Math.max(0, host.clientHeight - box.offsetHeight),
      desired =
        tickRect.top -
        hostRect.top +
        tickRect.height / 2 -
        box.offsetHeight / 2;
    setPanelTop(Math.max(0, Math.min(max, desired)));
  }

  useLayoutEffect(() => {
    placePanel();
    if (hovered === null) return;
    window.addEventListener("resize", placePanel);
    return () => window.removeEventListener("resize", placePanel);
  }, [hovered, items.length]);

  useEffect(() => {
    const scroller = container.current;
    if (!scroller || items.length < 2) return;
    let frame = 0;
    const read = () => {
      const nodes = Array.from(
        scroller.querySelectorAll<HTMLElement>("[data-run-id]"),
      );
      if (!nodes.length) return 0;
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8)
        return items.length - 1;
      const line = scroller.getBoundingClientRect().top + 64;
      let index = 0;
      nodes.forEach((node, i) => {
        if (node.getBoundingClientRect().top <= line) index = i;
      });
      return Math.min(index, items.length - 1);
    };
    const update = () => setActive(read());
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    update();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [container, items.length]);

  useEffect(() => {
    if (hovered === null || !panel.current) return;
    panel.current
      .querySelector<HTMLElement>('[data-outline-index="' + hovered + '"]')
      ?.scrollIntoView({ block: "nearest" });
    tickRefs.current[hovered]?.scrollIntoView({ block: "nearest" });
  }, [hovered]);

  if (items.length < 2) return null;

  function jump(index: number) {
    const item = items[index],
      scroller = container.current;
    if (!item || !scroller) return;
    const node = scroller.querySelector<HTMLElement>(
      '[data-run-id="' + CSS.escape(item.id) + '"]',
    );
    if (!node) return;
    const top =
      node.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop -
      16;
    scroller.scrollTo({ top, behavior: "smooth" });
    node.classList.add("outline-hit");
    window.setTimeout(() => node.classList.remove("outline-hit"), 1400);
    clearClose();
    setActive(index);
    setHovered(null);
    setHighlight(null);
  }

  function keydown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      clearClose();
      setHovered(null);
      setHighlight(null);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const start = hovered ?? active;
    const next = Math.max(
      0,
      Math.min(items.length - 1, start + (event.key === "ArrowDown" ? 1 : -1)),
    );
    setHovered(next);
    tickRefs.current[next]?.focus();
  }

  return (
    <div
      ref={root}
      className="conversation-outline"
      role="navigation"
      aria-label="会话任务导航"
      onMouseEnter={clearClose}
      onMouseLeave={scheduleClose}
      onFocusCapture={clearClose}
      onKeyDown={keydown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setHovered(null);
      }}
    >
      <div className="outline-ticks">
        <div
          className="outline-tick-track"
          style={{ height: TICK_TOP + (items.length - 1) * TICK_GAP + 8 }}
        >
          {items.map((item) => (
            <button
              key={item.id}
              ref={(node) => {
                tickRefs.current[item.index] = node;
              }}
              type="button"
              className={
                "outline-tick" +
                (item.index === active ? " active" : "") +
                (item.index === hovered ? " hovered" : "")
              }
              style={{ top: TICK_TOP + item.index * TICK_GAP }}
              aria-label={
                "跳到第 " +
                (item.index + 1) +
                " 个任务：" +
                item.prompt.slice(0, 40)
              }
              aria-current={item.index === active ? "true" : undefined}
              title={item.prompt}
              onMouseEnter={() => { setHighlight(null); setHovered(item.index); }}
              onFocus={() => { setHighlight(null); setHovered(item.index); }}
              onClick={() => jump(item.index)}
            />
          ))}
        </div>
      </div>
      {hovered !== null && (
        <div
          className="conversation-outline-panel"
          ref={panel}
          style={{ top: panelTop }}
          aria-label="会话任务列表"
          onMouseEnter={clearClose}
          onMouseLeave={() => setHighlight(null)}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className={
                "outline-row" +
                (item.index === (highlight ?? hovered) ? " active" : "")
              }
              data-outline-index={item.index}
              title={item.prompt}
              onMouseEnter={() => setHighlight(item.index)}
              onClick={() => jump(item.index)}
            >
              <span>{item.prompt}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
