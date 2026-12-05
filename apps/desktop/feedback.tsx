import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import "./feedback.css";

export type FeedbackTone = "success" | "error" | "info";

const FeedbackContext = createContext<{ notify: (text: string, tone?: FeedbackTone) => void } | null>(null);

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ text: string; tone: FeedbackTone; id: number } | null>(null);
  const nextId = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastRef = useRef<HTMLDivElement>(null);

  const notify = useCallback((text: string, tone: FeedbackTone = "success") => {
    const clean = String(text ?? "").trim();
    if (!clean) return;
    setToast({ text: clean, tone, id: ++nextId.current });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), tone === "error" ? 6000 : 3200);
  }, []);

  useEffect(() => {
    if (!toast) return;
    try {
      toastRef.current?.showPopover();
    } catch {
      // popover 不受支持时保持普通固定定位
    }
  }, [toast]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return (
    <FeedbackContext.Provider value={{ notify }}>
      {children}
      {toast && (
        <div ref={toastRef} popover="manual" className={"feedback-toast " + toast.tone} role="status" aria-live="polite" key={toast.id}>
          <span className="feedback-toast-icon" aria-hidden="true">
            {toast.tone === "success" ? "✓" : toast.tone === "error" ? "!" : "i"}
          </span>
          <span>{toast.text}</span>
        </div>
      )}
    </FeedbackContext.Provider>
  );
}

export function useFeedback() {
  const ctx = useContext(FeedbackContext);
  if (!ctx) throw new Error("FeedbackProvider 未挂载");
  return ctx;
}

export function InlineMessage(props: {
  tone?: "error" | "warning" | "info" | "success";
  action?: { label: string; onClick: () => void };
  className?: string;
  children: ReactNode;
}) {
  const tone = props.tone ?? "error";
  return (
    <div
      className={"feedback-inline " + tone + (props.className ? " " + props.className : "")}
      role={tone === "error" || tone === "warning" ? "alert" : "status"}
    >
      <span className="feedback-inline-text">{props.children}</span>
      {props.action && (
        <button type="button" className="feedback-inline-action" onClick={props.action.onClick}>
          {props.action.label}
        </button>
      )}
    </div>
  );
}

export function StatusText(props: {
  tone?: "muted" | "info" | "warning" | "danger";
  as?: "p" | "span" | "div";
  className?: string;
  children: ReactNode;
}) {
  const Tag = props.as ?? "p";
  return (
    <Tag className={"status-text " + (props.tone ?? "muted") + (props.className ? " " + props.className : "")} role="status">
      {props.children}
    </Tag>
  );
}

export function StatusBadge(props: {
  tone?: "success" | "info" | "warning" | "danger";
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={"status-badge " + (props.tone ?? "info") + (props.className ? " " + props.className : "")} role="status">
      {props.children}
    </span>
  );
}

export function EmptyState(props: {
  compact?: boolean;
  tone?: "muted" | "error";
  className?: string;
  action?: { label: string; onClick: () => void; primary?: boolean };
  children: ReactNode;
}) {
  return (
    <div
      className={
        "feedback-empty" +
        (props.compact ? " compact" : "") +
        (props.tone === "error" ? " error" : "") +
        (props.className ? " " + props.className : "")
      }
    >
      {props.children}
      {props.action && (
        <button type="button" className={props.action.primary ? "primary" : undefined} onClick={props.action.onClick}>
          {props.action.label}
        </button>
      )}
    </div>
  );
}

export function HelpText(props: {
  as?: "div" | "span" | "p";
  className?: string;
  children: ReactNode;
}) {
  const Tag = props.as ?? "div";
  return <Tag className={"feedback-help" + (props.className ? " " + props.className : "")}>{props.children}</Tag>;
}

export function friendlyError(
  error: unknown,
  fallback = "操作未能完成，请稍后重试。",
) {
  let text =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  text = text
    .replace(/^Error invoking remote method '[^']*':\s*/i, "")
    .replace(/^(?:Error|TypeError|RangeError|ReferenceError|SyntaxError):\s*/i, "")
    .trim();
  if (!text) return fallback;
  if (/技能包格式|enjiu-skill-1|格式不支持/i.test(text))
    return "技能包格式不正确，请选择包含 SKILL.md 的目录，或本应用导出的技能包文件。";
  if (/SKILL\.md/i.test(text) && /ENOENT|no such file|not found|lstat/i.test(text))
    return "没有找到 SKILL.md，请重新选择技能目录。";
  if (/Unexpected token|JSON\.parse|JSON 格式/i.test(text))
    return "技能包内容不是有效 JSON，请重新选择或重新导出。";
  if (/(?:[A-Za-z]:\\|\/Users\/|\/home\/)/.test(text)) return fallback;
  if (/企业访问令牌|企业连接.*(未配置|未设置)/i.test(text))
    return "企业连接尚未配置，请先在“设置 → 连接”中填写企业访问令牌，再选择知识库。";
  if (/企业 API.*HTTPS|HTTPS.*企业 API/i.test(text))
    return "企业 API 地址需使用 HTTPS，请在“设置 → 连接”中检查企业 API 根地址。";
  if (/企业 API 地址无效/.test(text))
    return "企业 API 地址无效，请在“设置 → 连接”中检查企业 API 根地址。";
  if (
    /知识库访问失败|知识库列表格式|知识库.*格式|知识库.*异常|检索结果格式|文档列表格式|规则分块格式|HTTP \d{3}/.test(
      text,
    )
  )
    return "企业知识库暂时无法访问，请检查企业连接和知识库权限后重试。";
  if (/(模型\s*)?API Key/i.test(text) && /设置|配置|填写|未/.test(text))
    return "尚未配置模型 API Key，请先在“设置 → 连接”中完成配置。";
  if (
    /fetch failed|ECONN|ENOTFOUND|socket hang up|网络请求|网络连接|请求超时|连接超时|NetworkError|net::ERR/i.test(
      text,
    )
  )
    return "网络请求未完成，请检查网络或企业连接后重试。";
  if (!/[\u4e00-\u9fff]/.test(text)) return fallback;
  if (
    /Error invoking remote method|TypeError|ReferenceError|SyntaxError|RangeError|ELECTRON|IPC|SQLITE|ENOENT|EACCES|node:|file:\/\/|at .*:\d+:\d+|请求编号冲突|工作区未授权|会话与工作区不匹配|工具或参数不受支持|助手配置无效|助手不存在/.test(
      text,
    )
  )
    return fallback;
  return text;
}
