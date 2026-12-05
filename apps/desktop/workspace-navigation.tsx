import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ConversationGroup, Session } from "../../packages/contracts";
import { projectColors, projectIcons, type Project, type ProjectDetails, type ProjectIcon, type ProjectRootPick } from "../../packages/contracts/projects";
import "./workspace-navigation.css";
import { EmptyState, InlineMessage, friendlyError } from "./feedback";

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

export function WorkspaceGlyph({ icon = "folder", color }: { icon?: ProjectIcon; color?: string }) {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color }}>
    <path d={icons[icon].path} />
  </svg>;
}

type MenuItem = { label: string; action: () => void; disabled?: boolean; danger?: boolean };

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

export function SidebarTaskButton({ task, selected, detail, indicator, updatedAt, onSelect }: {
  task: Session; selected: boolean; detail?: string; indicator?: SidebarTaskState; updatedAt?: number; onSelect: () => void;
}) {
  const title = task.title || "未命名任务";
  const updated = updatedText(updatedAt);
  return <button type="button" className={"sidebar-task" + (selected ? " current" : "")}
    title={updated ? `${title}\n最近更新：${updated}` : title}
    aria-current={selected ? "page" : undefined} onClick={onSelect}>
    <span className="sidebar-task-copy">
      <b>{title}</b>
      {detail && <small>{detail}</small>}
    </span>
    <TaskStateMark state={indicator} />
  </button>;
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
  const rect = anchor.getBoundingClientRect();
  return createPortal(<div ref={ref} className={"workspace-popover" + (className ? " " + className : "")}
    role="menu" aria-label={label}
    style={{ top: Math.max(8, Math.min(rect.bottom + 4, innerHeight - 280)), right: Math.max(8, innerWidth - rect.right) }}>
    {children}
  </div>, document.body);
}

export function SessionRow({ task, groups, selected, indicator, updatedAt, onSelect, onMove }: {
  task: Session; groups: ConversationGroup[]; selected: boolean; indicator?: SidebarTaskState;
  updatedAt?: number; onSelect: () => void; onMove: (groupId: string) => void;
}) {
  const [menu, setMenu] = useState<{ anchor: HTMLButtonElement; moving: boolean }>();
  const title = task.title || "未命名任务";
  return <div className="sidebar-session-row">
    <SidebarTaskButton task={task} selected={selected} indicator={indicator} updatedAt={updatedAt}
      onSelect={onSelect} />
    {groups.length > 0 && <button type="button" className="sidebar-session-more" title="更多操作"
      aria-label={title + " 的更多操作"} aria-expanded={Boolean(menu)}
      onClick={(event) => {
        if (menu) { setMenu(undefined); return; }
        setMenu({ anchor: event.currentTarget, moving: false });
      }}>···</button>}
    {menu && <AnchoredPopover key={menu.moving ? "move" : "root"} anchor={menu.anchor}
      label={menu.moving ? "选择目标分组" : "记录操作"}
      className="groups-popover" onClose={() => setMenu(undefined)}>
      {menu.moving ? <>
        <button type="button" aria-current={!task.groupId ? "true" : undefined}
          onClick={() => { setMenu(undefined); if (task.groupId) onMove(""); }}>未分组</button>
        {groups.map(group => <button type="button" key={group.id}
          aria-current={task.groupId === group.id ? "true" : undefined}
          onClick={() => { setMenu(undefined); if (task.groupId !== group.id) onMove(group.id); }}>
          {group.name}
        </button>)}
      </> : <button type="button" onClick={() => setMenu({ ...menu, moving: true })}>移动到分组</button>}
    </AnchoredPopover>}
  </div>;
}

export function ConversationGroups(props: {
  groups: ConversationGroup[];
  sessions: Session[];
  open: boolean;
  expanded: string[];
  activeId?: string;
  states?: ReadonlyMap<string, SidebarTaskState>;
  toggle: () => void;
  toggleGroup: (id: string) => void;
  create: () => void;
  compose: (mode: "ask" | "do", groupId: string) => void;
  edit: (group: ConversationGroup) => void;
  pin: (group: ConversationGroup) => void;
  remove: (group: ConversationGroup) => void;
  moveSession: (session: Session, groupId: string) => void;
  select: (session: Session) => void;
}) {
  const [menu, setMenu] = useState<{ group: ConversationGroup; anchor: HTMLButtonElement }>();
  const grouped = props.sessions.filter(task => task.groupId);
  return <nav className="groups-nav" aria-label="分组">
    <div className="groups-heading">
      <button type="button" className="groups-toggle" aria-expanded={props.open} onClick={props.toggle}>
        <span>分组</span>
        <Chevron open={props.open} />
        {!props.open && <GroupStateMarks sessions={grouped} states={props.states} />}
      </button>
      <button type="button" className="groups-create" title="新建分组" aria-label="新建分组" onClick={props.create}>
        <svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d="M8 2.5v11M2.5 8h11" />
        </svg>
      </button>
    </div>
    {props.open && <div className="groups-list">
      {!props.groups.length && <p className="groups-empty">还没有分组</p>}
      {props.groups.map(group => {
        const open = props.expanded.includes(group.id);
        const rows = props.sessions.filter(task => task.groupId === group.id);
        return <div className="group-branch" key={group.id}>
          <div className="group-row">
            <button type="button" className="group-label" aria-expanded={open} aria-controls={"group-" + group.id}
              title={group.name} onClick={() => { setMenu(undefined); props.toggleGroup(group.id); }}>
              <Chevron open={open} />
              <WorkspaceGlyph icon="folder" />
              <span className="group-name">{group.name}</span>
              {!open && <GroupStateMarks sessions={rows} states={props.states} />}
              {group.pinnedAt ? <span className="group-pin" title="已置顶" aria-label="已置顶"><PinGlyph /></span> : null}
            </button>
            <button type="button" className="group-more" title="分组操作" aria-label={group.name + " 的分组操作"}
              aria-expanded={Boolean(menu?.group.id === group.id)}
              onClick={(event) => {
                if (menu?.group.id === group.id) { setMenu(undefined); return; }
                setMenu({ group, anchor: event.currentTarget });
              }}>···</button>
          </div>
          {open && <div className="group-children" id={"group-" + group.id}>
            {rows.length ? rows.map(task => <SessionRow key={task.id} task={task} groups={props.groups}
              selected={props.activeId === task.id} indicator={props.states?.get(task.id)}
              updatedAt={task.updatedAt} onSelect={() => props.select(task)}
              onMove={groupId => props.moveSession(task, groupId)} />) :
              <p className="group-empty">暂无会话或任务</p>}
          </div>}
        </div>;
      })}
    </div>}
    {menu && <AnchoredPopover anchor={menu.anchor} label={menu.group.name + " 的分组操作"}
      className="groups-popover" onClose={() => setMenu(undefined)}>
      <button type="button" onClick={() => { setMenu(undefined); props.compose("ask", menu.group.id); }}>在此新建聊天</button>
      <button type="button" onClick={() => { setMenu(undefined); props.compose("do", menu.group.id); }}>在此新建任务</button>
      <hr className="popover-divider" />
      <button type="button" onClick={() => { setMenu(undefined); props.edit(menu.group); }}>编辑名称</button>
      <button type="button" onClick={() => { setMenu(undefined); props.pin(menu.group); }}>
        {menu.group.pinnedAt ? "取消置顶" : "置顶分组"}
      </button>
      <button type="button" className="danger" onClick={() => { setMenu(undefined); props.remove(menu.group); }}>删除分组</button>
    </AnchoredPopover>}
  </nav>;
}

export function WorkspaceTree(props: {
  projects: Project[];
  sessions: Session[];
  open: boolean;
  archivedOpen: boolean;
  compact: boolean;
  expanded: string[];
  activeId?: string;
  busySessions: Set<string>;
  executingSessions: ReadonlySet<string>;
  taskStatuses?: ReadonlyMap<string, string>;
  taskIndicators?: ReadonlyMap<string, SidebarTaskState>;
  toggle: () => void;
  toggleArchived: () => void;
  toggleProject: (id: string) => void;
  create: () => void;
  openProject: (id: string) => void;
  openTaskFolder: (id: string) => void;
  openSchedules: (id: string) => void;
  startTask: (id: string) => void;
  select: (session: Session) => void;
  edit: (project: Project) => void;
  archive: (project: Project) => void;
  restore: (project: Project) => void;
  remove: (project: Project) => void;
  manageTask: (task: Session, action: "rename" | "delete") => void;
}) {
  const [menu, setMenu] = useState<{ id: string; top: number; right: number; items: MenuItem[]; label: string; anchor: HTMLButtonElement }>();
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const sidebar = menu.anchor.closest(".sidebar-history");
    function dismiss(event: PointerEvent) {
      const node = event.target as Node;
      if (!menuRef.current?.contains(node) && !menu?.anchor.contains(node)) setMenu(undefined);
    }
    function close(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenu(undefined);
        menu?.anchor.focus();
      }
    }
    const hide = () => setMenu(undefined);
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", close);
    sidebar?.addEventListener("scroll", hide);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", close);
      sidebar?.removeEventListener("scroll", hide);
      window.removeEventListener("resize", hide);
    };
  }, [menu]);
  const tasks = new Map<string, Session[]>();
  if (props.open) {
    for (const session of props.sessions) {
      if (!session.projectId || session.trial || session.scheduled || session.agentId === "expert-builder") continue;
      const rows = tasks.get(session.projectId) ?? [];
      rows.push(session);
      tasks.set(session.projectId, rows);
    }
  }
  function more(id: string, label: string, items: MenuItem[]) {
    return <button type="button" className="workspace-action workspace-more" aria-label={label} title={label}
      aria-expanded={menu?.id === id} onClick={(event) => {
        if (menu?.anchor === event.currentTarget) { setMenu(undefined); return; }
        const r = event.currentTarget.getBoundingClientRect();
        setMenu({ id, label, items, anchor: event.currentTarget, top: Math.max(8, Math.min(r.bottom + 4, innerHeight - items.length * 32 - 22)),
          right: Math.max(8, innerWidth - r.right) });
      }}>···</button>;
  }
  const projects = props.projects.filter(project => project.status === "active");
  const archived = props.projects.filter(project => project.status === "archived");
  function branch(project: Project) {
    const open = props.expanded.includes(project.id);
    const rows = tasks.get(project.id) ?? [];
    const busy = props.sessions.some(task => task.projectId === project.id && props.executingSessions.has(task.id));
    const history = project.status === "archived";
    const items: MenuItem[] = history ? [
      { label: "打开源文件夹", action: () => props.openProject(project.id) },
      { label: "恢复工作区", action: () => props.restore(project) },
    ] : [
      { label: "在此新建任务", action: () => props.startTask(project.id) },
      { label: "打开源文件夹", action: () => props.openProject(project.id) },
      { label: "编辑工作区", action: () => props.edit(project), disabled: busy },
      { label: "查看定时工作", action: () => props.openSchedules(project.id) },
      { label: "归档", action: () => props.archive(project), disabled: busy },
      { label: "删除", action: () => props.remove(project), disabled: busy, danger: true },
    ];
    return <div className="workspace-branch" key={project.id}>
      <div className="workspace-row">
        <button type="button" className="workspace-label" title={project.name} aria-expanded={open}
          aria-controls={"workspace-" + project.id} onClick={() => { setMenu(undefined); props.toggleProject(project.id); }}>
          <WorkspaceGlyph icon={project.icon} color={project.color} /><span>{project.name}</span>
        </button>
        {more(project.id, project.name + "的操作", items)}
      </div>
      <div className="workspace-tasks" id={"workspace-" + project.id} hidden={!open}>
        {!rows.length && <EmptyState compact>暂无任务</EmptyState>}
        {open && rows.map(task => {
          const title = task.title || "未命名任务";
          const openFolder = { label: "打开任务文件夹", action: () => props.openTaskFolder(task.id) };
          return <div className="workspace-row workspace-task" key={task.id}>
            <SidebarTaskButton task={task} selected={props.activeId === task.id}
              detail={props.taskStatuses?.get(task.id)} indicator={props.taskIndicators?.get(task.id)}
              onSelect={() => props.select(task)} />
            {more(task.id, title + "的任务操作", history ? [openFolder] : [
              openFolder,
              { label: "重命名", action: () => props.manageTask(task, "rename"), disabled: props.busySessions.has(task.id) },
              { label: "删除", action: () => props.manageTask(task, "delete"), disabled: props.busySessions.has(task.id), danger: true },
            ])}
          </div>;
        })}
      </div>
    </div>;
  }
  return <nav className="workspace-nav" aria-label="工作区">
    <div className="workspace-heading">
      <button type="button" className="workspace-group-toggle" aria-label="工作区"
        aria-expanded={!props.compact && props.open} aria-controls="workspace-tree-list" title="工作区"
        onClick={() => { setMenu(undefined); props.toggle(); }}>
        {props.compact ? <WorkspaceGlyph /> : <><span>工作区</span><Chevron open={props.open} /></>}
      </button>
      <button type="button" className="workspace-action workspace-create" title="新建工作区" aria-label="新建工作区"
        onClick={props.create}><svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M8 2.5v11M2.5 8h11" /></svg></button>
    </div>
    <div id="workspace-tree-list" className="workspace-list" hidden={!props.open || props.compact}>
      {!projects.length && <EmptyState compact>暂无使用中的工作区</EmptyState>}
      {props.open && !props.compact && projects.map(branch)}
      {!!archived.length && <div className="workspace-archive">
        <button type="button" className="workspace-label" aria-expanded={props.archivedOpen}
          aria-controls="workspace-archive-list" onClick={() => { setMenu(undefined); props.toggleArchived(); }}>
          <span>已归档</span>
        </button>
        <div id="workspace-archive-list" hidden={!props.archivedOpen}>
          {props.open && !props.compact && props.archivedOpen && archived.map(branch)}
        </div>
      </div>}
    </div>
    {menu && createPortal(<div ref={menuRef} className="workspace-popover" aria-label={menu.label}
      style={{ top: menu.top, right: menu.right }}>
      {menu.items.map(item => <button key={item.label} type="button" disabled={item.disabled} className={item.danger ? "danger" : undefined}
        title={item.disabled ? "请等待任务结束" : undefined} onClick={() => {
        setMenu(undefined);
        item.action();
      }}>{item.label}</button>)}
    </div>, document.body)}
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

export function WorkspaceEditor({ project, close, save }: {
  project?: Project; close: () => void; save: (details: ProjectDetails, token?: string, folderTokens?: string[]) => Promise<void>;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [icon, setIcon] = useState(project?.icon ?? projectIcons[0]);
  const [color, setColor] = useState(project?.color ?? projectColors[0]);
  const [folders, setFolders] = useState<ProjectRootPick[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const location = folders[0]?.path || project?.root;
  async function pickFolder() {
    setBusy(true); setError("");
    try {
      const selected = await window.desk.projects.pickRoot();
      if (!selected) return;
      setFolders(list => {
        if (project) return [selected];
        if (list.some(item => item.path.toLowerCase() === selected.path.toLowerCase())) {
          setError("该文件夹已添加");
          return list;
        }
        if (list.length >= 20) {
          setError("最多添加 20 个源文件夹");
          return list;
        }
        return [...list, selected];
      });
      if (!name.trim()) setName(selected.name.slice(0, 80));
    } catch (e) { setError(friendlyError(e)); }
    finally { setBusy(false); }
  }
  function removeFolder(index: number) {
    setError("");
    setFolders(list => list.filter((_, i) => i !== index));
  }
  async function submit() {
    if (!location || !name.trim() || busy) return;
    setBusy(true); setError("");
    const tokens = folders.map(item => item.token);
    try { await save({ name: name.trim(), icon, color }, tokens[0], project ? undefined : tokens.slice(1)); }
    catch (e) { setError(friendlyError(e)); }
    finally { setBusy(false); }
  }
  return <WorkspaceModal title={project ? "编辑工作区" : "新建工作区"} onClose={close} busy={busy}>
    <form className="workspace-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={busy} className="workspace-fields">
        <div className="workspace-field">
          <label htmlFor="workspace-pick">源文件夹</label>
          {project ? (
            <button type="button" id="workspace-pick" className="workspace-folder" onClick={() => void pickFolder()}>
              <WorkspaceGlyph icon="folder" />
              {location ? <span><strong>{folders[0]?.name || location.split(/[\\/]+/).filter(Boolean).at(-1) || location}</strong><small>{location}</small></span> : "点击选择可读写文件夹"}
            </button>
          ) : (
            <>
              {folders.length > 0 && (
                <div className="workspace-folder-list">
                  {folders.map((item, index) => (
                    <div className="workspace-folder-item" key={item.token}>
                      <WorkspaceGlyph icon="folder" />
                      <span className="workspace-folder-copy">
                        <strong>{item.name}</strong>
                        <small>{item.path}</small>
                      </span>
                      <em>{index === 0 ? "主文件夹" : "只读资料"}</em>
                      <button type="button" className="workspace-folder-remove" aria-label={"移除 " + item.name}
                        onClick={() => removeFolder(index)}>×</button>
                    </div>
                  ))}
                </div>
              )}
              <button type="button" id="workspace-pick" className={"workspace-folder-add" + (folders.length ? " has-list" : "")}
                onClick={() => void pickFolder()}>
                <WorkspaceGlyph icon="folder" />
                {folders.length ? "添加文件夹" : "点击选择源文件夹"}
              </button>
            </>
          )}
          {project && folders[0] && folders[0].path !== project.root &&
            <InlineMessage tone="warning">更换目录后，后续成果写入新目录。旧文件留在原目录，关联定时工作将暂停。</InlineMessage>}
        </div>
        <label className="workspace-field">工作区名称
          <input value={name} maxLength={80} required placeholder="输入名称…" onChange={event => setName(event.target.value)} />
        </label>
        <div className="workspace-field">
          <span>工作区图标</span>
          <div className="workspace-options" role="group" aria-label="工作区图标">
            {projectIcons.map(id => <button type="button" key={id} aria-pressed={icon === id} aria-label={icons[id].name}
              title={icons[id].name} onClick={() => setIcon(id)}><WorkspaceGlyph icon={id} color={icon === id ? color : undefined} /></button>)}
          </div>
        </div>
        <div className="workspace-field">
          <span>工作区颜色</span>
          <div className="workspace-options" role="group" aria-label="工作区颜色">
            {projectColors.map(value => <button type="button" key={value} aria-pressed={color === value}
              aria-label={"颜色 " + value} title={value} onClick={() => setColor(value)}><i style={{ backgroundColor: value }} /></button>)}
          </div>
        </div>
      </fieldset>
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
      <div className="workspace-dialog-actions">
        <button type="button" disabled={busy} onClick={close}>取消</button>
        <button className="primary" disabled={busy || !name.trim() || !location}>{project ? "保存" : "创建"}</button>
      </div>
    </form>
  </WorkspaceModal>;
}

export function WorkspaceActionDialog({ title, label, description, initialName, maxLength = 120, inputLabel = "任务名称", close, action }: {
  title: string; label: string; description?: ReactNode; initialName?: string; maxLength?: number; inputLabel?: string; close: () => void; action: (name: string) => Promise<void>;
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
        <button className={label === "删除" ? "workspace-danger" : "primary"} disabled={busy || (rename && !name.trim())}>{label}</button>
      </div>
    </form>
  </WorkspaceModal>;
}
