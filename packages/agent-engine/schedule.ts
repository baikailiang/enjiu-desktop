import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  ScheduleDraft, ScheduleOptions, SchedulePlan, ScheduleRun, ScheduleRunQuery, ScheduleRunState, ScheduleRunStats,
  ScheduleSnapshot, ScheduleTemplate, ScheduleTrigger, ScheduleView,
} from "../contracts/schedule";
import type { Start } from "../contracts";
import { beijingDate, nextScheduleAt, validScheduleDates } from "./schedule-time";

const defaults: ScheduleOptions = { notify: true, confirm: false, retries: 1, failurePause: false, retention: 12, intensity: "deep" };
const terminal = new Set(["failed", "cancelled", "interrupted", "completed"]);
const interruptedMessage = "工作台已退出，请核对输入与授权后重试";
const exhaustedInterrupted = "执行次数已用完，最后一次执行中断，可在执行记录中重试";
const exhaustedCancelled = "执行次数已用完，最后一次执行已停止";
const minute = 60_000;
const txt = (value: unknown, limit: number) => typeof value === "string" ? value.trim().slice(0, limit) : "";

type PlanRow = { id: string; owner: string; revision: number; body: string; state: SchedulePlan["state"] | "deleted"; next_at: number | null; count: number; failures: number; reason: string | null; expiry_notified: number };
type RunRow = { id: string; plan_id: string; revision: number; body: string; trigger: ScheduleTrigger; status: ScheduleRunState | "starting"; planned_at: number; ready_at: number; started_at: number | null; finished_at: number | null; run_id: string | null; session: string | null; result: string | null; retry_of: string | null; attempt: number; unread: number; deleted?: number };
type EngineRun = { id: string; session: string; status: string; result: string };

export interface ScheduleArtifactRun {
  id: string;
  planId: string;
  planName: string;
  startedAt: number;
  trigger: ScheduleTrigger;
}

export class ScheduleAuthorizationError extends Error {}

function validateOptions(value: ScheduleOptions) {
  if (!value || typeof value.notify !== "boolean" || typeof value.confirm !== "boolean" ||
      typeof value.failurePause !== "boolean" || !Number.isInteger(value.retries) ||
      value.retries < 0 || value.retries > 3 || ![0, 6, 12, 24, 30, 50].includes(value.retention) ||
      !["standard", "deep"].includes(value.intensity))
    throw Error("运行设置格式无效");
}

function validateDraft(input: ScheduleDraft) {
  if (!input || !Array.isArray(input.skills) || input.skills.length > 24 ||
      input.skills.some((item) => typeof item !== "string" || !item || item.length > 240) ||
      !Array.isArray(input.weekdays) || !Array.isArray(input.semesterStarts) || input.semesterStarts.length > 16)
    throw Error("定时工作配置无效");
  if (!txt(input.name, 60) || !txt(input.prompt, 8000))
    throw Error("请填写名称和指令");
  if (input.name.trim().length > 60 || input.prompt.trim().length > 8000)
    throw Error("名称最多 60 字，指令最多 8000 字");
  if (input.workspace !== undefined && (typeof input.workspace !== "string" || input.workspace.length > 128))
    throw Error("本地资料文件夹无效");
  if (input.files !== undefined &&
      (!Array.isArray(input.files) || input.files.length > 20 ||
       input.files.some((file) => !file || typeof file.name !== "string" || typeof file.path !== "string" ||
         !file.name || !file.path || file.name.length > 255 || file.path.length > 1024)))
    throw Error("定时工作资料文件无效");
  if (input.connectorSelections !== undefined &&
      (!Array.isArray(input.connectorSelections) || input.connectorSelections.length > 8 ||
       input.connectorSelections.some(item => !item || typeof item.slug !== "string" || !/^[a-z][a-z0-9-]{2,48}$/.test(item.slug) ||
          typeof item.version !== "string" || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(item.version) ||
          !Array.isArray(item.tools) || item.tools.length > 50 ||
          item.tools.some((tool: unknown) => typeof tool !== "string" || !/^[\w.-]{1,100}$/.test(tool))) ||
       new Set(input.connectorSelections.map(item => item.slug)).size !== input.connectorSelections.length))
    throw Error("请明确选择连接器版本和所需工具");
  if (input.options) validateOptions(input.options);
  if (typeof input.remind !== "boolean") throw Error("计划选项无效");
  const draft = { ...input, expertId: txt(input.expertId, 128), name: txt(input.name, 60), prompt: txt(input.prompt, 8000),
    skills: [...new Set(input.skills)], weekdays: [...new Set(input.weekdays)].sort((a, b) => a - b) };
  validScheduleDates(draft);
  return draft;
}

function parseDraft(row: Pick<RunRow, "body">): ScheduleDraft { return JSON.parse(row.body); }
const activeRun = (row: RunRow) => ["queued", "starting", "running"].includes(row.status);

export function createScheduleService(options: {
  db: DatabaseSync;
  owner: () => string | undefined;
  busy: () => boolean;
  validate: (draft: ScheduleDraft) => void;
  start: (
    input: Start,
    intensity: ScheduleOptions["intensity"],
    context?: { plannedAt?: number; trigger?: string },
  ) => Promise<string>;
  cancel: (id: string) => Promise<void>;
  changed?: () => void;
  publishArtifacts?: (engineId: string) => void;
  notify?: (notice: { title: string; text: string; session?: string }) => void;
  now?: () => number;
}) {
  const { db } = options, now = options.now ?? Date.now;
  let ticking = false, disposed = false;
  const owner = () => options.owner() ?? "";
  const changed = () => options.changed?.();

  db.exec(`
    CREATE TABLE IF NOT EXISTS schedule_plans(
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL,
      state TEXT NOT NULL, next_at INTEGER, count INTEGER NOT NULL DEFAULT 0,
      failures INTEGER NOT NULL DEFAULT 0, reason TEXT, created_at INTEGER NOT NULL, expiry_notified INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS schedule_due ON schedule_plans(state,next_at);
    CREATE TABLE IF NOT EXISTS schedule_runs(
      id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES schedule_plans(id),
      revision INTEGER NOT NULL, body TEXT NOT NULL, trigger TEXT NOT NULL, status TEXT NOT NULL,
      planned_at INTEGER NOT NULL, ready_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
      run_id TEXT UNIQUE, session TEXT, result TEXT, retry_of TEXT, attempt INTEGER NOT NULL DEFAULT 0,
      unread INTEGER NOT NULL DEFAULT 0, occurrence TEXT UNIQUE
    );
    CREATE INDEX IF NOT EXISTS schedule_run_status ON schedule_runs(status,ready_at);
    CREATE INDEX IF NOT EXISTS schedule_run_plan ON schedule_runs(plan_id,planned_at);
    CREATE INDEX IF NOT EXISTS schedule_run_time ON schedule_runs(planned_at,id);
    CREATE TABLE IF NOT EXISTS schedule_defaults(owner TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS schedule_templates(id TEXT PRIMARY KEY, owner TEXT NOT NULL, body TEXT NOT NULL);
  `);

  if (!db.prepare("PRAGMA table_info(schedule_plans)").all().some((column) => column.name === "expiry_notified"))
    db.exec("ALTER TABLE schedule_plans ADD COLUMN expiry_notified INTEGER NOT NULL DEFAULT 0");
  db.prepare("UPDATE schedule_runs SET status='interrupted',result=?,finished_at=? WHERE status='queued'")
    .run(interruptedMessage, now());

  function tx<T>(callback: () => T) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = callback();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function allPlans(current = owner()) {
    return db.prepare("SELECT * FROM schedule_plans WHERE (owner='' OR owner=?) AND state<>'deleted' ORDER BY created_at DESC")
      .all(current) as unknown as PlanRow[];
  }
  function plan(id: string, current = owner()) {
    const row = db.prepare("SELECT * FROM schedule_plans WHERE id=? AND (owner='' OR owner=?) AND state<>'deleted'")
      .get(id, current) as unknown as PlanRow | undefined;
    if (!row) throw Error("定时计划不存在");
    return row;
  }
  function run(id: string) {
    const row = db.prepare(`SELECT r.*,p.state='deleted' AS deleted FROM schedule_runs r JOIN schedule_plans p ON p.id=r.plan_id
      WHERE r.id=? AND (p.owner='' OR p.owner=?)`).get(id, owner()) as unknown as RunRow | undefined;
    if (!row) throw Error("执行记录不存在");
    return row;
  }
  function prefs(current = owner()): ScheduleOptions {
    const row = db.prepare("SELECT body FROM schedule_defaults WHERE owner=?").get(current);
    return row ? JSON.parse(String(row.body)) : defaults;
  }
  function saveDefaults(value: ScheduleOptions) {
    validateOptions(value);
    db.prepare("INSERT INTO schedule_defaults VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET body=excluded.body").run(owner(), JSON.stringify(value));
    changed();
  }
  function snapshot(): ScheduleSnapshot {
    return {
      plans: allPlans().map((row) => ({
        id: row.id, revision: row.revision, draft: parseDraft(row),
        state: row.state as SchedulePlan["state"], nextAt: row.next_at ?? undefined,
        count: row.count, reason: row.reason ?? undefined,
      })),
      runs: (db.prepare(`SELECT r.*,p.state='deleted' AS deleted FROM schedule_runs r JOIN schedule_plans p ON p.id=r.plan_id
        WHERE p.owner='' OR p.owner=? ORDER BY r.planned_at DESC,r.rowid DESC`).all(owner()) as unknown as RunRow[]).map(toRun),
      templates: db.prepare("SELECT body FROM schedule_templates WHERE owner=? ORDER BY rowid DESC")
        .all(owner()).map((row) => JSON.parse(String(row.body))),
      defaults: prefs(),
    };
  }
  function toRun(row: RunRow): ScheduleRun {
    const draft = parseDraft(row);
    return { id: row.id, planId: row.plan_id, revision: row.revision, name: draft.name, prompt: draft.prompt,
      expertId: draft.expertId, trigger: row.trigger, status: row.status === "starting" ? "running" : row.status,
      plannedAt: row.planned_at, startedAt: row.started_at ?? undefined, finishedAt: row.finished_at ?? undefined,
      runId: row.run_id ?? undefined, session: row.session ?? undefined, result: row.result ?? undefined,
      retryOf: row.retry_of ?? undefined, attempt: row.attempt, unread: Boolean(row.unread), deletedPlan: Boolean(row.deleted) };
  }
  const pageLimit = 100, pageDefault = 50;
  function weekStart(stamp: number) {
    const [year, month, date] = beijingDate(stamp).split("-").map(Number);
    const midnight = Date.UTC(year, month - 1, date);
    return midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * 86_400_000 - 8 * 3_600_000;
  }
  function scopedPlanIds(projectId?: string) {
    if (!projectId) return undefined;
    return allPlans().filter((row) => parseDraft(row).projectId === projectId).map((row) => row.id);
  }
  function runScope(query: ScheduleRunQuery, ids: string[] | undefined) {
    if (ids && !ids.length) return undefined;
    const clauses = ["(p.owner='' OR p.owner=?)"];
    const params: (string | number)[] = [owner()];
    if (ids) {
      clauses.push("r.plan_id IN (" + ids.map(() => "?").join(",") + ")");
      params.push(...ids);
    }
    if (query.filter === "completed") clauses.push("r.status='completed'");
    else if (query.filter === "review") clauses.push("r.status='review'");
    else if (query.filter === "failed") clauses.push("r.status IN ('failed','authorization','interrupted')");
    else if (query.filter === "unread") clauses.push("r.unread=1");
    if (Number.isFinite(query.rangeDays) && Number(query.rangeDays) > 0) {
      clauses.push("r.planned_at >= ?");
      params.push(now() - Number(query.rangeDays) * 86_400_000);
    }
    return { where: clauses.join(" AND "), params };
  }
  function runStats(ids: string[] | undefined): ScheduleRunStats {
    if (ids && !ids.length)
      return { weekTotal: 0, weekCompleted: 0, weekFinished: 0, pending: 0, unread: 0, reviewByPlan: {} };
    const start = weekStart(now());
    const base = "FROM schedule_runs r JOIN schedule_plans p ON p.id=r.plan_id WHERE (p.owner='' OR p.owner=?)";
    const scope = ids ? " AND r.plan_id IN (" + ids.map(() => "?").join(",") + ")" : "";
    const params = ids ? [owner(), ...ids] : [owner()];
    const row = db.prepare(`SELECT
      SUM(CASE WHEN r.planned_at >= ? THEN 1 ELSE 0 END) AS week_total,
      SUM(CASE WHEN r.planned_at >= ? AND r.status='completed' THEN 1 ELSE 0 END) AS week_completed,
      SUM(CASE WHEN r.planned_at >= ? AND r.status NOT IN ('queued','starting','running') THEN 1 ELSE 0 END) AS week_finished,
      SUM(CASE WHEN r.status='review' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN r.unread=1 THEN 1 ELSE 0 END) AS unread
      ${base}${scope}`).get(start, start, start, ...params) as Record<string, number | null> | undefined;
    const reviewByPlan: Record<string, number> = {};
    for (const entry of db.prepare(`SELECT r.plan_id AS id, COUNT(*) AS count ${base}${scope} AND r.status='review'
      GROUP BY r.plan_id`).all(...params) as unknown as { id: string; count: number }[]) reviewByPlan[entry.id] = entry.count;
    return {
      weekTotal: Number(row?.week_total ?? 0), weekCompleted: Number(row?.week_completed ?? 0),
      weekFinished: Number(row?.week_finished ?? 0), pending: Number(row?.pending ?? 0),
      unread: Number(row?.unread ?? 0), reviewByPlan,
    };
  }
  function latestRuns(ids: string[] | undefined) {
    if (ids && !ids.length) return [];
    const scope = ids ? " AND r.plan_id IN (" + ids.map(() => "?").join(",") + ")" : "";
    const params = ids ? [owner(), ...ids] : [owner()];
    return (db.prepare(`SELECT * FROM (
      SELECT r.*, p.state='deleted' AS deleted,
        ROW_NUMBER() OVER (PARTITION BY r.plan_id ORDER BY r.planned_at DESC, r.id DESC) AS rn
      FROM schedule_runs r JOIN schedule_plans p ON p.id=r.plan_id
      WHERE (p.owner='' OR p.owner=?)${scope}
    ) WHERE rn=1`).all(...params) as unknown as RunRow[]).map(toRun);
  }
  function pageRuns(query: ScheduleRunQuery, ids: string[] | undefined) {
    const limit = Math.min(Math.max(Math.trunc(Number(query.limit) || pageDefault), 1), pageLimit);
    const base = runScope(query, ids);
    if (!base) return { runs: [] as ScheduleRun[], nextCursor: undefined, total: 0 };
    const total = Number((db.prepare(`SELECT COUNT(*) AS count FROM schedule_runs r JOIN schedule_plans p ON p.id=r.plan_id
      WHERE ${base.where}`).get(...base.params) as { count?: number } | undefined)?.count ?? 0);
    const clauses = [base.where];
    const params = [...base.params];
    const cursor = query.cursor;
    if (cursor && Number.isFinite(cursor.plannedAt) && typeof cursor.id === "string" && cursor.id) {
      clauses.push("(r.planned_at < ? OR (r.planned_at = ? AND r.id < ?))");
      params.push(cursor.plannedAt, cursor.plannedAt, cursor.id);
    }
    const rows = db.prepare(`SELECT r.*, p.state='deleted' AS deleted FROM schedule_runs r JOIN schedule_plans p ON p.id=r.plan_id
      WHERE ${clauses.join(" AND ")} ORDER BY r.planned_at DESC, r.id DESC LIMIT ?`)
      .all(...params, limit + 1) as unknown as RunRow[];
    const page = rows.slice(0, limit), last = page.at(-1);
    return {
      runs: page.map(toRun),
      nextCursor: rows.length > limit && last ? { plannedAt: last.planned_at, id: last.id } : undefined,
      total,
    };
  }
  function view(query: ScheduleRunQuery = {}): ScheduleView {
    const rows = allPlans();
    const scoped = query.projectId ? rows.filter((row) => parseDraft(row).projectId === query.projectId) : rows;
    const ids = query.projectId ? scoped.map((row) => row.id) : undefined;
    const page = pageRuns(query, ids);
    return {
      plans: scoped.map((row) => ({
        id: row.id, revision: row.revision, draft: parseDraft(row),
        state: row.state as SchedulePlan["state"], nextAt: row.next_at ?? undefined,
        count: row.count, reason: row.reason ?? undefined,
      })),
      latest: latestRuns(ids), runs: page.runs, stats: runStats(ids),
      nextCursor: page.nextCursor, total: page.total, defaults: prefs(),
    };
  }
  function runsForPlan(id: string, limit = 6) {
    plan(id);
    const runs = (db.prepare(`SELECT r.*, p.state='deleted' AS deleted FROM schedule_runs r JOIN schedule_plans p ON p.id=r.plan_id
      WHERE r.plan_id=? ORDER BY r.planned_at DESC, r.id DESC LIMIT ?`)
      .all(id, Math.min(Math.max(Math.trunc(limit) || 6, 1), 50)) as unknown as RunRow[]).map(toRun);
    const total = Number((db.prepare("SELECT COUNT(*) AS count FROM schedule_runs WHERE plan_id=?").get(id) as { count?: number } | undefined)?.count ?? 0);
    return { runs, total };
  }
  function runById(id: string) {
    return toRun(run(id));
  }
  function exportRuns(query: ScheduleRunQuery) {
    const scope = runScope(query, scopedPlanIds(query.projectId));
    if (!scope) return [];
    return (db.prepare(`SELECT r.*, p.state='deleted' AS deleted FROM schedule_runs r JOIN schedule_plans p ON p.id=r.plan_id
      WHERE ${scope.where} ORDER BY r.planned_at DESC, r.id DESC`).all(...scope.params) as unknown as RunRow[]).map(toRun);
  }
  function save(input: ScheduleDraft, id?: string, revision?: number, paused = false, fromConversation?: string) {
    if (fromConversation) {
      const previous = conversationDraft(fromConversation);
      if (previous.plan_id) return String(previous.plan_id);
    }
    const draft = validateDraft(input);
    options.validate(draft);
    const stamp = now(), current = owner();
    if (draft.connectorSelections?.length && !current) throw Error("请登录 Steplume 账号后保存连接器计划");
    const saved = tx(() => {
      const prior = id ? plan(id) : undefined;
      if (prior && prior.revision !== revision) throw Error("计划已更新，请重新打开后修改");
      if (prior?.state === "ended") throw Error("已结束的计划可以另存为新计划");
      if (prior && !prior.owner && current && draft.connectorSelections?.length)
        db.prepare("UPDATE schedule_plans SET owner=? WHERE id=?").run(current, prior.id);
      const state = prior?.state === "paused" || paused ? "paused" : "active";
      const at = nextScheduleAt(draft, stamp, prior?.count ?? 0);
      if (at === undefined) throw Error("当前重复规则和有效期内没有下一次执行时间");
      if (prior) {
        stopQueued(prior.id, "计划已修改");
        db.prepare("UPDATE schedule_plans SET revision=revision+1,body=?,state=?,next_at=?,reason=NULL,expiry_notified=0 WHERE id=?")
          .run(JSON.stringify(draft), state, state === "active" ? at : null, prior.id);
        return prior.id;
      }
      const planId = randomUUID();
      db.prepare("INSERT INTO schedule_plans(id,owner,revision,body,state,next_at,created_at) VALUES (?,?,1,?,?,?,?)")
        .run(planId, current, JSON.stringify(draft), state, state === "active" ? at : null, stamp);
      if (fromConversation) db.prepare("UPDATE schedule_conversation_drafts SET plan_id=?,body=? WHERE id=? AND owner=?")
        .run(planId, JSON.stringify({ draft, notes: [] }), fromConversation, current);
      return planId;
    });
    changed();
    return saved;
  }
  function conversationDraft(id: string) {
    const row = db.prepare("SELECT d.*,r.session FROM schedule_conversation_drafts d JOIN runs r ON r.id=d.run WHERE d.id=? AND d.owner=?")
      .get(id, owner());
    if (!row) throw Error("计划草稿已移除或当前账号无权访问");
    return row;
  }
  function saveConversation(input: ScheduleDraft, draftId: string) {
    return save(input, undefined, undefined, false, draftId);
  }
  function stopQueued(id: string, reason: string) {
    db.prepare("UPDATE schedule_runs SET status='cancelled',result=?,finished_at=? WHERE plan_id=? AND status='queued'")
      .run(reason, now(), id);
  }
  function pause(id: string, paused: boolean) {
    tx(() => {
      const row = plan(id);
      if (row.state === "ended") throw Error("已结束的计划可以另存为新计划");
      if (paused) {
        db.prepare("UPDATE schedule_plans SET state='paused',next_at=NULL,reason=? WHERE id=?").run("已暂停", id);
        stopQueued(id, "计划已暂停");
        return;
      }
      const pending = pendingCount(id);
      if (pending >= 3) {
        const reason = row.reason?.trim();
        throw Error(reason && reason !== "已暂停" && reason !== "有 3 份产出待确认"
          ? `${reason}。另有 ${pending} 份产出待确认，请先处理后启用`
          : "请先处理至少一份待确认产出");
      }
      const draft = parseDraft(row);
      options.validate(draft);
      const next = nextScheduleAt(draft, now(), row.count);
      if (next === undefined)
        throw Error(draft.validity === "count" && row.count >= draft.limit!
          ? `该计划的 ${draft.limit} 次执行已用完，请提高执行次数后再启用`
          : "该计划已没有下一次执行时间，请修改有效期或执行时间后再启用");
      db.prepare("UPDATE schedule_plans SET state='active',next_at=?,failures=0,reason=NULL WHERE id=?")
        .run(next, id);
    });
    changed();
  }
  async function end(id: string) {
    const active = tx(() => {
      const row = plan(id);
      if (row.state === "ended") throw Error("该计划已结束");
      stopQueued(id, "计划已结束");
      db.prepare("UPDATE schedule_plans SET state='ended',next_at=NULL,reason=? WHERE id=?").run("已手动结束", id);
      return db.prepare("SELECT run_id FROM schedule_runs WHERE plan_id=? AND status='running'").get(id)?.run_id;
    });
    if (typeof active === "string") await options.cancel(active);
    changed();
  }
  async function remove(id: string, discard: boolean) {
    const active = tx(() => {
      plan(id);
      stopQueued(id, "计划已删除");
      if (discard) db.prepare("UPDATE schedule_runs SET status='discarded',unread=0,result=NULL WHERE plan_id=? AND status='review'").run(id);
      db.prepare("UPDATE schedule_plans SET state='deleted',next_at=NULL WHERE id=?").run(id);
      return db.prepare("SELECT run_id FROM schedule_runs WHERE plan_id=? AND status='running'").get(id)?.run_id;
    });
    if (typeof active === "string") await options.cancel(active);
    changed();
  }
  function saveTemplate(id: string) {
    const draft = parseDraft(plan(id));
    const template: ScheduleTemplate = { id: randomUUID(), name: draft.name, description: draft.prompt, category: "我的", personal: true,
      draft: { ...draft, connectorSelections: undefined } };
    db.prepare("INSERT INTO schedule_templates VALUES (?,?,?)").run(template.id, owner(), JSON.stringify(template));
    changed();
  }
  function enqueue(row: PlanRow, trigger: ScheduleTrigger, planned: number, retry?: RunRow, ready = now()) {
    const id = randomUUID();
    const draft = parseDraft(row);
    draft.options ??= prefs(row.owner);
    db.prepare(`INSERT INTO schedule_runs(id,plan_id,revision,body,trigger,status,planned_at,ready_at,retry_of,attempt,occurrence)
      VALUES (?,?,?,?,?,'queued',?,?,?,?,?)`).run(id, row.id, row.revision, JSON.stringify(draft), trigger, planned, ready,
      retry ? retry.id : null, retry ? retry.attempt + 1 : 0,
      trigger === "scheduled" || trigger === "catchup" ? row.id + ":" + row.revision + ":" + planned : null);
    return id;
  }
  function takeOccurrence(row: PlanRow, trigger: ScheduleTrigger, stamp: number, at: number) {
    const count = row.count + 1;
    const next = nextScheduleAt(parseDraft(row), stamp, count);
    db.prepare("UPDATE schedule_plans SET next_at=?,state='active',count=? WHERE id=?")
      .run(next ?? null, count, row.id);
    return enqueue(row, trigger, at);
  }
  function pendingCount(id: string) {
    return Number(db.prepare("SELECT count(*) AS count FROM schedule_runs WHERE plan_id=? AND status='review'").get(id)?.count);
  }
  function busyPlan(id: string) {
    return Boolean(db.prepare("SELECT 1 FROM schedule_runs WHERE plan_id=? AND status IN ('queued','running','starting')").get(id));
  }
  function runNow(id: string) {
    const result = tx(() => {
      const row = plan(id);
      if (row.state !== "active") throw Error("请先启用计划");
      if (busyPlan(id) || pendingCount(id) >= 3) throw Error("计划已有执行或有三份产出待确认");
      const at = now();
      // A manual run leaves the next regular time in place unless it exhausts the plan.
      const count = row.count + 1;
      const d = parseDraft(row);
      const ended = d.frequency === "once" || (d.validity === "count" && count >= d.limit!);
      if (ended)
        db.prepare("UPDATE schedule_plans SET count=?,state='ended',next_at=NULL,reason=? WHERE id=?")
          .run(count, d.frequency === "once" ? "已手动执行，仅执行一次的计划已结束" : "已手动执行，执行次数已用完", row.id);
      else
        db.prepare("UPDATE schedule_plans SET count=?,next_at=? WHERE id=?").run(count, row.next_at, row.id);
      return enqueue(row, "manual", at);
    });
    changed();
    return result;
  }
  function retry(id: string) {
    const result = tx(() => {
      const entry = run(id), row = plan(entry.plan_id);
      if (!["failed", "authorization", "interrupted"].includes(entry.status) || busyPlan(row.id) || pendingCount(row.id) >= 3)
        throw Error("这次执行暂不可重试");
      const source = entry.status === "interrupted" ? { ...row, body: entry.body, revision: entry.revision } : row;
      return enqueue(source, "retry", now(), entry);
    });
    changed();
    return result;
  }
  function review(id: string, approve: boolean) {
    const entry = run(id);
    if (entry.status !== "review") throw Error("这次产出已处理");
    db.prepare("UPDATE schedule_runs SET status=?,unread=0,result=CASE WHEN ? THEN result ELSE NULL END WHERE id=? AND status='review'")
      .run(approve ? "completed" : "discarded", Number(approve), id);
    if (approve && entry.run_id) options.publishArtifacts?.(entry.run_id);
    changed();
  }
  function markRead(id: string) {
    run(id);
    db.prepare("UPDATE schedule_runs SET unread=0 WHERE id=?").run(id);
    changed();
  }
  function isScheduled(id: string) {
    return Boolean(recordForEngine(id));
  }
  function recordForEngine(engineId: string) {
    return db.prepare("SELECT status FROM schedule_runs WHERE run_id=?").get(engineId) ??
      db.prepare("SELECT s.status FROM runs e JOIN schedule_runs s ON s.id=e.requestId WHERE e.id=?").get(engineId);
  }
  function canExport(engineId: string) {
    const entry = recordForEngine(engineId);
    return !entry || entry.status === "completed";
  }
  function artifactRuns(engineIds: string[]) {
    const result = new Map<string, ScheduleArtifactRun | null>();
    if (!engineIds.length) return result;
    const current = owner();
    const rows = db.prepare(`
      SELECT e.id engineId,r.id,r.plan_id,r.status,r.started_at,r.planned_at,r.trigger,p.owner,
        COALESCE(NULLIF(json_extract(p.body,'$.name'),''),json_extract(r.body,'$.name'),'定时计划') planName
      FROM runs e
      LEFT JOIN schedule_runs registered ON registered.run_id=e.id
      JOIN schedule_runs r ON r.id=COALESCE(registered.id,e.requestId)
      JOIN schedule_plans p ON p.id=r.plan_id
      WHERE e.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(engineIds));
    for (const row of rows) {
      result.set(String(row.engineId), row.status === "completed" && (row.owner === "" || row.owner === current)
        ? {
          id: String(row.id), planId: String(row.plan_id), planName: String(row.planName),
          startedAt: Number(row.started_at ?? row.planned_at), trigger: row.trigger as ScheduleTrigger,
        }
        : null);
    }
    return result;
  }
  function settle(row: RunRow, state: ScheduleRunState, result: string, session?: string) {
    const draft = parseDraft(row), settings = draft.options ?? defaults;
    const planRow = db.prepare("SELECT * FROM schedule_plans WHERE id=?").get(row.plan_id) as unknown as PlanRow;
    const updatePlan = planRow.state !== "deleted" && planRow.revision === row.revision;
    let notice: string | undefined;
    tx(() => {
      db.prepare("UPDATE schedule_runs SET status=?,result=?,finished_at=?,unread=? WHERE id=?")
        .run(state, result.slice(0, 18_000), now(), Number(settings.notify), row.id);
      if (updatePlan && (state === "completed" || state === "review")) {
        db.prepare("UPDATE schedule_plans SET failures=0 WHERE id=?").run(row.plan_id);
        if (planRow.state === "active" && planRow.next_at === null)
          db.prepare("UPDATE schedule_plans SET state='ended',reason=? WHERE id=? AND state='active'")
            .run("已完成", row.plan_id);
      }
      if (updatePlan && state === "review" && pendingCount(row.plan_id) >= 3 && planRow.state === "active") {
        db.prepare("UPDATE schedule_plans SET state='paused',next_at=NULL,reason=? WHERE id=?").run("有 3 份产出待确认", row.plan_id);
      }
      if (updatePlan && state === "authorization" && planRow.state === "active") {
        db.prepare("UPDATE schedule_plans SET state='paused',next_at=NULL,reason=? WHERE id=?").run(result || "授权待恢复", row.plan_id);
      }
      if (state === "failed" && updatePlan && (planRow.state === "active" || planRow.state === "ended")) {
        if (row.attempt < settings.retries) {
          enqueue(planRow, "retry", now(), row, now() + minute);
        } else {
          const failures = planRow.failures + 1;
          db.prepare("UPDATE schedule_plans SET failures=? WHERE id=?").run(failures, row.plan_id);
          if ((settings.failurePause || failures >= 3) && planRow.state === "active") {
            notice = "失败后已暂停";
            db.prepare("UPDATE schedule_plans SET state='paused',next_at=NULL,reason=? WHERE id=?").run(notice, row.plan_id);
          } else if (planRow.state === "active" && planRow.next_at === null) {
            db.prepare("UPDATE schedule_plans SET state='ended',reason=? WHERE id=? AND state='active'")
              .run(result || "执行失败", row.plan_id);
          }
        }
      }
      if ((state === "interrupted" || state === "cancelled") && updatePlan &&
          planRow.state === "active" && planRow.next_at === null) {
        db.prepare("UPDATE schedule_plans SET state='ended',reason=? WHERE id=? AND state='active'")
          .run(state === "interrupted" ? exhaustedInterrupted : exhaustedCancelled, row.plan_id);
      }
      if (settings.retention) db.prepare(`UPDATE schedule_runs SET result=NULL WHERE id IN (
        SELECT id FROM schedule_runs WHERE plan_id=? AND status='completed' AND result IS NOT NULL
        ORDER BY finished_at DESC,rowid DESC LIMIT -1 OFFSET ?
      )`).run(row.plan_id, settings.retention);
    });
    if (state === "completed" && row.run_id) options.publishArtifacts?.(row.run_id);
    if (settings.notify && state !== "cancelled") {
      notice ??= state === "review" ? "产出待确认" : state === "completed" ? "执行完成" :
        state === "authorization" ? "授权待恢复" : state === "interrupted" ? "待重试" : "执行失败";
      options.notify?.({ title: notice, text: draft.name, session });
    }
    changed();
  }
  function reconcile() {
    const entries = db.prepare("SELECT * FROM schedule_runs WHERE status IN ('starting','running')").all() as unknown as RunRow[];
    for (const row of entries) {
      const actual = db.prepare("SELECT id,session,status,result FROM runs WHERE requestId=?").get(row.id) as unknown as EngineRun | undefined;
      if (!actual) {
        settle(row, "interrupted", interruptedMessage);
        continue;
      }
      if (row.run_id !== actual.id || row.status !== "running")
        db.prepare("UPDATE schedule_runs SET run_id=?,session=?,status='running' WHERE id=?").run(actual.id, actual.session, row.id);
      if (!terminal.has(actual.status)) continue;
      const authError = db.prepare(`SELECT 1 FROM events WHERE run=? AND type='tool.failed'
        AND (text LIKE 'connector_%授权%' OR text LIKE 'connector_%账号%' OR text LIKE 'connector_% 401%') LIMIT 1`).get(actual.id);
      const prepareAuthError = db.prepare("SELECT 1 FROM events WHERE run=? AND type='run.authorization_failed' LIMIT 1").get(actual.id);
      const state = authError || prepareAuthError ? "authorization" : actual.status === "completed"
        ? parseDraft(row).options?.confirm ? "review" : "completed"
        : actual.status === "cancelled" ? "cancelled" : actual.status === "interrupted" ? "interrupted" : "failed";
      settle({ ...row, run_id: actual.id }, state,
        authError ? "连接器授权已变化，请重新授权并检查计划绑定" : actual.result, actual.session);
    }
    // 重启时排队中的重试会被直接标记为中断，不会经过 settle，这里按同一规则收口已用完次数的计划。
    const orphaned = db.prepare(`SELECT p.id AS id, (
        SELECT r.status FROM schedule_runs r WHERE r.plan_id=p.id
        ORDER BY COALESCE(r.finished_at, r.planned_at) DESC, r.id DESC LIMIT 1
      ) AS latest
      FROM schedule_plans p
      WHERE p.state='active' AND p.next_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM schedule_runs r WHERE r.plan_id=p.id AND r.status IN ('queued','starting','running'))`)
      .all() as unknown as { id: string; latest: string | null }[];
    let ended = false;
    for (const entry of orphaned) {
      if (entry.latest !== "interrupted" && entry.latest !== "cancelled") continue;
      db.prepare("UPDATE schedule_plans SET state='ended',reason=? WHERE id=? AND state='active'")
        .run(entry.latest === "interrupted" ? exhaustedInterrupted : exhaustedCancelled, entry.id);
      ended = true;
    }
    if (ended) changed();
  }
  function checkValidity(stamp: number) {
    for (const row of allPlans()) {
      if (row.state !== "active") continue;
      const draft = parseDraft(row);
      if (draft.validity === "date" && draft.endsOn && draft.endsOn < beijingDate(stamp)) {
        db.prepare("UPDATE schedule_plans SET state='ended',next_at=NULL,reason=? WHERE id=?").run("有效期已结束", row.id);
        stopQueued(row.id, "有效期已结束");
        changed();
        continue;
      }
      if (!draft.remind || row.expiry_notified || draft.validity === "long") continue;
      const imminent = draft.validity === "count" ? row.count === draft.limit! - 1 :
        draft.endsOn && draft.endsOn <= beijingDate(stamp + 86_400_000);
      if (imminent) {
        db.prepare("UPDATE schedule_plans SET expiry_notified=1 WHERE id=?").run(row.id);
        options.notify?.({ title: "定时计划即将到期", text: draft.name });
      }
    }
  }
  async function tick() {
    if (disposed || ticking) return;
    ticking = true;
    try {
      reconcile();
      const stamp = now(), current = owner();
      checkValidity(stamp);
      if (options.busy()) return;
      const due = tx(() => {
        const pending = () => db.prepare(`SELECT r.* FROM schedule_runs r JOIN schedule_plans p ON p.id=r.plan_id
          WHERE r.status='queued' AND r.ready_at<=? AND p.state<>'deleted' AND (p.owner='' OR p.owner=?)
          ORDER BY r.ready_at,r.rowid LIMIT 1`).get(stamp, current) as unknown as RunRow | undefined;
        let row = pending();
        if (!row) {
          const next = db.prepare(`SELECT p.* FROM schedule_plans p WHERE state='active' AND next_at<=? AND (owner='' OR owner=?)
            AND NOT EXISTS (SELECT 1 FROM schedule_runs r WHERE r.plan_id=p.id AND r.status IN ('queued','starting','running'))
            ORDER BY next_at LIMIT 1`).get(stamp, current) as unknown as PlanRow | undefined;
          if (next) {
            if (pendingCount(next.id) >= 3) {
              db.prepare("UPDATE schedule_plans SET state='paused',next_at=NULL,reason=? WHERE id=?").run("有 3 份产出待确认", next.id);
              return;
            }
            takeOccurrence(next, stamp - next.next_at! > minute ? "catchup" : "scheduled", stamp, next.next_at!);
            row = pending();
          }
        }
        if (row) db.prepare("UPDATE schedule_runs SET status='starting',started_at=? WHERE id=?").run(stamp, row.id);
        return row;
      });
      if (!due) return;
      changed();
      const d = parseDraft(due) as ScheduleDraft & { browseConnector?: boolean; documents?: unknown[] };
      try {
        if (d.browseConnector || d.documents?.length)
          throw new ScheduleAuthorizationError("请编辑计划并从连接器市场重新选用连接器");
        options.validate(d);
        const materialFiles = (d.files ?? []).map((file) => ({ id: "schedule-file:" + randomUUID(), name: file.name, path: file.path }));
        const id = await options.start({
          requestId: due.id, expertId: d.expertId, mode: "do", workspace: d.workspace, ...(d.projectId ? {projectId:d.projectId} : {}),
          expertVersion: d.expertVersion,
          prompt: d.prompt, bases: [], skills: d.skills,
          connectorSelections: d.connectorSelections,
          ...(materialFiles.length ? { materialFiles } : {}),
        }, d.options?.intensity ?? "standard", {
          plannedAt: due.planned_at,
          trigger: due.trigger,
        });
        const actual = db.prepare("SELECT session FROM runs WHERE id=?").get(id);
        db.prepare("UPDATE schedule_runs SET status='running',run_id=?,session=? WHERE id=?")
          .run(id, String(actual?.session ?? ""), due.id);
        const state = db.prepare("SELECT state FROM schedule_plans WHERE id=?").get(due.plan_id)?.state;
        if (state === "deleted") await options.cancel(id);
      } catch (error) {
        if (options.busy() && !(error instanceof ScheduleAuthorizationError)) {
          const planState = db.prepare("SELECT state FROM schedule_plans WHERE id=?").get(due.plan_id)?.state;
          if (planState === "deleted") settle(due, "cancelled", "计划已删除");
          else db.prepare("UPDATE schedule_runs SET status='queued',started_at=NULL WHERE id=?").run(due.id);
        } else {
          settle(due, error instanceof ScheduleAuthorizationError ? "authorization" : "failed",
            error instanceof Error ? error.message : "无法启动定时工作");
        }
      }
      changed();
    } finally {
      ticking = false;
    }
  }
  function hasWork() {
    return Boolean(db.prepare("SELECT 1 FROM schedule_plans WHERE state='active' LIMIT 1").get() ||
      db.prepare("SELECT 1 FROM schedule_runs WHERE status IN ('queued','starting','running') LIMIT 1").get());
  }
  return { snapshot, view, runsForPlan, runById, exportRuns, save, conversationDraft, saveConversation, pause, end, remove, runNow, retry, review, markRead, saveDefaults, saveTemplate, tick, hasWork, isScheduled, canExport, artifactRuns,
    dispose: () => { disposed = true; } };
}

export function scheduleRecordsCsv(runs: ScheduleRun[]) {
  const formatter = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "medium", timeZone: "Asia/Shanghai" });
  const triggers = { scheduled: "定时触发", catchup: "错过补跑", manual: "手动触发", retry: "重试" };
  const states = { queued: "排队中", running: "执行中", completed: "成功", review: "待确认", discarded: "已放弃",
    failed: "失败", authorization: "授权待恢复", cancelled: "已停止", interrupted: "待重试" };
  const rows = [["计划", "计划时间", "开始时间", "完成时间", "触发", "状态", "摘要"],
    ...runs.map((entry) => [entry.name,
      ...[entry.plannedAt, entry.startedAt, entry.finishedAt].map((at) => at ? formatter.format(at) : ""),
      triggers[entry.trigger], states[entry.status],
      entry.status === "review" || entry.status === "discarded" ? "" : entry.result ?? ""])];
  return "\ufeff" + rows.map((row) => row.map((value) => {
    const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  }).join(",")).join("\r\n");
}
