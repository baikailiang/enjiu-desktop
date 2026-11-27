import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  ScheduleDraft, ScheduleOptions, SchedulePlan, ScheduleRun, ScheduleRunState,
  ScheduleSnapshot, ScheduleTemplate, ScheduleTrigger,
} from "../contracts/schedule";
import type { Start } from "../contracts";
import { beijingDate, nextScheduleAt, validScheduleDates } from "./schedule-time";

const defaults: ScheduleOptions = { notify: true, confirm: false, retries: 1, failurePause: false, retention: 12, intensity: "deep" };
const terminal = new Set(["failed", "cancelled", "interrupted", "completed"]);
const minute = 60_000;
const txt = (value: unknown, limit: number) => typeof value === "string" ? value.trim().slice(0, limit) : "";

type PlanRow = { id: string; owner: string; revision: number; body: string; state: SchedulePlan["state"] | "deleted"; next_at: number | null; count: number; failures: number; reason: string | null; expiry_notified: number };
type RunRow = { id: string; plan_id: string; revision: number; body: string; trigger: ScheduleTrigger; status: ScheduleRunState | "starting"; planned_at: number; ready_at: number; started_at: number | null; finished_at: number | null; run_id: string | null; session: string | null; result: string | null; retry_of: string | null; attempt: number; unread: number; deleted?: number };
type EngineRun = { id: string; session: string; status: string; result: string };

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
      !Array.isArray(input.documents) || input.documents.length > 8 ||
      !Array.isArray(input.weekdays) || !Array.isArray(input.semesterStarts) || input.semesterStarts.length > 16)
    throw Error("定时工作配置无效");
  if (!txt(input.name, 60) || !txt(input.prompt, 8000) || !txt(input.expertId, 128))
    throw Error("请填写名称、指令并选择专家");
  if (input.name.trim().length > 60 || input.prompt.trim().length > 8000)
    throw Error("名称最多 60 字，指令最多 8000 字");
  if (input.workspace !== undefined && (typeof input.workspace !== "string" || input.workspace.length > 128))
    throw Error("本地资料文件夹无效");
  if (input.options) validateOptions(input.options);
  if (typeof input.browseConnector !== "boolean" || typeof input.remind !== "boolean") throw Error("计划选项无效");
  if (input.browseConnector || input.documents.length) {
    if (!input.connectorBinding || !/^[a-f0-9-]{36}$/.test(input.connectorBinding)) throw Error("请选择已授权的连接器");
    if (input.documents.some((item) => !item || item.bindingId !== input.connectorBinding ||
        !txt(item.repository, 140) || !txt(item.path, 512) || !/^[0-9a-f]{40}$/.test(item.version) ||
        typeof item.ref !== "string" || item.ref.length < 20 || item.ref.length > 2400))
      throw Error("外部资料引用无效，请重新选择");
  }
  const draft = { ...input, name: txt(input.name, 60), prompt: txt(input.prompt, 8000),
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
  start: (input: Start, intensity: ScheduleOptions["intensity"]) => Promise<string>;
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
    CREATE TABLE IF NOT EXISTS schedule_defaults(owner TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS schedule_templates(id TEXT PRIMARY KEY, owner TEXT NOT NULL, body TEXT NOT NULL);
  `);

  if (!db.prepare("PRAGMA table_info(schedule_plans)").all().some((column) => column.name === "expiry_notified"))
    db.exec("ALTER TABLE schedule_plans ADD COLUMN expiry_notified INTEGER NOT NULL DEFAULT 0");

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
  function save(input: ScheduleDraft, id?: string, revision?: number, paused = false) {
    const draft = validateDraft(input);
    options.validate(draft);
    const stamp = now(), current = owner();
    if ((draft.browseConnector || draft.documents.length) && !current) throw Error("请登录恩久账号后保存连接器计划");
    const saved = tx(() => {
      const prior = id ? plan(id) : undefined;
      if (prior && prior.revision !== revision) throw Error("计划已更新，请重新打开后修改");
      if (prior?.state === "ended") throw Error("已结束的计划可以另存为新计划");
      if (prior && !prior.owner && current && (draft.browseConnector || draft.documents.length))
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
      return planId;
    });
    changed();
    return saved;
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
      if (pendingCount(id) >= 3) throw Error("请先处理至少一份待确认产出");
      const next = nextScheduleAt(parseDraft(row), now(), row.count);
      db.prepare("UPDATE schedule_plans SET state=?,next_at=?,failures=0,reason=NULL WHERE id=?")
        .run(next === undefined ? "ended" : "active", next ?? null, id);
    });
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
      draft: { ...draft, connectorBinding: undefined, browseConnector: false, documents: [] } };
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
    db.prepare("UPDATE schedule_plans SET next_at=?,state=?,count=? WHERE id=?")
      .run(next ?? null, next === undefined ? "ended" : "active", count, row.id);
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
      db.prepare("UPDATE schedule_plans SET count=?,state=?, next_at=? WHERE id=?")
        .run(count, ended ? "ended" : row.state, ended ? null : row.next_at, row.id);
      return enqueue(row, "manual", at);
    });
    changed();
    return result;
  }
  function retry(id: string) {
    const result = tx(() => {
      const entry = run(id), row = plan(entry.plan_id);
      if (!["failed", "authorization"].includes(entry.status) || busyPlan(row.id) || pendingCount(row.id) >= 3)
        throw Error("这次执行暂不可重试");
      return enqueue(row, "retry", now(), entry);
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
          }
        }
      }
      if (settings.retention) db.prepare(`UPDATE schedule_runs SET result=NULL WHERE id IN (
        SELECT id FROM schedule_runs WHERE plan_id=? AND status='completed' AND result IS NOT NULL
        ORDER BY finished_at DESC,rowid DESC LIMIT -1 OFFSET ?
      )`).run(row.plan_id, settings.retention);
    });
    if (state === "completed" && row.run_id) options.publishArtifacts?.(row.run_id);
    if (settings.notify && state !== "cancelled") {
      notice ??= state === "review" ? "产出待确认" : state === "completed" ? "执行完成" :
        state === "authorization" ? "授权待恢复" : "执行失败";
      options.notify?.({ title: notice, text: draft.name, session });
    }
    changed();
  }
  function reconcile() {
    const entries = db.prepare("SELECT * FROM schedule_runs WHERE status IN ('starting','running')").all() as unknown as RunRow[];
    for (const row of entries) {
      const actual = db.prepare("SELECT id,session,status,result FROM runs WHERE requestId=?").get(row.id) as unknown as EngineRun | undefined;
      if (!actual && row.status === "starting") {
        db.prepare("UPDATE schedule_runs SET status='queued',started_at=NULL WHERE id=?").run(row.id);
        continue;
      }
      if (!actual) {
        settle(row, "failed", "工作台中断，找不到这次运行的执行记录");
        continue;
      }
      if (row.run_id !== actual.id || row.status !== "running")
        db.prepare("UPDATE schedule_runs SET run_id=?,session=?,status='running' WHERE id=?").run(actual.id, actual.session, row.id);
      if (!terminal.has(actual.status)) continue;
      const authError = db.prepare(`SELECT 1 FROM events WHERE run=? AND type='tool.failed'
        AND (text LIKE 'github_%授权%' OR text LIKE 'github_%账号%') LIMIT 1`).get(actual.id);
      const state = authError ? "authorization" : actual.status === "completed"
        ? parseDraft(row).options?.confirm ? "review" : "completed"
        : actual.status === "cancelled" ? "cancelled" : "failed";
      settle({ ...row, run_id: actual.id }, state,
        authError ? "连接器授权已变化，请重新授权并检查计划绑定" : actual.result, actual.session);
    }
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
      const d = parseDraft(due);
      try {
        options.validate(d);
        const id = await options.start({
          requestId: due.id, expertId: d.expertId, mode: "do", workspace: d.workspace, ...(d.projectId ? {projectId:d.projectId} : {}),
          prompt: d.prompt, bases: [], skills: d.skills,
          connectorSelection: d.connectorBinding && (d.browseConnector || d.documents.length) ? {
            bindingId: d.connectorBinding, browse: d.browseConnector, sources: d.documents.map((value) => value.ref),
          } : undefined,
        }, d.options?.intensity ?? "standard");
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
  return { snapshot, save, pause, remove, runNow, retry, review, markRead, saveDefaults, saveTemplate, tick, hasWork, isScheduled, canExport,
    dispose: () => { disposed = true; } };
}

export function scheduleRecordsCsv(runs: ScheduleRun[]) {
  const formatter = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "medium", timeZone: "Asia/Shanghai" });
  const triggers = { scheduled: "定时触发", catchup: "错过补跑", manual: "手动触发", retry: "重试" };
  const states = { queued: "排队中", running: "执行中", completed: "成功", review: "待确认", discarded: "已放弃",
    failed: "失败", authorization: "授权待恢复", cancelled: "已停止" };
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
