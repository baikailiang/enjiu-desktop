import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { isApprovalMode } from "../contracts";
import type {
  ConversationGroup,
  Snapshot,
  Start,
  Run,
  Session,
  Workspace,
  Entry,
  UsageTotals,
  UsageByModel,
  UsageEntry,
  UsagePage,
  UsageQuery,
  ModelPrice,
  UsageSummary,
} from "../contracts";
function groupRow(row: Record<string, unknown>): ConversationGroup {
  return {
    id: String(row.id),
    name: String(row.name),
    createdAt: Number(row.createdAt),
    pinnedAt: Number(row.pinnedAt),
    ...(row.icon ? { icon: String(row.icon) as ConversationGroup["icon"] } : {}),
    ...(row.color ? { color: String(row.color) as ConversationGroup["color"] } : {}),
    ...(Number(row.archivedAt) ? { archivedAt: Number(row.archivedAt) } : {}),
  };
}
function fingerprint(input: Start, selectionKey?: string) {
  return JSON.stringify(selectionKey ? { ...input, connectorSelectionKey: selectionKey } : input);
}

import type { PlazaSource } from "../contracts/plaza";
import type { TaskReferenceSource } from "../contracts/task-references";
import type { LocalTeamRun } from "../contracts/team";
import type { TaskAttachment } from "../contracts/attachments";

export class Store {
  readonly db: DatabaseSync;
  constructor(
    file: string,
    private changed: () => void = () => {},
  ) {
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
   CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY,root TEXT UNIQUE NOT NULL,kind TEXT NOT NULL DEFAULT 'files');
   CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,workspace TEXT REFERENCES workspaces(id),title TEXT NOT NULL, restored INTEGER DEFAULT 0);
   CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,session TEXT REFERENCES sessions(id),requestId TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,prompt TEXT NOT NULL,status TEXT NOT NULL,result TEXT NOT NULL DEFAULT '',mode TEXT NOT NULL DEFAULT 'do',abilities TEXT);
   CREATE TABLE IF NOT EXISTS schedule_conversation_drafts(
     id TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
     owner TEXT NOT NULL, body TEXT NOT NULL, plan_id TEXT);
   CREATE TABLE IF NOT EXISTS task_media_sources(
     run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, id TEXT NOT NULL, ref TEXT NOT NULL,
     name TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, mtime REAL NOT NULL, sha256 TEXT NOT NULL, PRIMARY KEY(run,id));
   CREATE TABLE IF NOT EXISTS run_attachments(
     run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, id TEXT NOT NULL, name TEXT NOT NULL,
     file TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT, kind TEXT,
     readable INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(run,id));
   CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,run TEXT REFERENCES runs(id),type TEXT NOT NULL,text TEXT NOT NULL,ref TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS connector_session_owners(session TEXT PRIMARY KEY REFERENCES sessions(id), owner TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS calls(run TEXT REFERENCES runs(id),id TEXT,signature TEXT NOT NULL,result TEXT,PRIMARY KEY(run,id));
   CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY,run TEXT REFERENCES runs(id),content TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS task_runtime_cleanup(id TEXT PRIMARY KEY,workspace TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS conversation_groups(id TEXT PRIMARY KEY,name TEXT NOT NULL,createdAt INTEGER NOT NULL,pinnedAt INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE IF NOT EXISTS token_usage(
     event_seq INTEGER PRIMARY KEY, run TEXT NOT NULL REFERENCES runs(id), session TEXT NOT NULL REFERENCES sessions(id),
     provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', input_tokens INTEGER NOT NULL DEFAULT 0,
     output_tokens INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0,
     total_tokens INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS token_usage_session ON token_usage(session,at);
   CREATE INDEX IF NOT EXISTS token_usage_model ON token_usage(provider,model);
   CREATE TABLE IF NOT EXISTS model_prices(
     provider TEXT NOT NULL, model TEXT NOT NULL, input REAL NOT NULL DEFAULT 0, output REAL NOT NULL DEFAULT 0,
     cache_read REAL NOT NULL DEFAULT 0, cache_write REAL NOT NULL DEFAULT 0, PRIMARY KEY(provider,model));
   `);
    this.tx(() => {
      const column = (table: string, name: string) =>
        this.db
          .prepare("PRAGMA table_info(" + table + ")")
          .all()
          .some((r) => r.name === name);
      const add = (table: string, name: string, ddl: string) => {
        if (!column(table, name)) this.db.exec("ALTER TABLE " + table + " ADD COLUMN " + ddl);
      };
      add("sessions", "agentId", "agentId TEXT NOT NULL DEFAULT ''");
      add("sessions", "expertVersion", "expertVersion TEXT NOT NULL DEFAULT ''");
      add("sessions", "previousExpertId", "previousExpertId TEXT NOT NULL DEFAULT ''");
      add("sessions", "previousExpertVersion", "previousExpertVersion TEXT NOT NULL DEFAULT ''");
      add("sessions", "hostSessionId", "hostSessionId TEXT");
      add("sessions", "hostDraftId", "hostDraftId TEXT");
      add("sessions", "projectId", "projectId TEXT");
      add("sessions", "execution", "execution TEXT");
      add("sessions", "teamThread", "teamThread TEXT");
      add("sessions", "taskBase", "taskBase TEXT");
      add("sessions", "taskDate", "taskDate TEXT NOT NULL DEFAULT ''");
      add("sessions", "taskLeaf", "taskLeaf TEXT NOT NULL DEFAULT ''");
      add("sessions", "trial", "trial INTEGER NOT NULL DEFAULT 0");
      add("sessions", "groupId", "groupId TEXT");
      add("sessions", "pinnedAt", "pinnedAt INTEGER NOT NULL DEFAULT 0");
      add("sessions", "archivedAt", "archivedAt INTEGER NOT NULL DEFAULT 0");
      add("conversation_groups", "icon", "icon TEXT");
      add("conversation_groups", "color", "color TEXT");
      add("conversation_groups", "archivedAt", "archivedAt INTEGER NOT NULL DEFAULT 0");
      add("artifacts", "format", "format TEXT NOT NULL DEFAULT 'md'");
      add("artifacts", "binary", "binary INTEGER NOT NULL DEFAULT 0");
      add("artifacts", "sourceArtifactId", "sourceArtifactId TEXT");
      add("workspaces", "kind", "kind TEXT NOT NULL DEFAULT 'files'");
      add("runs", "mode", "mode TEXT NOT NULL DEFAULT 'do'");
      add("runs", "abilities", "abilities TEXT");
      add("runs", "approvalMode", "approvalMode TEXT");
      add("runs", "expertVersion", "expertVersion TEXT NOT NULL DEFAULT ''");
      add("runs", "expertKind", "expertKind TEXT NOT NULL DEFAULT 'builtin'");
      add("runs", "skillVersions", "skillVersions TEXT");
      add("runs", "draftId", "draftId TEXT");
      add("runs", "draftRevision", "draftRevision INTEGER");
      add("runs", "trial", "trial INTEGER NOT NULL DEFAULT 0");
      add("runs", "unread", "unread INTEGER NOT NULL DEFAULT 0");
      add("runs", "publishedId", "publishedId INTEGER");
      add("events", "at", "at INTEGER");
      add("events", "callId", "callId TEXT");
      add("events", "detail", "detail TEXT");
      this.db.exec("CREATE INDEX IF NOT EXISTS events_run_seq ON events(run,seq)");
      this.db.exec("CREATE INDEX IF NOT EXISTS run_attachments_run ON run_attachments(run)");
      this.db.exec("CREATE INDEX IF NOT EXISTS run_attachments_id ON run_attachments(id)");
      this.db.exec("PRAGMA user_version=8");
    });
    for (const row of this.db
      .prepare(
        "SELECT id FROM runs WHERE status IN ('queued','preparing','running','waiting','cancelling')",
      )
      .all())
      this.finish(String(row.id), "interrupted", "上次退出时任务尚未结束，请核对输入与授权后重试");
  }
  tx<T>(action: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  workspace(root: string, kind: "files" | "ask" = "files") {
    this.db
      .prepare("INSERT OR IGNORE INTO workspaces(id,root,kind) VALUES (?,?,?)")
      .run(randomUUID(), root, kind);
    if (kind === "ask")
      this.db.prepare("UPDATE workspaces SET kind='ask' WHERE root=?").run(root);
    return String(
      this.db.prepare("SELECT id FROM workspaces WHERE root=?").get(root)!.id,
    );
  }
  root(id: string) {
    const row = this.db
      .prepare("SELECT root FROM workspaces WHERE id=?")
      .get(id);
    if (!row) throw Error("工作区未授权");
    return String(row.root);
  }
  workspaceKind(id: string): "files" | "ask" {
    const row = this.db
      .prepare("SELECT kind FROM workspaces WHERE id=?")
      .get(id);
    if (!row) throw Error("工作区未授权");
    return row.kind === "ask" ? "ask" : "files";
  }
  group(id: string): ConversationGroup | undefined {
    const row = this.db
      .prepare("SELECT id,name,createdAt,pinnedAt,icon,color,archivedAt FROM conversation_groups WHERE id=?")
      .get(id);
    return row ? groupRow(row) : undefined;
  }
  listGroups(): ConversationGroup[] {
    return this.db
      .prepare("SELECT id,name,createdAt,pinnedAt,icon,color,archivedAt FROM conversation_groups ORDER BY (pinnedAt>0) DESC,pinnedAt DESC,createdAt DESC,rowid DESC")
      .all()
      .map(groupRow);
  }
  groupName(value: unknown, excludeId = "") {
    if (typeof value !== "string") throw Error("请输入分组名称");
    const name = value.trim();
    if (!name) throw Error("请输入分组名称");
    if (name.length > 30) throw Error("分组名称最多 30 个字符");
    if (this.db.prepare("SELECT id FROM conversation_groups WHERE lower(name)=lower(?) AND id<>?").get(name, excludeId))
      throw Error("分组名称已存在");
    return name;
  }
  createGroup(value: unknown, appearance?: { icon?: string; color?: string }): ConversationGroup {
    const name = this.groupName(value);
    const id = randomUUID();
    this.db.prepare("INSERT INTO conversation_groups(id,name,createdAt,pinnedAt,icon,color) VALUES (?,?,?,0,?,?)")
      .run(id, name, Date.now(), appearance?.icon ?? null, appearance?.color ?? null);
    this.changed();
    return this.group(id)!;
  }
  renameGroup(id: string, value: unknown): ConversationGroup {
    if (!this.group(id)) throw Error("分组不存在");
    const name = this.groupName(value, id);
    this.db.prepare("UPDATE conversation_groups SET name=? WHERE id=?").run(name, id);
    this.changed();
    return this.group(id)!;
  }
  /** 分组关联本地文件夹时：把组内会话转到新项目下并删除原分组。 */
  attachGroupToProject(groupId: string, projectId: string) {
    if (!this.group(groupId)) throw Error("分组不存在");
    const sessions = this.db
      .prepare("SELECT id,taskBase,taskDate,taskLeaf FROM sessions WHERE groupId=?")
      .all(groupId)
      .map(row => ({
        id: String(row.id),
        base: String(row.taskBase ?? ""),
        date: String(row.taskDate ?? ""),
        leaf: String(row.taskLeaf ?? ""),
      }));
    this.db.prepare("UPDATE sessions SET projectId=?,groupId=NULL WHERE groupId=?").run(projectId, groupId);
    this.db.prepare("DELETE FROM conversation_groups WHERE id=?").run(groupId);
    this.changed();
    return sessions;
  }
  archiveGroup(id: string, archived: boolean) {
    if (!this.group(id)) throw Error("分组不存在");
    this.db.prepare("UPDATE conversation_groups SET archivedAt=? WHERE id=?")
      .run(archived ? Date.now() : 0, id);
    this.changed();
  }
  updateGroup(id: string, value: unknown, appearance?: { icon?: string; color?: string }) {
    if (!this.group(id)) throw Error("分组不存在");
    const name = this.groupName(value, id);
    this.db.prepare("UPDATE conversation_groups SET name=?,icon=?,color=? WHERE id=?")
      .run(name, appearance?.icon ?? null, appearance?.color ?? null, id);
    this.changed();
    return this.group(id)!;
  }
  pinGroup(id: string, pinned: boolean) {
    if (!this.group(id)) throw Error("分组不存在");
    this.db.prepare("UPDATE conversation_groups SET pinnedAt=? WHERE id=?").run(pinned ? Date.now() : 0, id);
    this.changed();
  }
  deleteGroup(id: string) {
    if (!this.group(id)) throw Error("分组不存在");
    const changes = this.tx(() => {
      const detached = this.db.prepare("UPDATE sessions SET groupId=NULL WHERE groupId=?").run(id).changes;
      this.db.prepare("DELETE FROM conversation_groups WHERE id=?").run(id);
      return Number(detached);
    });
    this.changed();
    return changes;
  }
  pinSession(session: string, pinned: boolean) {
    if (!this.db.prepare("SELECT 1 FROM sessions WHERE id=?").get(session)) throw Error("任务不存在");
    this.db.prepare("UPDATE sessions SET pinnedAt=? WHERE id=?").run(pinned ? Date.now() : 0, session);
    this.changed();
  }
  archiveSession(session: string, archived: boolean) {
    if (!this.db.prepare("SELECT 1 FROM sessions WHERE id=?").get(session)) throw Error("任务不存在");
    this.db.prepare("UPDATE sessions SET archivedAt=? WHERE id=?").run(archived ? Date.now() : 0, session);
    this.changed();
  }
  moveSession(session: string, groupId?: string) {
    if (groupId) {
      if (!this.group(groupId)) throw Error("目标分组已被删除，请重新选择分组");
      this.db.prepare("UPDATE sessions SET groupId=? WHERE id=?").run(groupId, session);
    } else this.db.prepare("UPDATE sessions SET groupId=NULL WHERE id=?").run(session);
    this.changed();
  }
  existing(input: Start, selectionKey?: string) {
    const row = this.db
      .prepare("SELECT id,fingerprint FROM runs WHERE requestId=?")
      .get(input.requestId);
    if (row && row.fingerprint !== fingerprint(input, selectionKey))
      throw Error("请求编号冲突");
    return row ? String(row.id) : undefined;
  }
  projectFor(input: Pick<Start, "session" | "projectId">) {
    if (!input.session) return input.projectId;
    const row = this.db.prepare("SELECT projectId FROM sessions WHERE id=?").get(input.session);
    if (!row || (input.projectId && input.projectId !== row.projectId)) throw Error("会话与项目工作区不匹配");
    return row.projectId ? String(row.projectId) : undefined;
  }
  private workspaceOf(input: Start) {
    if (!input.workspace) throw Error("缺少工作区");
    return input.workspace;
  }
  sessionTitle(id: string) {
    const row = this.db.prepare("SELECT title FROM sessions WHERE id=?").get(id);
    return row ? String(row.title) : "";
  }
  /** 先建一条空会话作为可见线程锚点；第一条任务开始前它没有 run。 */
  createSession(workspace: string, title: string, agentId = "", owner?: string) {
    this.root(workspace);
    const id = randomUUID();
    this.tx(() => {
      this.db.prepare(
        "INSERT INTO sessions(id,workspace,title,agentId,expertVersion,trial) VALUES (?,?,?,?,?,0)",
      ).run(id, workspace, title.slice(0, 56), agentId, "");
      if (owner) this.db.prepare("INSERT INTO connector_session_owners(session,owner) VALUES (?,?)").run(id, owner);
    });
    this.changed();
    return id;
  }
  /** 把创建会话挂到宿主线程；宿主在侧栏只出现一次。 */
  setSessionHost(session: string, host: string) {
    if (!session || !host || session === host) return;
    const info = this.db.prepare("UPDATE sessions SET hostSessionId=? WHERE id=?").run(host, session);
    if (info.changes) this.changed();
  }
  /** 记住宿主线程当前内联的草稿，用于把创建回合的 run 带进时间线。 */
  setSessionDraft(host: string, draft: string) {
    if (!host || !draft) return;
    const info = this.db.prepare("UPDATE sessions SET hostDraftId=? WHERE id=?").run(draft, host);
    if (info.changes) this.changed();
  }
  clearSessionDraft(host: string) {
    const info = this.db.prepare("UPDATE sessions SET hostDraftId=NULL WHERE id=?").run(host);
    if (info.changes) this.changed();
  }
  renameSession(id: string, title: string) {
    const clean = title.trim().slice(0, 56);
    if (!clean) return;
    const info = this.db.prepare("UPDATE sessions SET title=? WHERE id=?").run(clean, id);
    if (info.changes) this.changed();
  }
  /** 放弃创建后清掉只为创建而建的空线程，已有任务的会话保留。 */
  dropEmptySession(id: string) {
    const info = this.db.prepare(
      "DELETE FROM sessions WHERE id=? AND NOT EXISTS(SELECT 1 FROM runs WHERE session=?)",
    ).run(id, id);
    if (info.changes) this.changed();
  }
  sessionAgent(input: Start) {
    if (!input.session) return input.agentId ?? "";
    const workspace = this.workspaceOf(input);
    const row = this.db
      .prepare("SELECT agentId FROM sessions WHERE id=? AND workspace=?")
      .get(input.session, workspace);
    if (!row) throw Error("会话与工作区不匹配");
    if (input.agentId !== undefined && input.agentId !== row.agentId)
      throw Error("已有会话不能切换助手");
    return String(row.agentId);
  }
  sessionExpertState(input: Start) {
    if (!input.session) return undefined;
    const workspace = this.workspaceOf(input);
    const row = this.db
      .prepare("SELECT agentId, expertVersion, previousExpertId FROM sessions WHERE id=? AND workspace=?")
      .get(input.session, workspace) as
      | { agentId: string; expertVersion: string; previousExpertId: string }
      | undefined;
    if (!row) throw Error("会话与工作区不匹配");
    return {
      agentId: String(row.agentId ?? ""),
      expertVersion: String(row.expertVersion ?? ""),
      previousExpertId: String(row.previousExpertId ?? ""),
    };
  }
  bindSessionExpert(
    input: Start,
    agentId: string,
    version: string,
    previous?: { id: string; version: string },
  ) {
    if (!input.session) return;
    const workspace = this.workspaceOf(input);
    if (previous)
      this.db
        .prepare(
          "UPDATE sessions SET previousExpertId=?, previousExpertVersion=?, agentId=?, expertVersion=? WHERE id=? AND workspace=?",
        )
        .run(previous.id, previous.version, agentId, version, input.session, workspace);
    else
      this.db
        .prepare("UPDATE sessions SET agentId=?, expertVersion=? WHERE id=? AND workspace=?")
        .run(agentId, version, input.session, workspace);
  }
  sessionExpertVersion(input: Start) {
    if (!input.session) return input.expertVersion ?? "";
    const workspace = this.workspaceOf(input);
    const row = this.db
      .prepare("SELECT expertVersion FROM sessions WHERE id=? AND workspace=?")
      .get(input.session, workspace) as { expertVersion?: string } | undefined;
    if (!row) throw Error("会话与工作区不匹配");
    return String(row.expertVersion ?? "");
  }
  connectorOwner(session: string) {
    return this.db.prepare("SELECT owner FROM connector_session_owners WHERE session=?")
      .get(session)?.owner as string | undefined;
  }

  sessionExecution(session: string) {
    return this.db.prepare("SELECT execution,teamThread FROM sessions WHERE id=?")
      .get(session) as { execution: "team" | null; teamThread: string | null } | undefined;
  }

  localTeamRuns(thread: string, owner: string): LocalTeamRun[] {
    const rows = this.db.prepare(`SELECT r.id,r.prompt,r.status,r.result,r.publishedId FROM runs r
      JOIN sessions s ON s.id=r.session JOIN connector_session_owners o ON o.session=s.id
      WHERE s.teamThread=? AND o.owner=? ORDER BY r.rowid DESC LIMIT 20`)
      .all(thread, owner) as unknown as Omit<LocalTeamRun, "progress">[];
    return rows.map(row => ({ ...row, progress: this.db.prepare(`SELECT e.type || ':' || e.ref AS key,e.text
      FROM events e JOIN (SELECT MAX(seq) AS seq FROM events WHERE run=?
        AND type IN ('team.task','team.member') GROUP BY type,ref) latest ON latest.seq=e.seq ORDER BY e.seq`)
      .all(row.id) as unknown as LocalTeamRun["progress"] }));
  }

  localTeamRun(thread: string, owner: string, run: string) {
    return this.db.prepare(`SELECT r.id,r.session,r.prompt,r.status,r.result,r.publishedId FROM runs r
      JOIN sessions s ON s.id=r.session JOIN connector_session_owners o ON o.session=s.id
      WHERE s.teamThread=? AND o.owner=? AND r.id=?`).get(thread, owner, run) as
      (Omit<LocalTeamRun, "progress"> & { session: string }) | undefined;
  }

  begin(input: Start, owner?: string, selectionKey?: string, plazaDocuments?: PlazaSource[], prepareSession?: (id: string) => void,
    submission?: { queued: boolean; request?: Start; teamThread?: string; taskReference?: TaskReferenceSource }) {
    const session = input.session ?? randomUUID(),
      id = randomUUID(),
      workspace = this.workspaceOf(input);
    this.tx(() => {
      this.root(workspace);
      if (!input.session && input.groupId && !this.group(input.groupId))
        throw Error("目标分组已被删除，请重新选择分组");
      if (input.session) {
        if (
          !this.db
            .prepare("SELECT id FROM sessions WHERE id=? AND workspace=?")
            .get(session, workspace)
        )
          throw Error("会话与工作区不匹配");
      } else
        this.db
          .prepare(
            "INSERT INTO sessions(id,workspace,title,agentId,expertVersion,trial,groupId) VALUES (?,?,?,?,?,?,?)",
          )
          .run(
            session,
            workspace,
            input.prompt.slice(0, 56),
            input.agentId ?? "",
            input.expertVersion ?? "",
            input.trial ? 1 : 0,
            input.groupId ?? null,
          );
      if (!input.session) {
        if (input.projectId) this.db.prepare("UPDATE sessions SET projectId=? WHERE id=?").run(input.projectId,session);
        if (input.execution === "team") this.db.prepare("UPDATE sessions SET execution='team',teamThread=? WHERE id=?")
          .run(submission?.teamThread ?? null, session);
      }
      prepareSession?.(session);
      if (owner)
        this.db.prepare("INSERT OR IGNORE INTO connector_session_owners(session,owner) VALUES (?,?)")
          .run(session, owner);
      const abilities =
        input.skills === undefined && input.connectors === undefined && !plazaDocuments?.length && !input.skillNames && !submission?.taskReference
          ? null
          : JSON.stringify({
              skills: input.skills ?? [],
              connectors: input.connectors ?? [],
              plazaDocuments: plazaDocuments?.length ? plazaDocuments : undefined,
              skillNames: input.skillNames,
              taskReference: submission?.taskReference,
            });
      this.db
        .prepare(
          "INSERT INTO runs(id,session,requestId,fingerprint,prompt,status,mode,approvalMode,abilities,expertVersion,expertKind,skillVersions,draftId,draftRevision,trial) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        )
        .run(
          id,
          session,
          input.requestId,
          fingerprint(submission?.request ?? input, selectionKey),
          input.prompt,
          submission?.queued ? "queued" : "running",
          input.mode ?? "do",
          input.approvalMode ?? null,
          abilities,
          input.expertVersion ?? "",
          input.expertKind ?? "builtin",
          input.skillVersions ? JSON.stringify(input.skillVersions) : null,
          input.builderDraftId ?? input.trialDraftId ?? input.trialSkillDraftId ?? null,
          input.draftRevision ?? null,
          input.trial ? 1 : 0,
        );
      this.log(id, submission?.queued ? "run.queued" : "run.started", submission?.queued ? "任务已提交" : "开始任务");
    });
    this.changed();
    return { id, session };
  }
  log(run: string, type: string, text: string, ref = "", callId = "", detail = "") {
    const at = Date.now();
    const info = this.db
      .prepare("INSERT INTO events(run,type,text,ref,at,callId,detail) VALUES (?,?,?,?,?,?,?)")
      .run(run, type, text, ref, at, callId, detail);
    if (type === "usage.updated") this.recordUsage(Number(info.lastInsertRowid), run, text, detail, at);
  }
  private recordUsage(eventSeq: number, run: string, text: string, detail: string, at: number) {
    let usage: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      usage = parsed as Record<string, unknown>;
    } catch { return; }
    const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
    const input = number(usage.inputTokens);
    const output = number(usage.outputTokens);
    const cacheRead = number(usage.cacheReadTokens);
    const cacheWrite = number(usage.cacheWriteTokens);
    if (!input && !output && !cacheRead && !cacheWrite) return;
    const session = this.db.prepare("SELECT session FROM runs WHERE id=?").get(run) as { session?: string } | undefined;
    if (!session?.session) return;
    let provider = "";
    let model = "";
    try {
      const attribution: unknown = JSON.parse(detail);
      if (attribution && typeof attribution === "object") {
        const attr = attribution as Record<string, unknown>;
        provider = typeof attr.provider === "string" ? attr.provider : "";
        model = typeof attr.model === "string" ? attr.model : "";
      }
    } catch { /* 旧事件没有归属信息，保留为空 */ }
    const total = number(usage.totalTokens) || input + output + cacheRead + cacheWrite;
    this.db.prepare(`INSERT OR IGNORE INTO token_usage
      (event_seq,run,session,provider,model,input_tokens,output_tokens,cache_read,cache_write,total_tokens,at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(eventSeq, run, session.session, provider, model, input, output, cacheRead, cacheWrite, total, at);
  }
  emit(run: string, type: string, text: string, ref = "", callId = "", detail = "") {
    this.log(run, type, text, ref, callId, detail);
    this.changed();
  }
  status(id: string, value: string, event?: [string, string]) {
    this.tx(() => {
      this.db.prepare("UPDATE runs SET status=? WHERE id=?").run(value, id);
      if (event) this.log(id, ...event);
    });
    this.changed();
  }
  attachDocuments(id: string, documents: PlazaSource[]) {
    this.db.prepare("UPDATE runs SET abilities=json_set(COALESCE(abilities,'{}'),'$.plazaDocuments',json(?)) WHERE id=?")
      .run(JSON.stringify(documents), id);
  }
  /** 记录本轮用户消息附带的附件；副本已由主进程保存在应用目录里。 */
  recordAttachments(
    run: string,
    items: Array<{
      id: string;
      name: string;
      file: string;
      size: number;
      mime?: string;
      kind?: string;
      readable: boolean;
    }>,
  ) {
    if (!items.length) return;
    const insert = this.db.prepare(
      "INSERT OR REPLACE INTO run_attachments(run,id,name,file,size,mime,kind,readable) VALUES (?,?,?,?,?,?,?,?)",
    );
    this.tx(() => {
      for (const item of items)
        insert.run(run, item.id, item.name, item.file, item.size, item.mime ?? null, item.kind ?? null, item.readable ? 1 : 0);
    });
    this.changed();
  }
  attachmentIdsOfSession(session: string) {
    return (
      this.db
        .prepare(
          "SELECT DISTINCT a.id FROM run_attachments a JOIN runs r ON r.id=a.run WHERE r.session=?",
        )
        .all(session) as unknown as Array<{ id: string }>
    ).map((row) => String(row.id));
  }
  attachmentIds() {
    return (
      this.db.prepare("SELECT DISTINCT id FROM run_attachments").all() as unknown as Array<{ id: string }>
    ).map((row) => String(row.id));
  }
  finish(id: string, status: string, result: string) {
    this.tx(() => {
      const update = this.db
        .prepare(
          "UPDATE runs SET status=?,result=?,unread=? WHERE id=? AND status IN ('queued','preparing','running','waiting','cancelling')",
        )
        .run(status, result, status === "completed" ? 1 : 0, id);
      if (update.changes) this.log(id, "run." + status, result);
    });
    this.changed();
  }
  markRead(id: string) {
    const update = this.db.prepare("UPDATE runs SET unread=0 WHERE id=? AND unread=1").run(id);
    if (update.changes) this.changed();
  }
  lastAbilities(session: string) {
    const row = this.db
      .prepare(
        "SELECT mode,abilities FROM runs WHERE session=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(session) as { mode?: string; abilities?: string | null } | undefined;
    if (!row) return undefined;
    let parsed: { skills?: string[]; connectors?: string[] } = {};
    if (row.abilities) {
      try {
        parsed = JSON.parse(row.abilities);
      } catch {}
    }
    return {
      mode: row.mode === "ask" ? ("ask" as const) : ("do" as const),
      skills: Array.isArray(parsed.skills) ? parsed.skills : undefined,
      connectors: Array.isArray(parsed.connectors)
        ? parsed.connectors
        : undefined,
    };
  }
  eventsSince(runIds: string[], after: number): Entry[] {
    if (!runIds.length) return [];
    const events = this.db.prepare("SELECT * FROM events WHERE run IN (SELECT value FROM json_each(?)) AND seq>? ORDER BY seq")
      .all(JSON.stringify(runIds), after) as unknown as Entry[];
    const completedDrafts = events.filter(event => event.type === "tool.finished" &&
      event.text === "expert_draft_patch" && event.callId && !event.detail);
    if (completedDrafts.length) {
      // 旧回合只在工具的成功结果中记录保存后的确切版本。
      const lookup = this.db.prepare(`SELECT CASE WHEN json_valid(result) THEN json_extract(result, '$.revision') END AS revision
        FROM calls WHERE run=? AND id=?`);
      for (const event of completedDrafts) {
        const revision = lookup.get(event.run, event.callId!)?.revision;
        if (typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0) event.detail = String(revision);
      }
    }
    return events;
  }
  snapshot(includeEvents = true): Snapshot {
    const runs = this.db
      .prepare(
        "SELECT id,session,prompt,status,result,mode,approvalMode,abilities,expertVersion,expertKind,skillVersions,draftId,draftRevision,trial,unread FROM runs WHERE session IN (SELECT id FROM sessions WHERE teamThread IS NULL) ORDER BY rowid",
      )
      .all() as {
      id: string;
      session: string;
      prompt: string;
      status: string;
      result: string;
      mode: string;
      approvalMode: string | null;
      abilities: string | null;
      expertVersion: string | null;
      expertKind: string | null;
      skillVersions: string | null;
      draftId: string | null;
      draftRevision: number | null;
      trial: number;
      unread: number;
    }[];
    const attachments = new Map<string, TaskAttachment[]>();
    for (const row of this.db
      .prepare("SELECT run,id,name,size,mime,kind,readable FROM run_attachments ORDER BY rowid")
      .all() as unknown as Array<{
      run: string;
      id: string;
      name: string;
      size: number;
      mime: string | null;
      kind: string | null;
      readable: number;
    }>) {
      const list = attachments.get(String(row.run)) ?? [];
      list.push({
        id: String(row.id),
        name: String(row.name),
        size: Number(row.size),
        ...(row.mime ? { mime: String(row.mime) } : {}),
        ...(row.kind === "image" || row.kind === "audio" || row.kind === "video"
          ? { kind: row.kind }
          : {}),
        readable: Boolean(row.readable),
      });
      attachments.set(String(row.run), list);
    }
    return {
      workspaces: this.db
        .prepare("SELECT id,root,kind FROM workspaces ORDER BY rowid DESC")
        .all() as unknown as Workspace[],
      groups: this.listGroups().map(({ pinnedAt, ...group }) => ({
        ...group,
        ...(pinnedAt ? { pinnedAt } : {}),
      })),
      sessions: this.db
        .prepare(
          `SELECT s.id,s.workspace,s.title,s.agentId,s.expertVersion,s.trial,s.projectId,s.execution,s.groupId,
            s.pinnedAt,s.archivedAt,s.hostSessionId,s.hostDraftId,
            (SELECT MAX(e.at) FROM events e JOIN runs r ON r.id=e.run WHERE r.session=s.id) AS updatedAt
           FROM sessions s WHERE s.teamThread IS NULL ORDER BY s.rowid DESC`,
        )
        .all()
        .map(({ execution, updatedAt, groupId, pinnedAt, archivedAt, hostSessionId, hostDraftId, ...row }) => ({
          ...row,
          ...(updatedAt ? { updatedAt } : {}),
          ...(groupId ? { groupId } : {}),
          ...(pinnedAt ? { pinnedAt: Number(pinnedAt) } : {}),
          ...(archivedAt ? { archivedAt: Number(archivedAt) } : {}),
          ...(hostSessionId ? { hostSessionId: String(hostSessionId) } : {}),
          ...(hostDraftId ? { hostDraftId: String(hostDraftId) } : {}),
          ...(execution === "team" ? { execution } : {}),
          trial: Boolean(row.trial),
        })) as unknown as Session[],
      runs: runs.map((row) => {
        let abilities: { skills?: string[]; connectors?: string[]; plazaDocuments?: PlazaSource[]; skillNames?: Record<string, string>; taskReference?: TaskReferenceSource } = {};
        if (row.abilities) {
          try {
            abilities = JSON.parse(row.abilities);
          } catch {}
        }
        let skillVersions: Record<string, string> | undefined;
        if (row.skillVersions) {
          try {
            skillVersions = JSON.parse(row.skillVersions);
          } catch {}
        }
        return {
          id: row.id,
          session: row.session,
          prompt: row.prompt,
          status: row.status,
          result: row.result,
          mode: row.mode === "ask" ? "ask" : "do",
          approvalMode: isApprovalMode(row.approvalMode) ? row.approvalMode : undefined,
          skills: Array.isArray(abilities.skills) ? abilities.skills : undefined,
          connectors: Array.isArray(abilities.connectors)
            ? abilities.connectors
            : undefined,
          plazaDocuments: Array.isArray(abilities.plazaDocuments) ? abilities.plazaDocuments : undefined,
          taskReference: abilities.taskReference,
          expertVersion: row.expertVersion || undefined,
          expertKind:
            row.expertKind === "custom" ? ("custom" as const) : ("builtin" as const),
          skillVersions,
          skillNames: abilities.skillNames,
          draftId: row.draftId ?? undefined,
          draftRevision: row.draftRevision ?? undefined,
          trial: Boolean(row.trial),
          unread: Boolean(row.unread),
          ...(attachments.has(row.id) ? { attachments: attachments.get(row.id) } : {}),
        } as Run;
      }),
      events: includeEvents ? this.db
        .prepare("SELECT e.* FROM events e JOIN runs r ON r.id=e.run JOIN sessions s ON s.id=r.session WHERE s.teamThread IS NULL ORDER BY e.seq")
        .all() as unknown as Entry[] : [],
    };
  }

  // ---------- 用量统计 ----------
  private priceFor(provider: string, model: string, prices: Map<string, ModelPrice>): ModelPrice | undefined {
    return prices.get(provider + "\u0000" + model) ?? prices.get("\u0000" + model);
  }
  private costOf(row: {
    provider: string; model: string; input_tokens: number; output_tokens: number;
    cache_read: number; cache_write: number;
  }, prices: Map<string, ModelPrice>): number | null {
    const price = this.priceFor(row.provider, row.model, prices);
    if (!price) return null;
    // 计费输入 = 未缓存输入 + 缓存读 + 缓存写；各项互不重叠。
    return ((row.input_tokens * price.input) + (row.output_tokens * price.output) +
      (row.cache_read * price.cacheRead) + (row.cache_write * price.cacheWrite)) / 1_000_000;
  }
  private usageScope(owner: string) {
    // 与 mayReadSession 一致：无归属的本地任务对所有账号可见；有归属的仅本账号可见；排除团队线程。
    return `FROM token_usage u
      JOIN sessions s ON s.id=u.session
      LEFT JOIN connector_session_owners o ON o.session=s.id
      WHERE s.teamThread IS NULL AND (o.owner IS NULL OR o.owner=?)`;
  }
  /** 用量总览与按模型分组；owner 用于账号隔离。 */
  usageSummary(owner: string): UsageSummary {
    const prices = new Map<string, ModelPrice>();
    for (const row of this.db.prepare("SELECT provider,model,input,output,cache_read AS cacheRead,cache_write AS cacheWrite FROM model_prices").all() as unknown as ModelPrice[])
      prices.set(row.provider + "\u0000" + row.model, row);
    const scope = this.usageScope(owner);
    const rows = this.db.prepare(`SELECT u.provider,u.model,u.input_tokens,u.output_tokens,u.cache_read,u.cache_write,u.total_tokens ${scope}`)
      .all(owner) as {
      provider: string; model: string; input_tokens: number; output_tokens: number;
      cache_read: number; cache_write: number; total_tokens: number;
    }[];
    const byModel = new Map<string, UsageByModel>();
    let cost = 0;
    let fullyPriced = true;
    for (const row of rows) {
      const key = row.provider + "\u0000" + row.model;
      let group = byModel.get(key);
      if (!group) {
        group = {
          provider: row.provider, model: row.model, calls: 0,
          inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: 0, priced: !!this.priceFor(row.provider, row.model, prices), fullyPriced: true,
        };
        byModel.set(key, group);
      }
      const current: UsageByModel = group;
      current.calls += 1;
      current.inputTokens += row.input_tokens;
      current.outputTokens += row.output_tokens;
      current.cacheRead += row.cache_read;
      current.cacheWrite += row.cache_write;
      current.totalTokens += row.total_tokens;
      const charged = this.costOf(row, prices);
      if (charged === null) { fullyPriced = false; current.fullyPriced = false; }
      else { current.cost += charged; cost += charged; }
    }
    const totals: UsageTotals = {
      calls: rows.length,
      inputTokens: rows.reduce((sum, r) => sum + r.input_tokens, 0),
      outputTokens: rows.reduce((sum, r) => sum + r.output_tokens, 0),
      cacheRead: rows.reduce((sum, r) => sum + r.cache_read, 0),
      cacheWrite: rows.reduce((sum, r) => sum + r.cache_write, 0),
      totalTokens: rows.reduce((sum, r) => sum + r.total_tokens, 0),
      cost, fullyPriced,
    };
    return {
      totals,
      byModel: [...byModel.values()].sort((a, b) => b.totalTokens - a.totalTokens),
      pricedModels: [...prices.values()].sort((a, b) => a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model)),
    };
  }
  /** 消费明细分页（按时间倒序）。 */
  usagePage(owner: string, query: UsageQuery = {}): UsagePage {
    const prices = new Map<string, ModelPrice>();
    for (const row of this.db.prepare("SELECT provider,model,input,output,cache_read AS cacheRead,cache_write AS cacheWrite FROM model_prices").all() as unknown as ModelPrice[])
      prices.set(row.provider + "\u0000" + row.model, row);
    const limit = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 0) || 50));
    const conditions: string[] = [];
    const args: Array<string | number> = [owner];
    if (query.provider) { conditions.push("u.provider=?"); args.push(query.provider); }
    if (query.model) { conditions.push("u.model=?"); args.push(query.model); }
    const filterWhere = conditions.length ? " AND " + conditions.join(" AND ") : "";
    const filterArgs = [...args];
    const hasBefore = typeof query.before === "number" && Number.isFinite(query.before);
    if (hasBefore) { conditions.push("u.event_seq<?"); args.push(query.before as number); }
    const where = conditions.length ? " AND " + conditions.join(" AND ") : "";
    const scope = this.usageScope(owner);
    // total 表示筛选条件下的记录总数，翻页游标 before 不改变总数。
    const count = (this.db.prepare(`SELECT COUNT(*) AS n ${scope}${filterWhere}`).get(...filterArgs) as { n: number }).n;
    const rows = this.db.prepare(`SELECT u.event_seq,u.run,u.session,u.at,u.provider,u.model,
      u.input_tokens,u.output_tokens,u.cache_read,u.cache_write,u.total_tokens ${scope}${where}
      ORDER BY u.event_seq DESC LIMIT ?`).all(...args, limit + 1) as {
      event_seq: number; run: string; session: string; at: number; provider: string; model: string;
      input_tokens: number; output_tokens: number; cache_read: number; cache_write: number; total_tokens: number;
    }[];
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const items: UsageEntry[] = page.map(row => ({
      seq: row.event_seq, run: row.run, session: row.session, at: row.at,
      provider: row.provider, model: row.model,
      inputTokens: row.input_tokens, outputTokens: row.output_tokens,
      cacheRead: row.cache_read, cacheWrite: row.cache_write, totalTokens: row.total_tokens,
      cost: this.costOf(row, prices),
    }));
    return { items, next: hasMore ? page[page.length - 1]!.event_seq : null, total: count };
  }
  /** 设置/删除模型单价。单价非负、每百万 token。 */
  setModelPrice(value: ModelPrice): void {
    if (!value || typeof value.provider !== "string" || typeof value.model !== "string" ||
      !value.provider && !value.model) throw Error("模型信息无效");
    const price = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0;
    this.db.prepare(`INSERT INTO model_prices(provider,model,input,output,cache_read,cache_write) VALUES (?,?,?,?,?,?)
      ON CONFLICT(provider,model) DO UPDATE SET input=excluded.input,output=excluded.output,
      cache_read=excluded.cache_read,cache_write=excluded.cache_write`)
      .run(value.provider, value.model, price(value.input), price(value.output), price(value.cacheRead), price(value.cacheWrite));
  }
  removeModelPrice(provider: string, model: string): void {
    this.db.prepare("DELETE FROM model_prices WHERE provider=? AND model=?").run(provider, model);
  }
  /** 清空用量记录；owner 为空表示全部（仅本地维护用）。 */
  clearUsage(owner?: string): number {
    if (owner === undefined) return Number(this.db.prepare("DELETE FROM token_usage").run().changes);
    return Number(this.db.prepare(`DELETE FROM token_usage WHERE session IN (
      SELECT s.id FROM sessions s LEFT JOIN connector_session_owners o ON o.session=s.id
      WHERE s.teamThread IS NULL AND (o.owner IS NULL OR o.owner=?))`).run(owner).changes);
  }
}
