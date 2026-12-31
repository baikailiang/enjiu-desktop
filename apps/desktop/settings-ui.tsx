import { useEffect, useRef, type ReactNode } from "react";
import { MaskIcon } from "./mask-icon";

export type SettingsNavIconName =
  | "general"
  | "connection"
  | "memory"
  | "archived"
  | "security"
  | "usage"
  | "profile";

export function SettingsNavIcon({ name }: { name: SettingsNavIconName }) {
  if (name === "profile") {
    return <MaskIcon icon="account/profile" className="settings-nav-mask" />;
  }
  if (name === "general") {
    return <MaskIcon icon="settings/general" className="settings-nav-mask" />;
  }
  if (name === "memory") {
    return <MaskIcon icon="settings/personalization" className="settings-nav-mask" />;
  }
  if (name === "usage") {
    return <MaskIcon icon="settings/model-usage" className="settings-nav-mask" />;
  }
  if (name === "security") {
    return <MaskIcon icon="settings/access-scope" className="settings-nav-mask" />;
  }
  const paths: Record<Exclude<SettingsNavIconName, "profile" | "general" | "memory" | "usage" | "security">, ReactNode> = {
    connection: (
      <>
        <path d="M10 13.5a4.5 4.5 0 0 0 6.4 0l2-2a4.5 4.5 0 0 0-6.4-6.4l-1 1" />
        <path d="M14 10.5a4.5 4.5 0 0 0-6.4 0l-2 2a4.5 4.5 0 0 0 6.4 6.4l1-1" />
      </>
    ),
    archived: (
      <>
        <path d="M4 8h16v12H4z" />
        <path d="M3 4h18v3H3z" />
        <path d="M9.5 12h5" />
      </>
    ),
  };
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name as Exclude<SettingsNavIconName, "profile" | "general" | "memory" | "usage" | "security">]}
    </svg>
  );
}

/**
 * 通用设置的分组容器。
 * 每个 SettingsSection 是一个设置分组（如“工作区”“存储”“通知”），
 * 组内用 SettingsRow 排列条目。分组不画外框，靠标题、可选说明与行分隔线区分。
 */
export function SettingsSection({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  /** 分组标题右侧的操作（如开关、导出、清空）。 */
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <div className="settings-section-text">
          <h2 className="settings-section-title">{title}</h2>
          {description && <p className="settings-section-desc">{description}</p>}
        </div>
        {actions && <div className="settings-section-actions">{actions}</div>}
      </div>
      {children && <div className="settings-group">{children}</div>}
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  detail,
  icon,
  control,
}: {
  title: ReactNode;
  description?: string;
  detail?: ReactNode;
  /** 可选的行首图标，尺寸与描边跟随设置页统一规范。 */
  icon?: ReactNode;
  control?: ReactNode;
}) {
  return (
    <div className="settings-row">
      {icon && (
        <span className="settings-row-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <div className="settings-row-main">
        <div className="settings-row-title">{title}</div>
        {description && <p className="settings-row-desc">{description}</p>}
        {detail && <div className="settings-row-detail">{detail}</div>}
      </div>
      {control && <div className="settings-row-control">{control}</div>}
    </div>
  );
}

/** 设置页危险操作的二次确认弹框，对齐蓝湖小弹框：标题、说明、右上角关闭与底部操作。 */
export function ConfirmDialog({
  title,
  description,
  busy,
  confirmLabel = "确认清空",
  onCancel,
  onConfirm,
}: {
  title: string;
  description: ReactNode;
  busy?: boolean;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="confirm-dialog"
      aria-label={title}
      onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}
      onClick={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}
    >
      <div className="confirm-dialog-inner">
        <header className="confirm-dialog-head">
          <h2>{title}</h2>
          <button type="button" className="confirm-dialog-close" aria-label="关闭" title="关闭"
            disabled={busy} onClick={onCancel}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        <p className="confirm-dialog-desc">{description}</p>
        <div className="confirm-dialog-actions">
          <button type="button" onClick={onCancel} disabled={busy}>取消</button>
          <button type="button" className="confirm-dialog-danger" onClick={onConfirm} disabled={busy}>
            {busy ? (confirmLabel.includes("清空") ? "正在清空…" : "正在处理…") : confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
