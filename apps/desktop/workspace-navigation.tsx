import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ConversationGroup, Session } from "../../packages/contracts";
import { projectColors, projectIcons, type Project, type ProjectDetails, type ProjectIcon, type ProjectRootPick } from "../../packages/contracts/projects";
import "./workspace-navigation.css";
import { MaskIcon } from "./mask-icon";
import { displayPath } from "./display-path";
import { InlineMessage, friendlyError } from "./feedback";

const icons: Record<ProjectIcon, { name: string; path: string }> = {
  folder: { name: "文件夹", path: "M3 19V5h6l2 2h10v12z" },
  briefcase: { name: "公文包", path: "M3 7h18v13H3zM8 7V4h8v3M3 12h18M10 12v2h4v-2" },
  book: { name: "图书", path: "M12 5v15M3 4h5l4 2 4-2h5v14h-5l-4 2-4-2H3z" },
  note: { name: "文档", path: "M5 3h10l4 4v14H5zM14 3v5h5M8 12h8M8 16h8" },
  chart: { name: "图表", path: "M4 4v16h16M8 16v-4m4 4V8m4 8V5" },
  grid: { name: "方格", path: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" },
  star: { name: "星标", path: "m12 3 2.8 6 6.6.8-4.8 4.6 1.2 6.6-5.8-3.2-5.8 3.2 1.2-6.6-4.8-4.6 6.6-.8z" },
  tag: { name: "标签", path: "M3 4h8l10 10-7 7L3 10zM7 8h.01" },
  heart: { name: "爱心", path: "M12 20 4 12c-5-5 2-11 8-5 6-6 13 0 8 5z" },
  flag: { name: "旗帜", path: "M5 22V3h13l-2 4 2 4H5" },
  globe: { name: "地球", path: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0zM3 12h18M12 3c-4 4-4 14 0 18 4-4 4-14 0-18z" },
  spark: { name: "星光", path: "M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z" },
  rocket: { name: "火箭", path: "M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09zM12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2zM9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" },
  bulb: { name: "灯泡", path: "M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V18h6v-1.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z" },
};

export function WorkspaceGlyph({ icon = "folder", color, size = 18 }: { icon?: ProjectIcon; color?: string; size?: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color }}>
    <path d={icons[icon].path} />
  </svg>;
}

export function BatchSelectCheck(props: {
  checked: boolean;
  indeterminate?: boolean;
  label: string;
  className?: string;
  onChange: () => void;
}) {
  return <input
    type="checkbox"
    className={("batch-check " + (props.className ?? "")).trim()}
    aria-label={props.label}
    checked={props.checked}
    ref={(el) => { if (el) el.indeterminate = Boolean(props.indeterminate); }}
    onChange={props.onChange}
  />;
}

type GroupMenuItem =
  | { label: string; icon: string; action: () => void; disabled?: boolean; danger?: boolean }
  | { divider: true };

export type SidebarTaskState = { status?: string; unread?: boolean; terminal?: string };

function TaskStateMark({ state }: { state?: SidebarTaskState }) {
  if (!state) return null;
  if (state.status) {
    if (state.status === "queued")
      return <span className="sidebar-task-mark queued" title="排队中" aria-hidden="true">
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="8" r="5.6" /><path d="M8 4.8V8l2.2 1.3" />
        </svg>
      </span>;
    if (state.status === "waiting")
      return <span className="sidebar-task-mark waiting" title="等待确认" aria-hidden="true">
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="8" r="5.8" /><path d="M8 4.8v3.6" /><circle cx="8" cy="11.2" r=".7" fill="currentColor" stroke="none" />
        </svg>
      </span>;
    const stopping = state.status === "cancelling";
    return <span className={"sidebar-task-mark running" + (stopping ? " stopping" : "")}
      title={stopping ? "正在停止" : "执行中"} aria-hidden="true">
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
        <path d="M8 2.2a5.8 5.8 0 1 1-5.8 5.8" />
      </svg>
    </span>;
  }
  if (state.unread)
    return <span className="sidebar-task-mark unread" title="有未查看的结果" aria-hidden="true"><i /></span>;
  if (state.terminal === "failed")
    return <span className="sidebar-task-mark failed" title="任务失败" aria-hidden="true">
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="8" cy="8" r="5.6" /><path d="m6.1 6.1 3.8 3.8m0-3.8-3.8 3.8" />
      </svg>
    </span>;
  if (state.terminal === "cancelled")
    return <span className="sidebar-task-mark stopped" title="任务已停止" aria-hidden="true">
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="8" cy="8" r="5.6" /><rect x="6" y="6" width="4" height="4" rx=".7" />
      </svg>
    </span>;
  if (state.terminal === "interrupted")
    return <span className="sidebar-task-mark interrupted" title="任务待重试" aria-hidden="true">
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12.8 8A4.8 4.8 0 1 1 11.4 4.6" /><path d="M11.4 2.6v2.6H8.8" />
      </svg>
    </span>;
  return null;
}

function updatedText(at?: number) {
  if (!at) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const now = new Date();
  const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const today = startOfDay(now);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (startOfDay(date) === today) return `今天 ${clock}`;
  if (startOfDay(date) === yesterday.getTime()) return `昨天 ${clock}`;
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
}

/** 最近任务悬停时间：1 天内显示几小时前，超过 1 天显示 yyyy-MM-dd。 */
function recentTimeText(at?: number) {
  if (!at) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const elapsed = Date.now() - at;
  if (elapsed < 24 * 60 * 60 * 1000) {
    return Math.max(1, Math.floor(elapsed / 3_600_000)) + "小时前";
  }
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function hoverUpdatedText(at?: number) {
  if (!at) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function SidebarTaskButton({ task, selected, detail, indicator, updatedAt, pinned, relativeTime,
  detailsOnHover, onSelect,
  batchMode, batchSelected, onBatchToggle }: {
  task: Session; selected: boolean; detail?: string; indicator?: SidebarTaskState; updatedAt?: number;
  pinned?: boolean; relativeTime?: boolean; detailsOnHover?: boolean; onSelect: () => void;
  batchMode?: boolean; batchSelected?: boolean; onBatchToggle?: () => void;
}) {
  const title = task.title || "未命名任务";
  const updated = relativeTime ? recentTimeText(updatedAt) : updatedText(updatedAt);
  const hoverDetails = Boolean(relativeTime || detailsOnHover);
  const [hoverInfo, setHoverInfo] = useState<{ left: number; top: number }>();

  useEffect(() => {
    if (!hoverInfo) return;
    const hide = () => setHoverInfo(undefined);
    window.addEventListener("resize", hide);
    window.addEventListener("scroll", hide, true);
    return () => {
      window.removeEventListener("resize", hide);
      window.removeEventListener("scroll", hide, true);
    };
  }, [hoverInfo]);

  const showHoverInfo = (target: HTMLElement) => {
    if (!hoverDetails || batchMode) return;
    const rect = target.getBoundingClientRect();
    const width = 220;
    const height = 103;
    const gap = 8;
    let left = rect.right + gap;
    if (left + width > window.innerWidth - 8) left = Math.max(8, rect.left - width - gap);
    const top = Math.min(Math.max(8, rect.top + rect.height / 2 - height / 2), window.innerHeight - height - 8);
    setHoverInfo({ left, top });
  };

  return <>
    <button type="button" className={"sidebar-task" + (selected && !batchMode ? " current" : "") + (batchMode ? " batch" : "")}
      title={hoverDetails ? undefined : updated ? `${title}\n最近更新：${updated}` : title}
      aria-current={selected && !batchMode ? "page" : undefined}
      aria-pressed={batchMode ? Boolean(batchSelected) : undefined}
      onMouseEnter={(event) => showHoverInfo(event.currentTarget)}
      onMouseLeave={() => setHoverInfo(undefined)}
      onFocus={(event) => showHoverInfo(event.currentTarget)}
      onBlur={() => setHoverInfo(undefined)}
      onClick={() => {
        setHoverInfo(undefined);
        if (batchMode) onBatchToggle?.();
        else onSelect();
      }}>
      {batchMode && <span className={"sidebar-task-check" + (batchSelected ? " on" : "")} aria-hidden="true">{batchSelected ? "✓" : ""}</span>}
      <span className="sidebar-task-copy">
        <b>{title}</b>
        {detail && <small>{detail}</small>}
      </span>
      {relativeTime && updated && <small className="sidebar-task-time" aria-hidden="true">{updated}</small>}
      {!batchMode && pinned && <span className="sidebar-task-pin" title="已置顶" aria-label="已置顶"><PinGlyph /></span>}
      {!batchMode && <TaskStateMark state={indicator} />}
    </button>
    {hoverInfo && hoverDetails && !batchMode && createPortal(
      <div className="recent-task-hover" role="tooltip" style={{ left: hoverInfo.left, top: hoverInfo.top }}>
        <div className="recent-task-hover-title">{title}</div>
        <div className="recent-task-hover-row">
          <MaskIcon icon="sidebar/local-computer" className="recent-task-hover-icon" />
          <span>本地电脑</span>
        </div>
        <div className="recent-task-hover-row">
          <MaskIcon icon="sidebar/update-date" className="recent-task-hover-icon" />
          <span>更新于 {hoverUpdatedText(updatedAt) || "—"}</span>
        </div>
      </div>,
      document.body,
    )}
  </>;
}

function PinGlyph() {
  return <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9.8 2.2 13.8 6.2l-1.4 1.4.8 2.6-2.6-.8-1.4 1.4-3.2-3.2 1.4-1.4-.8-2.6 2.6.8z" />
    <path d="m6 10-2.6 2.6" />
  </svg>;
}

function GroupStateMarks({ sessions, states }: {
  sessions: Session[]; states?: ReadonlyMap<string, SidebarTaskState>;
}) {
  const list = sessions.map(task => states?.get(task.id)).filter((state): state is SidebarTaskState => Boolean(state));
  const waiting = list.some(state => state.status === "waiting");
  const running = list.some(state => state.status && state.status !== "waiting");
  const unread = list.some(state => state.unread);
  if (!waiting && !running && !unread) return null;
  return <span className="group-state-marks">
    {waiting && <TaskStateMark state={{ status: "waiting" }} />}
    {running && <TaskStateMark state={{ status: "running" }} />}
    {unread && <TaskStateMark state={{ unread: true }} />}
  </span>;
}

function AnchoredPopover({ anchor, label, className, onClose, children }: {
  anchor: HTMLElement; label: string; className?: string; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [pos, setPos] = useState(() => {
    const rect = anchor.getBoundingClientRect();
    return { top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) };
  });
  // 贴着触发按钮显示：下方放不下时翻到按钮上方，始终紧邻「···」。
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const rect = anchor.getBoundingClientRect();
    const height = node.getBoundingClientRect().height;
    const below = window.innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    const top = height <= below || below >= above
      ? rect.bottom + 4
      : Math.max(8, rect.top - height - 4);
    setPos({ top, right: Math.max(8, window.innerWidth - rect.right) });
  }, [anchor]);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const sidebar = anchor.closest(".sidebar-history");
    function dismiss(event: PointerEvent) {
      const node = event.target as Node;
      if (!ref.current?.contains(node) && !anchor.contains(node)) close.current();
    }
    function keydown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close.current();
      anchor.focus();
    }
    const hide = () => close.current();
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", keydown);
    sidebar?.addEventListener("scroll", hide);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", keydown);
      sidebar?.removeEventListener("scroll", hide);
      window.removeEventListener("resize", hide);
    };
  }, [anchor]);
  return createPortal(<div ref={ref} className={"workspace-popover" + (className ? " " + className : "")}
    role="menu" aria-label={label} style={pos}>
    {children}
  </div>, document.body);
}

export function SessionRow({ task, selected, indicator, updatedAt, relativeTime, detailsOnHover, onSelect, onPin, onRename, onOpenFolder, onArchive, onDelete,
  batchMode, batchSelected, onBatchEnter, onBatchToggle }: {
  task: Session; selected: boolean; indicator?: SidebarTaskState; updatedAt?: number; relativeTime?: boolean;
  detailsOnHover?: boolean; onSelect: () => void; onPin: () => void; onRename: () => void; onOpenFolder: () => void;
  onArchive: () => void; onDelete: () => void;
  batchMode?: boolean; batchSelected?: boolean; onBatchEnter?: () => void; onBatchToggle?: () => void;
}) {
  const [menu, setMenu] = useState<HTMLButtonElement>();
  const title = task.title || "未命名任务";
  const items: GroupMenuItem[] = [
    { label: task.pinnedAt ? "取消置顶" : "置顶", icon: task.pinnedAt ? "sidebar/unpin" : "sidebar/pin", action: onPin },
    { label: "重命名", icon: "sidebar/rename", action: onRename },
    { divider: true },
    { label: "打开目录", icon: "sidebar/folder-expand", action: onOpenFolder },
    ...(onBatchEnter ? [{ label: "批量操作", icon: "sidebar/batch", action: onBatchEnter }] : []),
    { divider: true },
    { label: "归档", icon: "sidebar/archive", action: onArchive },
    { label: "删除任务", icon: "sidebar/delete", action: onDelete, danger: true },
  ];
  return <div className="sidebar-session-row">
    <SidebarTaskButton task={task} selected={selected} indicator={indicator} updatedAt={updatedAt}
      relativeTime={relativeTime} detailsOnHover={detailsOnHover} pinned={Boolean(task.pinnedAt)} onSelect={onSelect}
      batchMode={batchMode} batchSelected={batchSelected} onBatchToggle={onBatchToggle} />
    {!batchMode && <button type="button" className="sidebar-session-more" title="更多操作"
      aria-label={title + " 的更多操作"} aria-expanded={Boolean(menu)}
      onClick={(event) => setMenu(menu ? undefined : event.currentTarget)}>
      <MaskIcon icon="sidebar/more" className="sidebar-more-icon" />
    </button>}
    {menu && !batchMode && <AnchoredPopover anchor={menu} label={title + " 的任务操作"}
      className="groups-popover" onClose={() => setMenu(undefined)}>
      {items.map((item, index) => "divider" in item
        ? <hr key={"divider:" + index} className="popover-divider" />
        : <button key={item.label} type="button"
            className={item.danger ? "danger" : undefined}
            onClick={() => {
              setMenu(undefined);
              item.action();
            }}>
            <MaskIcon icon={item.icon} className="workspace-popover-icon" />
            <span>{item.label}</span>
          </button>)}
    </AnchoredPopover>}
  </div>;
}

/**
 * 侧栏「分组」：普通分组与关联本地文件夹的分组共用一张列表，
 * 普通分组保留置顶、改名等操作，文件夹分组保留打开目录、编辑和归档。
 */
export function GroupTree(props: {
  groups: ConversationGroup[];
  projects: Project[];
  sessions: Session[];
  open: boolean;
  compact: boolean;
  expandedGroups: string[];
  expandedProjects: string[];
  activeId?: string;
  busySessions: Set<string>;
  taskStatuses?: ReadonlyMap<string, string>;
  taskIndicators?: ReadonlyMap<string, SidebarTaskState>;
  toggle: () => void;
  toggleGroup: (id: string) => void;
  toggleProject: (id: string) => void;
  create: () => void;
  compose: (mode: "ask" | "do", kind: "group" | "project", id: string) => void;
  editGroup: (group: ConversationGroup) => void;
  pinGroup: (group: ConversationGroup) => void;
  archiveGroup: (group: ConversationGroup) => void;
  removeGroup: (group: ConversationGroup) => void;
  select: (session: Session) => void;
  pinTask: (task: Session) => void;
  renameTask: (task: Session) => void;
  archiveTask: (task: Session) => void;
  deleteTask: (task: Session) => void;
  openDefaultFolder: () => void;
  openProject: (id: string) => void;
  openTaskFolder: (id: string) => void;
  openSchedules: (id: string) => void;
  startTask: (id: string) => void;
  editProject: (project: Project) => void;
  pinProject: (project: Project) => void;
  archiveProject: (project: Project) => void;
  removeProject: (project: Project) => void;
  manageTask: (task: Session, action: "rename" | "delete") => void;
  batchMode?: boolean;
  batchSelected?: ReadonlySet<string>;
  batchScope?: { kind: "recent" | "group" | "project"; id?: string } | null;
  onBatchEnter?: (task: Session, scope: { kind: "group" | "project"; id: string }) => void;
  onBatchToggle?: (id: string) => void;
  onBatchToggleAll?: () => void;
}) {
  const [menu, setMenu] = useState<{ id: string; label: string; items: GroupMenuItem[]; anchor: HTMLButtonElement }>();
  const active = props.projects.filter(project => project.status === "active");
  const projectTasks = (project: string) => props.sessions.filter(task =>
    task.projectId === project && !task.trial && !task.scheduled && task.agentId !== "expert-builder");
  const grouped = props.sessions.filter(task => task.groupId);

  // 置顶项浮到最前，其余仍保持「分组在前、文件夹分组在后」的既有顺序。
  const ordered = [
    ...props.groups.map(group => ({ pinned: group.pinnedAt ?? 0, rank: 0, order: group.createdAt, node: () => groupBranch(group) })),
    ...active.map(project => ({ pinned: project.pinnedAt ?? 0, rank: 1, order: project.updated, node: () => projectBranch(project) })),
  ].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.pinned - a.pinned || a.rank - b.rank || b.order - a.order);

  function more(id: string, label: string, items: GroupMenuItem[], className = "group-more") {
    return <button type="button" className={className} title={label} aria-label={label}
      aria-expanded={menu?.id === id} onClick={(event) => {
        if (menu?.id === id) { setMenu(undefined); return; }
        setMenu({ id, label, items, anchor: event.currentTarget });
      }}>
      <MaskIcon icon="sidebar/more" className="sidebar-more-icon" />
    </button>;
  }

  function groupBranch(group: ConversationGroup) {
    const id = "g:" + group.id;
    const open = props.expandedGroups.includes(group.id);
    const rows = props.sessions.filter(task => task.groupId === group.id);
    const inBatch = Boolean(props.batchMode && props.batchScope?.kind === "group" && props.batchScope.id === group.id);
    const selectedRows = rows.filter(task => props.batchSelected?.has(task.id));
    const allSelected = rows.length > 0 && selectedRows.length === rows.length;
    const someSelected = selectedRows.length > 0 && !allSelected;
    const items: GroupMenuItem[] = [
      { label: "在此新建任务", icon: "nav/nav-new-task", action: () => props.compose("do", "group", group.id) },
      { label: "在此新建聊天", icon: "nav/nav-new-chat", action: () => props.compose("ask", "group", group.id) },
      { divider: true },
      { label: "打开目录", icon: "sidebar/folder-expand", action: () => props.openDefaultFolder() },
      { label: "编辑分组", icon: "sidebar/rename", action: () => props.editGroup(group) },
      { label: "查看定时工作", icon: "nav/nav-schedule", action: () => props.openSchedules("") },
      { divider: true },
      { label: group.pinnedAt ? "取消置顶" : "置顶", icon: group.pinnedAt ? "sidebar/unpin" : "sidebar/pin", action: () => props.pinGroup(group) },
      { label: "归档", icon: "sidebar/archive", action: () => props.archiveGroup(group) },
      { divider: true },
      { label: "删除", icon: "sidebar/delete", action: () => props.removeGroup(group), danger: true },
    ];
    return <div className="group-branch" key={id}>
      <div className="group-row">
        {inBatch ? (
          <label className="group-label group-batch-label">
            <BatchSelectCheck checked={allSelected} indeterminate={someSelected}
              label={"全选 " + group.name + " 的任务"} onChange={() => props.onBatchToggleAll?.()} />
            <span className="group-name">{group.name}</span>
            {group.pinnedAt ? <span className="group-pin" title="已置顶" aria-label="已置顶"><PinGlyph /></span> : null}
          </label>
        ) : (
          <button type="button" className="group-label" aria-expanded={open} aria-controls={"group-" + group.id}
            title={group.name} onClick={() => { setMenu(undefined); props.toggleGroup(group.id); }}>
            <MaskIcon icon={open ? "sidebar/folder-expand" : "sidebar/folder-collapse"} className="group-folder-icon" />
            <span className="group-name">{group.name}</span>
            {!open && <GroupStateMarks sessions={rows} states={props.taskIndicators} />}
            {group.pinnedAt ? <span className="group-pin" title="已置顶" aria-label="已置顶"><PinGlyph /></span> : null}
          </button>
        )}
        {!inBatch && more(id, group.name + " 的分组操作", items)}
      </div>
      {open && <div className="group-children" id={"group-" + group.id}>
        {rows.map(task => <SessionRow key={task.id} task={task}
          selected={props.activeId === task.id} indicator={props.taskIndicators?.get(task.id)}
          updatedAt={task.updatedAt} detailsOnHover onSelect={() => props.select(task)}
          onPin={() => props.pinTask(task)} onRename={() => props.renameTask(task)}
          onOpenFolder={() => props.openTaskFolder(task.id)} onArchive={() => props.archiveTask(task)}
          onDelete={() => props.deleteTask(task)}
          batchMode={inBatch} batchSelected={props.batchSelected?.has(task.id)}
          onBatchEnter={props.onBatchEnter ? () => props.onBatchEnter?.(task, { kind: "group", id: group.id }) : undefined}
          onBatchToggle={props.onBatchToggle ? () => props.onBatchToggle?.(task.id) : undefined} />)}
      </div>}
    </div>;
  }

  function projectBranch(project: Project) {
    const id = "p:" + project.id;
    const open = props.expandedProjects.includes(project.id);
    const rows = projectTasks(project.id);
    const busy = props.sessions.some(task => task.projectId === project.id && props.busySessions.has(task.id));
    const inBatch = Boolean(props.batchMode && props.batchScope?.kind === "project" && props.batchScope.id === project.id);
    const selectedRows = rows.filter(task => props.batchSelected?.has(task.id));
    const allSelected = rows.length > 0 && selectedRows.length === rows.length;
    const someSelected = selectedRows.length > 0 && !allSelected;
    const items: GroupMenuItem[] = [
      { label: "在此新建任务", icon: "nav/nav-new-task", action: () => props.startTask(project.id) },
      { label: "在此新建聊天", icon: "nav/nav-new-chat", action: () => props.compose("ask", "project", project.id) },
      { divider: true },
      { label: "打开目录", icon: "sidebar/folder-expand", action: () => props.openProject(project.id) },
      { label: "编辑分组", icon: "sidebar/rename", action: () => props.editProject(project), disabled: busy },
      { label: "查看定时工作", icon: "nav/nav-schedule", action: () => props.openSchedules(project.id) },
      { divider: true },
      { label: project.pinnedAt ? "取消置顶" : "置顶", icon: project.pinnedAt ? "sidebar/unpin" : "sidebar/pin", action: () => props.pinProject(project) },
      { label: "归档", icon: "sidebar/archive", action: () => props.archiveProject(project), disabled: busy },
      { divider: true },
      { label: "删除", icon: "sidebar/delete", action: () => props.removeProject(project), disabled: busy, danger: true },
    ];
    return <div className="group-branch" key={id}>
      <div className="group-row">
        {inBatch ? (
          <label className="group-label group-batch-label">
            <BatchSelectCheck checked={allSelected} indeterminate={someSelected}
              label={"全选 " + project.name + " 的任务"} onChange={() => props.onBatchToggleAll?.()} />
            <span className="group-name">{project.name}</span>
            {project.pinnedAt ? <span className="group-pin" title="已置顶" aria-label="已置顶"><PinGlyph /></span> : null}
          </label>
        ) : (
          <button type="button" className="group-label" title={project.root} aria-expanded={open}
            aria-controls={"workspace-" + project.id} onClick={() => { setMenu(undefined); props.toggleProject(project.id); }}>
            <MaskIcon icon={open ? "sidebar/folder-expand" : "sidebar/folder-collapse"} className="group-folder-icon" />
            <span className="group-name">{project.name}</span>
            {!open && <GroupStateMarks sessions={rows} states={props.taskIndicators} />}
            {project.pinnedAt ? <span className="group-pin" title="已置顶" aria-label="已置顶"><PinGlyph /></span> : null}
          </button>
        )}
        {!inBatch && more(id, project.name + " 的分组操作", items)}
      </div>
      {open && <div className="group-children" id={"workspace-" + project.id}>
        {rows.map(task => {
          const title = task.title || "未命名任务";
          const openFolder: GroupMenuItem = { label: "打开任务文件夹", icon: "sidebar/folder-expand", action: () => props.openTaskFolder(task.id) };
          return <div className="sidebar-session-row" key={task.id}>
            <SidebarTaskButton task={task} selected={props.activeId === task.id}
              detail={props.taskStatuses?.get(task.id)} indicator={props.taskIndicators?.get(task.id)}
              updatedAt={task.updatedAt} detailsOnHover onSelect={() => props.select(task)}
              batchMode={inBatch} batchSelected={props.batchSelected?.has(task.id)}
              onBatchToggle={props.onBatchToggle ? () => props.onBatchToggle?.(task.id) : undefined} />
            {!inBatch && more("t:" + task.id, title + " 的任务操作", [
              openFolder,
              { label: "重命名", icon: "sidebar/rename", action: () => props.manageTask(task, "rename"), disabled: props.busySessions.has(task.id) },
              { divider: true },
              ...(props.onBatchEnter ? [{ label: "批量操作", icon: "sidebar/batch", action: () => props.onBatchEnter?.(task, { kind: "project", id: project.id }) }] : []),
              { divider: true },
              { label: "删除", icon: "sidebar/delete", action: () => props.manageTask(task, "delete"), disabled: props.busySessions.has(task.id), danger: true },
            ], "sidebar-session-more")}
          </div>;
        })}
      </div>}
    </div>;
  }

  return <nav className="groups-nav" aria-label="分组">
    <div className="groups-heading">
      <button type="button" className="groups-toggle" aria-expanded={props.open}
        aria-label="分组" title="分组" onClick={props.toggle}>
        {!props.compact && <><span>分组</span><Chevron open={props.open} /></>}
        {!props.open && !props.compact && <GroupStateMarks sessions={grouped} states={props.taskIndicators} />}
      </button>
      {!props.compact &&
        <button type="button" className="groups-create" title="新建分组" aria-label="新建分组" onClick={props.create}>
          <svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <path d="M8 2.5v11M2.5 8h11" />
          </svg>
        </button>}
    </div>
    {props.open && !props.compact && <div className="groups-list">
      {ordered.map(item => item.node())}
    </div>}
    {menu && <AnchoredPopover anchor={menu.anchor} label={menu.label} className="groups-popover"
      onClose={() => setMenu(undefined)}>
      {menu.items.map((item, index) => "divider" in item
        ? <hr key={"divider:" + index} className="popover-divider" />
        : <button key={item.label} type="button" disabled={item.disabled}
            className={item.danger ? "danger" : undefined} title={item.disabled ? "请等待任务结束" : undefined}
            onClick={() => {
              setMenu(undefined);
              item.action();
            }}>
            <MaskIcon icon={item.icon} className="workspace-popover-icon" />
            <span>{item.label}</span>
          </button>)}
    </AnchoredPopover>}
  </nav>;
}

function Chevron({ open }: { open: boolean }) {
  return <svg className="workspace-chevron" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <path d={open ? "m4 6 4 4 4-4" : "m6 4 4 4-4 4"} />
  </svg>;
}

function WorkspaceModal({ title, onClose, busy, children }: {
  title: string; onClose: () => void; busy?: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="workspace-dialog" aria-label={title}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
    onPointerDown={(event) => { if (!busy && event.target === ref.current) onClose(); }}>
    <header><h2>{title}</h2><button type="button" aria-label="关闭弹窗" disabled={busy} onClick={onClose}>×</button></header>
    {children}
  </dialog>;
}

/** 选择本地文件夹后的知情确认：说明该目录会被如何访问。 */
function TrustFolderDialog({ path, kind, confirm, cancel }: {
  path: string; kind: "main" | "material"; confirm: () => void; cancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    // 授权类操作不默认聚焦主按钮，避免回车误信任。
    cancelRef.current?.focus();
  }, []);
  return <dialog ref={ref} className="trust-dialog" aria-labelledby="trust-title" aria-describedby="trust-body"
    onCancel={(event) => { event.preventDefault(); cancel(); }}
    onPointerDown={(event) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const outside = event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom;
      if (outside) cancel();
    }}>
    <button type="button" className="trust-close" aria-label="关闭" onClick={cancel}>×</button>
    <h2 id="trust-title" className="trust-title">信任此文件夹吗？</h2>
    <p className="trust-path" title={displayPath(path)}>{displayPath(path)}</p>
    <p id="trust-body" className="trust-body">
      {kind === "main"
        ? "Steplume 可以读取该文件夹中的文件，并把任务成果写入该文件夹。即使模型没有提出请求，文件访问也可能被自动触发。请只在你信任的文件夹上继续。"
        : "Steplume 只会读取该文件夹中的文件作为参考资料，不会修改或写入其中的任何文件。即使模型没有提出请求，文件访问也可能被自动触发。请只在你信任的文件夹上继续。"}
    </p>
    <div className="trust-actions">
      <button type="button" className="primary" onClick={confirm}>信任文件夹</button>
      <button type="button" ref={cancelRef} onClick={cancel}>取消</button>
    </div>
  </dialog>;
}

/** 编辑分组时列表里的一个源文件夹：已存在的用 folderId 标识，新选的用 token。 */
type EditorFolder = {
  key: string;
  name: string;
  path: string;
  token?: string;
  folderId?: string;
};

function folderName(path: string) {
  return path.split(/[\\/]+/).filter(Boolean).at(-1) || path;
}

export function WorkspaceEditor({ project, group, close, save }: {
  project?: Project; group?: ConversationGroup; close: () => void;
  save: (details: ProjectDetails, token?: string, folderTokens?: string[], removedFolderIds?: string[]) => Promise<void>;
}) {
  const [name, setName] = useState(project?.name ?? group?.name ?? "");
  const icon = project?.icon ?? group?.icon ?? projectIcons[0];
  const color = project?.color ?? group?.color ?? projectColors[0];
  // 编辑已有文件夹分组时，列表初始为「主文件夹 + 已授权的资料文件夹」。
  const [folders, setFolders] = useState<EditorFolder[]>(() => project ? [
    { key: "root", name: folderName(project.root), path: project.root },
    ...project.folders.map(item => ({ key: item.id, folderId: item.id, name: folderName(item.path), path: item.path })),
  ] : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const location = folders[0]?.path || project?.root;
  // 未选择源文件夹时创建普通分组（分组名称限 30 字），选择后创建关联目录的分组。
  const groupOnly = !project && (Boolean(group) || folders.length === 0);
  // 编辑已有文件夹分组时始终展示；新建时点击「关联本地文件夹」直接选目录，确认信任后再展开列表。
  const [folderOpen, setFolderOpen] = useState(Boolean(project));
  // 选完目录先确认再入列：{ token, name, path, replaceRoot }
  const [pending, setPending] = useState<{ token: string; name: string; path: string; replaceRoot: boolean }>();
  const originalFolderIds = project ? project.folders.map(item => item.id) : [];
  async function pickFolder(replaceRoot = false) {
    setBusy(true); setError("");
    try {
      const selected = await window.desk.projects.pickRoot();
      if (!selected) return false;
      if (folders.some(item => item.path.toLowerCase() === selected.path.toLowerCase())) {
        setError("该文件夹已添加");
        return false;
      }
      if (folders.length >= 20) {
        setError("最多添加 20 个源文件夹");
        return false;
      }
      setPending({ token: selected.token, name: selected.name, path: selected.path, replaceRoot });
      return true;
    } catch (e) { setError(friendlyError(e)); return false; }
    finally { setBusy(false); }
  }
  function confirmFolder() {
    const item = pending;
    if (!item) return;
    setPending(undefined);
    setFolderOpen(true);
    // 信任后才用文件夹名补全空的分组名称。
    setName(current => current.trim() ? current : item.name.slice(0, 80));
    setFolders(list => {
      const picked: EditorFolder = { key: item.token, token: item.token, name: item.name, path: item.path };
      return item.replaceRoot && list.length ? [picked, ...list.slice(1)] : [...list, picked];
    });
  }
  function removeFolder(index: number) {
    setError("");
    setFolders(list => list.filter((_, i) => i !== index));
  }
  async function submit() {
    if (!name.trim() || busy) return;
    setBusy(true); setError("");
    const root = folders[0];
    const added = folders.slice(1).map(item => item.token).filter((token): token is string => Boolean(token));
    const removed = originalFolderIds.filter(id => !folders.some(item => item.folderId === id));
    try { await save({ name: name.trim(), icon, color }, root?.token, added, removed); }
    catch (e) { setError(friendlyError(e)); }
    finally { setBusy(false); }
  }
  return <WorkspaceModal title={project || group ? "编辑分组" : "新建分组"} onClose={close} busy={busy}>
    <form className="workspace-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={busy} className="workspace-fields">
        <label className="workspace-field">分组名称
          <input value={name} maxLength={groupOnly ? 30 : 80} required placeholder="输入名称…" onChange={event => setName(event.target.value)} />
        </label>
        {project || folderOpen ? (
          <div className="workspace-field">
            <label htmlFor="workspace-pick">源文件夹</label>
            {folders.length > 0 && (
              <div className="workspace-folder-list">
                {folders.map((item, index) => (
                  <div className="workspace-folder-item" key={item.key}>
                    <MaskIcon icon="sidebar/folder-collapse" className="workspace-folder-icon" />
                    <span className="workspace-folder-copy">
                      <strong>{item.name}</strong>
                      <small>{displayPath(item.path)}</small>
                    </span>
                    <em>{index === 0 ? "主文件夹" : "只读资料"}</em>
                    {index === 0 && project ? (
                      <button type="button" className="workspace-folder-replace" title="更换主文件夹"
                        onClick={() => void pickFolder(true)}>更换</button>
                    ) : (
                      <button type="button" className="workspace-folder-remove" aria-label={"移除 " + item.name}
                        onClick={() => removeFolder(index)}>×</button>
                    )}
                  </div>
                ))}
              </div>
            )}
            <button type="button" id="workspace-pick" className={"workspace-folder-add" + (folders.length ? " has-list" : "")}
              onClick={() => void pickFolder()}>
              <MaskIcon icon="sidebar/folder-collapse" className="workspace-folder-icon" />
              {folders.length ? "添加文件夹" : "点击选择源文件夹"}
            </button>
            {project && folders[0] && folders[0].path !== project.root &&
              <InlineMessage tone="warning">更换目录后，后续成果写入新目录。旧文件留在原目录，关联定时工作将暂停。</InlineMessage>}
          </div>
        ) : (
          <button type="button" className="workspace-folder-link" onClick={() => void pickFolder()}>
            <MaskIcon icon="sidebar/folder-collapse" className="workspace-folder-icon" />
            <span>关联本地文件夹（可选）</span>
          </button>
        )}
      </fieldset>
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
      <div className="workspace-dialog-actions">
        <button type="button" disabled={busy} onClick={close}>取消</button>
        <button className="primary" disabled={busy || !name.trim()}>{project || group ? "保存" : "创建"}</button>
      </div>
    </form>
    {pending && <TrustFolderDialog path={pending.path} kind={pending.replaceRoot || folders.length === 0 ? "main" : "material"}
      confirm={confirmFolder} cancel={() => setPending(undefined)} />}
  </WorkspaceModal>;
}

export function WorkspaceActionDialog({ title, label, description, initialName, maxLength = 120, inputLabel = "任务名称", close, action, danger }: {
  title: string; label: string; description?: ReactNode; initialName?: string; maxLength?: number; inputLabel?: string; close: () => void; action: (name: string) => Promise<void>; danger?: boolean;
}) {
  const [name, setName] = useState(initialName ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rename = initialName !== undefined;
  async function submit() {
    if (busy || (rename && !name.trim())) return;
    setBusy(true); setError("");
    try { await action(name.trim()); }
    catch (e) { setError(friendlyError(e)); }
    finally { setBusy(false); }
  }
  return <WorkspaceModal title={title} onClose={close} busy={busy}>
    <form className="workspace-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {description && <div className="workspace-description">{description}</div>}
      {rename && <label className="workspace-field">{inputLabel}<input autoFocus required maxLength={maxLength}
        value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>}
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
      <div className="workspace-dialog-actions">
        <button type="button" disabled={busy} onClick={close}>取消</button>
        <button className={danger || label === "删除" ? "workspace-danger" : "primary"} disabled={busy || (rename && !name.trim())}>{label}</button>
      </div>
    </form>
  </WorkspaceModal>;
}
