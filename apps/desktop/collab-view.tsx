import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ConnectorAccount, MaterialPick } from "../../packages/contracts";
import type {
  CollabApi, CollabHandoff, CollabProject, CollabProjectDetails, CollabRole, CollabSnapshot, CollabThread, CollabTurn,
} from "../../packages/contracts/collab";
import { ReplyMarkdown } from "./reply-markdown";
import { CollabTeam } from "./collab-team";
import { CollabBoard } from "./collab-board";
import { CollabFiles, CollabFilePicker } from "./collab-files";
import { CollabRepo } from "./collab-repo";
import "./collab.css";
import { EmptyState, InlineMessage, StatusText, friendlyError } from "./feedback";

const roles = { admin: "管理员", editor: "协作者", viewer: "只读成员" } satisfies Record<CollabRole, string>;
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
const statusText = {
  queued: "排队中", running: "执行中", completed: "已完成", failed: "执行失败", stopped: "已停止",
} satisfies Record<CollabTurn["status"], string>;

function responseOptions(raw?: string): Array<{ id: string; label: string }> {
  if (!raw?.trim()) return [];
  try {
    const items = JSON.parse(raw) as Array<{ id?: string; label?: string }>;
    if (Array.isArray(items)) return items
      .filter(item => item && typeof item.id === "string" && typeof item.label === "string")
      .map(item => ({ id: item.id!, label: item.label! }));
  } catch { /* Some agents return a plain text list. */ }
  return raw.split(/[\n|]/).map(item => item.trim()).filter(Boolean)
    .map((label, index) => ({ id: String(index + 1), label }));
}

function useAction() {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(friendlyError(cause));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

function Alert({ text }: { text: string }) {
  return text ? <InlineMessage tone="error">{text}</InlineMessage> : null;
}

interface PageProps {
  api: CollabApi;
  account: ConnectorAccount | null;
  onLogin(): void;
  openLibraryPicker(onPick: (files: MaterialPick[]) => void): void;
  openLink(url: string): void;
}

export function CollabPage({ api, account, onLogin, openLibraryPicker, openLink }: PageProps) {
  const [projects, setProjects] = useState<CollabProject[]>([]);
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const signedIn = Boolean(account);
  const [loading, setLoading] = useState(signedIn);
  const action = useAction();

  async function reload() {
    const items = await api.listProjects();
    setProjects(items);
    setSelected(current => items.some(item => item.id === current) ? current : items[0]?.id ?? "");
  }

  useEffect(() => {
    if (!signedIn) return;
    let alive = true;
    void api.listProjects().then(items => {
      if (alive) {
        setProjects(items);
        setSelected(current => items.some(item => item.id === current) ? current : items[0]?.id ?? "");
      }
    }).catch(cause => {
      if (alive) action.setError(friendlyError(cause));
    }).finally(() => {
      if (alive) setLoading(false);
    });
    return () => { alive = false; };
  }, [signedIn, api]);

  return <section className="collab-page">
    <header className="collab-page-header">
      <h1>协作项目</h1>
      {account && <button type="button" onClick={() => void action.run(reload)} disabled={action.busy}>刷新项目</button>}
    </header>
    <Alert text={action.error} />
    {!account ? <EmptyState>
      <p>登录 Steplume 账号后可与组织内成员共享任务。</p>
      <button type="button" className="collab-primary" onClick={onLogin}>登录 Steplume 账号</button>
    </EmptyState> : <div className="collab-layout">
      <aside className="collab-project-list" aria-label="项目列表">
        <form className="collab-form" onSubmit={event => {
          event.preventDefault();
          void action.run(async () => {
            const project = await api.createProject(name.trim());
            setProjects(current => [project, ...current]);
            setSelected(project.id);
            setName("");
          });
        }}>
          <label htmlFor="collab-project-name">项目名称</label>
          <input id="collab-project-name" value={name} maxLength={120} onChange={event => setName(event.target.value)} />
          <button type="submit" disabled={action.busy || !name.trim()}>新建项目</button>
        </form>
        <div className="collab-menu">
          {projects.map(project => <button key={project.id} type="button" aria-pressed={selected === project.id}
            onClick={() => { action.setError(""); setSelected(project.id); }}>
            <span>{project.name}</span><small>{roles[project.role]}</small>
          </button>)}
        </div>
      </aside>
      {selected ? <ProjectPanel key={selected} api={api} id={selected} openLink={openLink} openLibraryPicker={openLibraryPicker}
        onRevoked={() => {
          setProjects(current => current.filter(project => project.id !== selected));
          setSelected("");
          void reload().catch(() => {});
          action.setError("当前账号的项目访问权限已撤回。");
        }} />
        : <EmptyState>{loading ? "正在加载项目…" : "新建项目，或请管理员将你的账号添加到已有项目。"}</EmptyState>}
    </div>}
  </section>;
}

function ProjectPanel({ api, id, onRevoked, openLink, openLibraryPicker }: {
  api: CollabApi; id: string; onRevoked(): void; openLink(url: string): void;
  openLibraryPicker(onPick: (files: MaterialPick[]) => void): void;
}) {
  const [project, setProject] = useState<CollabProjectDetails | null>(null);
  const [threadId, setThreadId] = useState("");
  const [tab, setTab] = useState<"threads" | "board" | "members" | "files">("threads");
  const [title, setTitle] = useState("");
  const [member, setMember] = useState("");
  const [role, setRole] = useState<CollabRole>("editor");
  const action = useAction();

  async function reload() {
    const updated = await api.getProject(id);
    setProject(current => {
      const known = new Map(current?.threads.map(thread => [thread.id, thread]));
      return { ...updated, threads: updated.threads.map(thread => {
        const previous = known.get(thread.id);
        return previous && previous.card_version > thread.card_version ? previous : thread;
      }) };
    });
  }

  useEffect(() => {
    let alive = true;
    void api.getProject(id).then(result => {
      if (alive) {
        setProject(result);
        setThreadId(result.threads[0]?.id ?? "");
      }
    }).catch(cause => {
      if (alive) action.setError(friendlyError(cause));
    });
    return () => { alive = false; };
  }, [api, id]);

  function addThread(thread: CollabThread) {
    setProject(current => current && { ...current, threads: [thread, ...current.threads] });
    setThreadId(thread.id);
    setTitle("");
  }

  if (!project) return <EmptyState>
    <Alert text={action.error} />
    {action.error ? <button type="button" disabled={action.busy} onClick={() => void action.run(reload)}>重试</button> : "正在加载项目…"}
  </EmptyState>;

  return <section className="collab-project">
    <header className="collab-section-header">
      <h2>{project.name}</h2>
      <div className="collab-tabs" aria-label="项目视图">
        <button type="button" aria-pressed={tab === "threads"} onClick={() => setTab("threads")}>共享任务</button>
        <button type="button" aria-pressed={tab === "board"} onClick={() => {
          setTab("board");
          void action.run(reload);
        }}>看板</button>
        <button type="button" aria-pressed={tab === "files"} onClick={() => setTab("files")}>文件</button>
        <button type="button" aria-pressed={tab === "members"} onClick={() => { setTab("members"); void action.run(reload); }}>
          成员 <small>{project.members.length}</small>
        </button>
        <button type="button" onClick={() => void action.run(reload)} disabled={action.busy}>刷新</button>
      </div>
    </header>
    <Alert text={action.error} />
    {tab === "members" ? <div className="collab-members">
      {project.role === "admin" && <form className="collab-form collab-inline" onSubmit={event => {
        event.preventDefault();
        void action.run(async () => {
          await api.setMember(id, member.trim(), role);
          setMember("");
          await reload();
        });
      }}>
        <label>Steplume 账号<input maxLength={64} value={member} onChange={event => setMember(event.target.value)} /></label>
        <label>权限<select value={role} onChange={event => setRole(event.target.value as CollabRole)}>
          {Object.entries(roles).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <button className="collab-primary" type="submit" disabled={action.busy || !member.trim()}>添加或更新成员</button>
      </form>}
      <ul>
        {project.members.map(item => <li key={item.id}>
          <strong>{item.username}</strong><span>{roles[item.role]}</span>
          {project.role === "admin" && item.id !== project.owner_id && <button type="button"
            aria-label={"移除 " + item.username} disabled={action.busy}
            onClick={() => void action.run(async () => { await api.removeMember(id, item.id); await reload(); })}>移除</button>}
        </li>)}
      </ul>
    </div> : tab === "files" ? <CollabFiles api={api} project={project} onRevoked={onRevoked}
      onOpenThread={thread => {
        setThreadId(thread);
        setTab("threads");
        if (!project.threads.some(item => item.id === thread)) void action.run(reload);
      }} /> : tab === "board" ? <CollabBoard api={api} project={project} reload={reload}
      onOpen={thread => { setThreadId(thread); setTab("threads"); }}
      onSaved={card => setProject(current => current && {
        ...current, threads: current.threads.map(thread => thread.id === card.id ? card : thread),
      })} /> : <div className="collab-task-layout">
      <aside className="collab-threads" aria-label="共享任务列表">
        {project.role !== "viewer" && <form className="collab-form" onSubmit={event => {
          event.preventDefault();
          void action.run(async () => addThread(await api.createThread(id, title.trim())));
        }}>
          <label htmlFor="collab-thread-title">任务标题</label>
          <input id="collab-thread-title" maxLength={160} value={title} onChange={event => setTitle(event.target.value)} />
          <button type="submit" disabled={action.busy || !title.trim()}>新建共享任务</button>
        </form>}
        <div className="collab-menu">
          {project.threads.map(thread => <button key={thread.id} type="button" aria-pressed={threadId === thread.id}
            onClick={() => setThreadId(thread.id)}>{thread.title}</button>)}
        </div>
      </aside>
      {threadId ? <ThreadPanel key={threadId} api={api} id={threadId} onRevoked={onRevoked} openLink={openLink} openLibraryPicker={openLibraryPicker} />
        : <EmptyState>暂无共享任务。</EmptyState>}
    </div>}
  </section>;
}

function turnLabel(turn: CollabTurn) {
  if (turn.dispatch_state === "stopping") return "正在停止";
  if (turn.dispatch_state === "confirming") return "正在确认引擎状态";
  if (turn.status === "queued" && turn.queue_position) return "排队第 " + turn.queue_position + " 位";
  return statusText[turn.status];
}

function ThreadPanel({ api, id, onRevoked, openLink, openLibraryPicker }: {
  api: CollabApi; id: string; onRevoked(): void; openLink(url: string): void;
  openLibraryPicker(onPick: (files: MaterialPick[]) => void): void;
}) {
  const [snapshot, setSnapshot] = useState<CollabSnapshot | null>(null);
  const [history, setHistory] = useState<{ turns: CollabTurn[]; before: number | null } | null>(null);
  const [linkedTurns, setLinkedTurns] = useState<CollabTurn[]>([]);
  const [jump, setJump] = useState<number | null>(null);
  const [connection, setConnection] = useState<"connecting" | "connected" | "error">("connecting");
  const [draft, setDraft] = useState("");
  const [projectFiles, setProjectFiles] = useState<MaterialPick[]>([]);
  const [response, setResponse] = useState("");
  const [replied, setReplied] = useState("");
  const [archived, setArchived] = useState<Set<number>>(() => new Set());
  const [generation, setGeneration] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const toSend = useRef<{ key: string; id: string } | null>(null);
  const retryIds = useRef(new Map<number, string>());
  const revoked = useRef(onRevoked);
  revoked.current = onRevoked;
  const action = useAction();

  useEffect(() => {
    const token = crypto.randomUUID();
    const unbind = api.onEvent((incoming, event) => {
      if (incoming !== token) return;
      switch (event.type) {
        case "snapshot":
          setSnapshot(event.snapshot);
          setConnection("connected");
          break;
        case "connecting":
        case "connected":
          setConnection(event.type);
          break;
        case "error":
          setSnapshot(null);
          setHistory(null);
          setLinkedTurns([]);
          setConnection("error");
          action.setError(event.message);
          break;
        case "revoked":
          setSnapshot(null);
          setHistory(null);
          setLinkedTurns([]);
          revoked.current();
      }
    });
    void api.subscribe(id, token).catch(cause => {
      setConnection("error");
      action.setError(friendlyError(cause));
    });
    return () => { unbind(); void api.unsubscribe(token).catch(() => {}); };
  }, [api, id, generation]);

  useLayoutEffect(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [snapshot]);

  useLayoutEffect(() => {
    if (jump == null) return;
    document.getElementById("collab-turn-" + jump)?.scrollIntoView({ block: "nearest" });
    setJump(null);
  }, [jump]);

  const pending = snapshot?.active_turn?.pending_input;
  const pendingTurn = snapshot?.active_turn;
  const canWrite = snapshot !== null && snapshot.role !== "viewer";
  const options = responseOptions(pending?.options);
  const before = history ? history.before : snapshot?.before;
  const turns = new Map<number, CollabTurn>();
  for (const turn of linkedTurns) turns.set(turn.id, turn);
  for (const turn of history?.turns ?? []) turns.set(turn.id, turn);
  for (const turn of snapshot?.turns ?? []) turns.set(turn.id, turn);
  if (pendingTurn) turns.set(pendingTurn.id, pendingTurn);
  const visible = [...turns.values()].sort((a, b) => a.position - b.position);

  function openHandoffResult(entry: CollabHandoff) {
    const turnId = entry.last_completed_task_id;
    if (turnId == null) return;
    follow.current = false;
    if (turns.has(turnId)) {
      setJump(turnId);
    } else if (entry.last_completed_position != null) {
      const position = entry.last_completed_position;
      void action.run(async () => {
        const page = await api.getThread(id, position + 1);
        const turn = page.turns.find(item => item.id === turnId);
        if (!turn) throw Error("找不到交接前的运行结果");
        setLinkedTurns(current => [...current.filter(item => item.id !== turn.id), turn]);
        setJump(turnId);
      });
    }
  }

  function submitResponse(approved?: boolean, answer = response.trim()) {
    if (!pending || !pendingTurn) return;
    void action.run(async () => {
      await api.reply(id, pendingTurn.id, { request_id: pending.request_id, answer, approved });
      setReplied(pending.request_id);
      setResponse("");
    });
  }

  return <section className="collab-thread">
    <header className="collab-section-header collab-thread-header">
      <h3>{snapshot?.thread.title ?? "共享任务"}</h3>
      <StatusText as="span" tone={connection === "error" ? "danger" : "info"}>{connection === "connected" ? "实时同步" : connection === "error" ? "同步已停止" : "正在连接…"}</StatusText>
    </header>
    <Alert text={action.error} />
    {snapshot && snapshot.handoffs.length > 0 && <details className="collab-handoffs">
      <summary>交接记录</summary>
      <ol>{snapshot.handoffs.map(entry => <li key={entry.id}>
        <strong>{entry.from_user ? entry.from_user + " → " : ""}{entry.to_user ?? "待分配"}</strong>
        <span>{entry.actor} · {date.format(new Date(entry.created_at))}</span>
        {entry.note && <p>{entry.note}</p>}
        {entry.last_completed_position != null && <button type="button" onClick={() => openHandoffResult(entry)}
          disabled={action.busy}>打开交接前的结果</button>}
      </li>)}</ol>
    </details>}
    {connection === "error" && <button className="collab-retry" onClick={() => {
      action.setError("");
      setGeneration(value => value + 1);
    }}>重新连接</button>}
    <div className="collab-messages" ref={scroll} onScroll={() => {
      const node = scroll.current;
      if (node) follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 120;
    }}>
      {before != null && <button type="button" disabled={action.busy} onClick={() => void action.run(async () => {
        follow.current = false;
        const page = await api.getThread(id, before);
        setHistory(current => ({ turns: [...page.turns, ...(current?.turns ?? [])], before: page.before }));
      })}>加载更早消息</button>}
      {!visible.length && snapshot && <EmptyState>这项任务还没有消息。</EmptyState>}
      {visible.map(turn => <article className="collab-turn" key={turn.id} id={"collab-turn-" + turn.id}>
        <header>
          <strong>{turn.author}{turn.retry_of_id != null && " · 重试"}{turn.source === "local-team" && " · 本地 Team"}</strong><span>
            {turn.created_at && <time dateTime={turn.created_at}>{date.format(new Date(turn.created_at))} · </time>}
            {turnLabel(turn)}
          </span>
        </header>
        <p className="collab-user-message">{turn.text}</p>
        {!!turn.files?.length && <ul className="collab-progress" aria-label="本轮项目资料">
          {turn.files.map(file => <li key={file.id}>{file.name} · 版本 {file.id.slice(0, 8)}</li>)}
        </ul>}
        {turn.plan.length > 0 && <ul className="collab-plan">
          {turn.plan.map(step => <li key={step.id}>{step.title}{step.status === "completed" && " ✓"}</li>)}
        </ul>}
        {turn.progress.length > 0 && <ul className="collab-progress">
          {turn.progress.map((line, index) => <li key={index}>{line}</li>)}
        </ul>}
        {turn.result && <ReplyMarkdown text={turn.result} openLink={openLink} />}
        {turn.error && <Alert text={turn.error} />}
        {turn.can_stop && <button type="button" disabled={action.busy}
          onClick={() => void action.run(async () => { await api.stopTurn(id, turn.id); })}>
          {turn.dispatch_state === "waiting" ? "取消排队" : "停止本轮"}
        </button>}
        {turn.can_retry && <button type="button" disabled={action.busy}
          onClick={() => void action.run(async () => {
            const requestId = retryIds.current.get(turn.id) ?? crypto.randomUUID();
            retryIds.current.set(turn.id, requestId);
            await api.retryTurn(id, turn.id, requestId);
            retryIds.current.delete(turn.id);
            follow.current = true;
          })}>重试本轮</button>}
        {turn.artifacts.map(file => <div className="collab-inline" key={file.id}>
          <button type="button" disabled={action.busy}
            onClick={() => void action.run(async () => { await api.download(id, file.id, file.name); })}>下载 {file.name}</button>
          {canWrite && <button type="button" disabled={action.busy || archived.has(file.id)}
            onClick={() => void action.run(async () => {
              await api.archiveArtifact(id, file.id);
              setArchived(current => new Set([...current, file.id]));
            })}>{archived.has(file.id) ? "已归档到项目文件" : "归档到项目文件"}</button>}
        </div>)}
      </article>)}
    </div>
    {pending && pending.request_id !== replied && <section className="collab-input-request">
      <strong>{pending.kind === "ask" ? pending.question || "Agent 需要补充信息" : pending.summary || "Agent 请求审批"}</strong>
      {canWrite && (pending.kind === "ask" ? <>
        {options.length > 0 && <div className="collab-inline">
          {options.map((option, index) => <button type="button" key={index} disabled={action.busy}
            onClick={() => submitResponse(undefined, option.id)}>{option.label}</button>)}
        </div>}
        {(pending.allow_free_text !== false || options.length === 0) &&
          <form className="collab-form collab-inline" onSubmit={event => { event.preventDefault(); submitResponse(); }}>
            <input aria-label="回答 Agent" maxLength={8000} value={response} onChange={event => setResponse(event.target.value)} />
            <button type="submit" disabled={action.busy || !response.trim()}>提交回答</button>
          </form>}
      </> : pendingTurn?.can_approve && <div className="collab-inline">
        <button type="button" disabled={action.busy} onClick={() => submitResponse(false)}>拒绝</button>
        <button type="button" disabled={action.busy} className="collab-primary" onClick={() => submitResponse(true)}>允许</button>
      </div>)}
    </section>}
    {canWrite && snapshot && <CollabTeam api={api} thread={id} project={snapshot.thread.project_id} openLink={openLink} openLibraryPicker={openLibraryPicker} />}
    {snapshot && <CollabRepo api={api} thread={id} project={snapshot.thread.project_id} role={snapshot.role} openLink={openLink} />}
    {canWrite && <form className="collab-composer" onSubmit={event => {
      event.preventDefault();
      void action.run(async () => {
        const text = draft.trim();
        const ids = projectFiles.map(file => file.id);
        const key = JSON.stringify([text, ids]);
        if (toSend.current?.key !== key) toSend.current = { key, id: crypto.randomUUID() };
        await api.sendMessage(id, text, toSend.current.id, ids);
        toSend.current = null;
        setProjectFiles([]);
        setDraft(current => current.trim() === text ? "" : current);
        follow.current = true;
      });
    }}>
      <textarea aria-label="共享消息" placeholder="向共享任务发送消息" rows={2} maxLength={8000}
        value={draft} onChange={event => setDraft(event.target.value)} />
      {snapshot && <CollabFilePicker api={api} project={snapshot.thread.project_id} selected={projectFiles} onChange={setProjectFiles} disabled={action.busy} />}
      <button type="submit" className="collab-primary" disabled={action.busy || !draft.trim()}>发送</button>
    </form>}
  </section>;
}
