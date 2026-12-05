import type { ReactNode } from "react";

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
