import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { pendingKindLabels, type PendingItem } from "../../packages/contracts/pending";
import { MaskIcon } from "./mask-icon";
import "./messages.css";

function formatDate(at: number) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function elapsedText(item: PendingItem) {
  const ms = item.state === "waiting" ? Date.now() - item.createdAt : item.waitedMs;
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "不到 1 分钟";
  if (minutes < 60) return minutes + " 分钟";
  const hours = Math.floor(minutes / 60);
  return hours + " 小时" + (minutes % 60 ? " " + (minutes % 60) + " 分钟" : "");
}

function stateLabel(item: PendingItem) {
  if (item.state === "waiting") return "待处理";
  if (item.state === "interrupted") return "执行已中断";
  return item.kind === "approval" ? "审批已超时" : "等待超时";
}

function MessageDescription({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const textRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    setExpanded(false);
    setOverflow(false);
  }, [text]);

  useLayoutEffect(() => {
    const node = textRef.current;
    if (!node) return;
    const check = () => {
      if (expanded) return;
      setOverflow(node.scrollWidth > node.clientWidth + 1);
    };
    check();
    const observer = new ResizeObserver(check);
    if (node.parentElement) observer.observe(node.parentElement);
    return () => observer.disconnect();
  }, [text, expanded]);

  return (
    <div className={"message-desc" + (expanded ? " expanded" : "")}>
      <span ref={textRef} className="message-desc-text">{text}</span>
      {(overflow || expanded) && (
        <button
          type="button"
          className="message-desc-toggle"
          onClick={(event) => { event.stopPropagation(); setExpanded((value) => !value); }}
        >
          {expanded ? "收起" : "展开"}
        </button>
      )}
    </div>
  );
}

export function MessagesView(props: {
  items: PendingItem[];
  isUnread: (item: PendingItem) => boolean;
  onReadItem: (item: PendingItem) => void;
  onReadAll: () => void;
  onOpenItem: (item: PendingItem) => void;
  onClose: () => void;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  const rows = [...props.items].sort((a, b) => b.createdAt - a.createdAt);
  const hasUnread = rows.some(props.isUnread);

  return (
    <section className="messages-page" aria-label="消息中心">
      <div className="messages-inner">
        <header className="messages-head">
          <h1>消息中心</h1>
          <div className="messages-head-actions">
            <button
              type="button"
              className="messages-read-all"
              disabled={!hasUnread}
              onClick={props.onReadAll}
            >
              <MaskIcon icon="message/read-all" className="messages-read-all-icon" />
              <span>全部已读</span>
            </button>
            <button
              type="button"
              className="messages-close"
              aria-label="关闭消息中心"
              title="关闭"
              onClick={props.onClose}
            >
              <img src="./icons/message/close.png" alt="" width={10} height={10} draggable={false} />
            </button>
          </div>
        </header>
        <div className="messages-list">
          {rows.map((item) => {
            const unread = props.isUnread(item);
            // 只有仍在等待用户处理的事项才提供「去处理」入口；执行已中断/等待超时无法继续处理。
            const canHandle = item.state === "waiting";
            return (
              <article
                className={"message-row" + (unread ? " unread" : "")}
                key={item.id}
                data-pending-id={item.id}
                onClick={unread ? () => props.onReadItem(item) : undefined}
              >
                <span className="message-icon">
                  <img src="./icons/message/bell.png" alt="" width={24} height={24} draggable={false} />
                  {unread && <span className="message-unread-dot" aria-label="未读" />}
                </span>
                <div className="message-main">
                  <b className="message-title" title={item.title}>{item.title}</b>
                  <MessageDescription text={(item.prompt || pendingKindLabels[item.kind] || "").trim()} />
                  <div className="message-meta">
                    <time className="message-date" dateTime={new Date(item.createdAt).toISOString()}>
                      {formatDate(item.createdAt)}
                    </time>
                    <span className="message-submeta">
                      {pendingKindLabels[item.kind]} · 等待 {elapsedText(item)}
                    </span>
                    {item.state !== "waiting" && (
                      <span className="message-state">{stateLabel(item)}</span>
                    )}
                  </div>
                </div>
                {canHandle && (
                  <button
                    type="button"
                    className="message-action"
                    onClick={(event) => { event.stopPropagation(); props.onOpenItem(item); }}
                  >
                    去处理
                  </button>
                )}
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
