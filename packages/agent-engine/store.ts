import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type {
  Snapshot,
  Start,
  Run,
  Session,
  Workspace,
  Entry,
  ConnectorSource,
} from "../contracts";
function fingerprint(input: Start, selectionKey?: string) {
  return JSON.stringify(selectionKey ? { ...input, connectorSelectionKey: selectionKey } : input);
}

import type { PlazaSource } from "../contracts/plaza";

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
   CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,run TEXT REFERENCES runs(id),type TEXT NOT NULL,text TEXT NOT NULL,ref TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS connector_session_owners(session TEXT PRIMARY KEY REFERENCES sessions(id), owner TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS calls(run TEXT REFERENCES runs(id),id TEXT,signature TEXT NOT NULL,result TEXT,PRIMARY KEY(run,id));
   CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY,run TEXT REFERENCES runs(id),content TEXT NOT NULL);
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
      add("sessions", "agentId", "agentId TEXT NOT NULL DEFAULT 'general'");
      add("sessions", "expertVersion", "expertVersion TEXT NOT NULL DEFAULT ''");
      add("sessions", "previousExpertId", "previousExpertId TEXT NOT NULL DEFAULT ''");
      add("sessions", "previousExpertVersion", "previousExpertVersion TEXT NOT NULL DEFAULT ''");
      add("sessions", "projectId", "projectId TEXT");
      add("sessions", "taskBase", "taskBase TEXT");
      add("sessions", "taskDate", "taskDate TEXT NOT NULL DEFAULT ''");
      add("sessions", "trial", "trial INTEGER NOT NULL DEFAULT 0");
      add("artifacts", "format", "format TEXT NOT NULL DEFAULT 'md'");
      add("workspaces", "kind", "kind TEXT NOT NULL DEFAULT 'files'");
      add("runs", "mode", "mode TEXT NOT NULL DEFAULT 'do'");
      add("runs", "abilities", "abilities TEXT");
      add("runs", "expertVersion", "expertVersion TEXT NOT NULL DEFAULT ''");
      add("runs", "expertKind", "expertKind TEXT NOT NULL DEFAULT 'builtin'");
      add("runs", "skillVersions", "skillVersions TEXT");
      add("runs", "draftId", "draftId TEXT");
      add("runs", "draftRevision", "draftRevision INTEGER");
      add("runs", "trial", "trial INTEGER NOT NULL DEFAULT 0");
      add("events", "at", "at INTEGER");
      add("events", "callId", "callId TEXT");
      add("events", "detail", "detail TEXT");
      this.db.exec("CREATE INDEX IF NOT EXISTS events_run_seq ON events(run,seq)");
      this.db.exec("PRAGMA user_version=4");
    });
    for (const row of this.db
      .prepare(
        "SELECT id FROM runs WHERE status IN ('running','waiting','cancelling')",
      )
      .all())
      this.finish(String(row.id), "interrupted", "上次退出时任务尚未结束");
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
  existing(input: Start, selectionKey?: string) {
    const row = this.db
      .prepare("SELECT id,fingerprint FROM runs WHERE requestId=?")
      .get(input.requestId);
    if (row && row.fingerprint !== fingerprint(input, selectionKey))
      throw Error("请求编号冲突");
    return row ? String(row.id) : undefined;
  }
  projectFor(input: Start) {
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
  sessionAgent(input: Start) {
    if (!input.session) return input.agentId ?? "general";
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

  begin(input: Start, owner?: string, selectionKey?: string, documents?: ConnectorSource[], plazaDocuments?: PlazaSource[], prepareSession?: (id: string) => void) {
    const session = input.session ?? randomUUID(),
      id = randomUUID(),
      workspace = this.workspaceOf(input);
    this.tx(() => {
      this.root(workspace);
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
            "INSERT INTO sessions(id,workspace,title,agentId,expertVersion,trial) VALUES (?,?,?,?,?,?)",
          )
          .run(
            session,
            workspace,
            input.prompt.slice(0, 56),
            input.agentId ?? "general",
            input.expertVersion ?? "",
            input.trial ? 1 : 0,
          );
      if (!input.session) {
        if (input.projectId) this.db.prepare("UPDATE sessions SET projectId=? WHERE id=?").run(input.projectId,session);
      }
      prepareSession?.(session);
      if (owner)
        this.db.prepare("INSERT OR IGNORE INTO connector_session_owners(session,owner) VALUES (?,?)")
          .run(session, owner);
      const abilities =
        input.skills === undefined && input.connectors === undefined && !plazaDocuments?.length && !input.skillNames
          ? null
          : JSON.stringify({
              skills: input.skills ?? [],
              connectors: input.connectors ?? [],
              connectorDocuments: documents?.length ? documents : undefined,
              plazaDocuments: plazaDocuments?.length ? plazaDocuments : undefined,
              skillNames: input.skillNames,
            });
      this.db
        .prepare(
          "INSERT INTO runs(id,session,requestId,fingerprint,prompt,status,mode,abilities,expertVersion,expertKind,skillVersions,draftId,draftRevision,trial) VALUES (?,?,?,?,?,'running',?,?,?,?,?,?,?,?)",
        )
        .run(
          id,
          session,
          input.requestId,
          fingerprint(input, selectionKey),
          input.prompt,
          input.mode ?? "do",
          abilities,
          input.expertVersion ?? "",
          input.expertKind ?? "builtin",
          input.skillVersions ? JSON.stringify(input.skillVersions) : null,
          input.builderDraftId ?? input.trialDraftId ?? input.trialSkillDraftId ?? null,
          input.draftRevision ?? null,
          input.trial ? 1 : 0,
        );
      this.log(id, "run.started", "开始任务");
    });
    this.changed();
    return { id, session };
  }
  log(run: string, type: string, text: string, ref = "", callId = "", detail = "") {
    this.db
      .prepare("INSERT INTO events(run,type,text,ref,at,callId,detail) VALUES (?,?,?,?,?,?,?)")
      .run(run, type, text, ref, Date.now(), callId, detail);
  }
  emit(run: string, type: string, text: string, ref = "", callId = "", detail = "") {
    this.log(run, type, text, ref, callId, detail);
    this.changed();
  }
  status(id: string, value: string) {
    this.db.prepare("UPDATE runs SET status=? WHERE id=?").run(value, id);
    this.changed();
  }
  finish(id: string, status: string, result: string) {
    this.tx(() => {
      const update = this.db
        .prepare(
          "UPDATE runs SET status=?,result=? WHERE id=? AND status IN ('running','waiting','cancelling')",
        )
        .run(status, result, id);
      if (update.changes) this.log(id, "run." + status, result);
    });
    this.changed();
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
    return this.db.prepare("SELECT * FROM events WHERE run IN (SELECT value FROM json_each(?)) AND seq>? ORDER BY seq")
      .all(JSON.stringify(runIds), after) as unknown as Entry[];
  }
  snapshot(includeEvents = true): Snapshot {
    const runs = this.db
      .prepare(
        "SELECT id,session,prompt,status,result,mode,abilities,expertVersion,expertKind,skillVersions,draftId,draftRevision,trial FROM runs ORDER BY rowid",
      )
      .all() as {
      id: string;
      session: string;
      prompt: string;
      status: string;
      result: string;
      mode: string;
      abilities: string | null;
      expertVersion: string | null;
      expertKind: string | null;
      skillVersions: string | null;
      draftId: string | null;
      draftRevision: number | null;
      trial: number;
    }[];
    return {
      workspaces: this.db
        .prepare("SELECT id,root,kind FROM workspaces ORDER BY rowid DESC")
        .all() as unknown as Workspace[],
      sessions: this.db
        .prepare(
          "SELECT id,workspace,title,agentId,expertVersion,trial,projectId FROM sessions ORDER BY rowid DESC",
        )
        .all()
        .map((row) => ({
          ...(row as Record<string, unknown>),
          trial: Boolean((row as { trial?: number }).trial),
        })) as unknown as Session[],
      runs: runs.map((row) => {
        let abilities: { skills?: string[]; connectors?: string[]; connectorDocuments?: ConnectorSource[]; plazaDocuments?: PlazaSource[]; skillNames?: Record<string, string> } = {};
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
          skills: Array.isArray(abilities.skills) ? abilities.skills : undefined,
          connectors: Array.isArray(abilities.connectors)
            ? abilities.connectors
            : undefined,
          plazaDocuments: Array.isArray(abilities.plazaDocuments) ? abilities.plazaDocuments : undefined,
          connectorDocuments: Array.isArray(abilities.connectorDocuments) ? abilities.connectorDocuments : undefined,
          expertVersion: row.expertVersion || undefined,
          expertKind:
            row.expertKind === "custom" ? ("custom" as const) : ("builtin" as const),
          skillVersions,
          skillNames: abilities.skillNames,
          draftId: row.draftId ?? undefined,
          draftRevision: row.draftRevision ?? undefined,
          trial: Boolean(row.trial),
        } as Run;
      }),
      events: includeEvents ? this.db
        .prepare("SELECT * FROM events ORDER BY seq")
        .all() as unknown as Entry[] : [],
    };
  }
}
