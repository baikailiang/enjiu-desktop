import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PendingItem, PendingKind, PendingRecovery, PendingState } from "../contracts/pending";

type Row = {
  id: string;
  run: string;
  session: string;
  kind: string;
  title: string;
  prompt: string;
  createdAt: number;
  expiresAt: number;
  state: string;
  settledAt: number | null;
  result: string | null;
  batchId: string | null;
};

export type RegisterPending = {
  run: string;
  session: string;
  kind: PendingKind;
  title: string;
  prompt: string;
  expiresAt: number;
  batchId?: string;
  interactionId?: string;
};

const kinds: PendingKind[] = [
  "approval",
  "question",
  "expert-options",
  "expert-scope",
  "web-credentials",
  "web-takeover",
];
const waitable = (state?: PendingState) => state === "waiting";
/** 可从侧栏找到并继续的状态；已回复、已取消、已继续的不再展示。 */
const visible: PendingState[] = ["waiting", "timed-out", "interrupted"];

const recoverableKinds: PendingKind[] = [
  "question",
  "expert-options",
  "expert-scope",
];

function recoveryOf(kind: PendingKind, batchId?: string): PendingRecovery {
  if (recoverableKinds.includes(kind)) return "supplement";
  if (kind === "approval" && batchId) return "repreview";
  return "none";
}

function toItem(row: Row): PendingItem {
  const kind = (kinds.includes(row.kind as PendingKind) ? row.kind : "question") as PendingKind;
  const state = (["waiting", "answered", "timed-out", "cancelled", "interrupted", "resumed"].includes(row.state)
    ? row.state : "waiting") as PendingState;
  const batchId = row.batchId ?? undefined;
  return {
    id: String(row.id),
    run: String(row.run),
    session: String(row.session),
    kind,
    title: String(row.title),
    prompt: String(row.prompt),
    createdAt: Number(row.createdAt),
    expiresAt: Number(row.expiresAt),
    state,
    ...(row.settledAt ? { settledAt: Number(row.settledAt) } : {}),
    ...(row.result ? { result: String(row.result) } : {}),
    ...(batchId ? { batchId } : {}),
    waitedMs: Math.max(0, (row.settledAt ? Number(row.settledAt) : Date.now()) - Number(row.createdAt)),
    recover: recoveryOf(kind, batchId),
  };
}

/**
 * 待处理事项登记表。
 *
 * 结算一律用条件更新（只处理仍为 waiting 的事项），保证回答、超时、取消竞争时
 * 只有第一个结果生效。登记表与运行记录同库，退出或异常重启后可以直接把未结算的
 * 事项标记为「执行已中断」。
 */
export function createPendingItems(db: DatabaseSync, changed: () => void = () => {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS pending_interactions(
    id TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    session TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, prompt TEXT NOT NULL,
    createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, state TEXT NOT NULL,
    settledAt INTEGER, result TEXT, batchId TEXT)`);
  db.exec("CREATE INDEX IF NOT EXISTS pending_interactions_session ON pending_interactions(session,state)");

  const select = db.prepare("SELECT * FROM pending_interactions WHERE id=?");
  const settleAt = (state: PendingState, result: string, now: number) => (id: string) => {
    const update = db.prepare(
      "UPDATE pending_interactions SET state=?,result=?,settledAt=? WHERE id=? AND state='waiting'",
    ).run(state, result, now, id);
    if (update.changes) changed();
    return update.changes > 0;
  };

  function register(input: RegisterPending): PendingItem {
    const id = input.interactionId ?? randomUUID();
    db.prepare(
      "INSERT INTO pending_interactions(id,run,session,kind,title,prompt,createdAt,expiresAt,state,batchId) VALUES (?,?,?,?,?,?,?,?,'waiting',?)",
    ).run(id, input.run, input.session, input.kind, input.title.slice(0, 200),
      input.prompt.slice(0, 1200), Date.now(), input.expiresAt, input.batchId ?? null);
    changed();
    return get(id)!;
  }

  function get(id: string): PendingItem | undefined {
    const row = select.get(id) as Row | undefined;
    return row ? toItem(row) : undefined;
  }

  /** 只结算仍等待回复的事项；返回是否由本次写入生效。 */
  function settle(id: string, state: Exclude<PendingState, "waiting" | "resumed">, result: string) {
    return settleAt(state, result, Date.now())(id);
  }

  /** 发起新一轮前原子地占住记录，防止同一事项被重复提交两轮。 */
  function claim(id: string, states: PendingState[] = ["timed-out", "interrupted"]) {
    if (!states.length) return false;
    const update = db.prepare(
      `UPDATE pending_interactions SET state='resumed',settledAt=? WHERE id=? AND state IN (${states.map(() => "?").join(",")})`,
    ).run(Date.now(), id, ...states);
    if (update.changes) changed();
    return update.changes > 0;
  }

  /** 新一轮没有启动成功时，把占住的记录还原，方便用户重试。 */
  function releaseClaim(id: string, state: PendingState, result: string) {
    const update = db.prepare(
      "UPDATE pending_interactions SET state=?,settledAt=?,result=? WHERE id=? AND state='resumed'",
    ).run(state, Date.now(), result, id);
    if (update.changes) changed();
    return update.changes > 0;
  }

  /** 当前账号可见的待处理摘要；只返回仍可定位或继续的记录。 */
  function list(sessionIds: string[]): PendingItem[] {
    if (!sessionIds.length) return [];
    const rows = db.prepare(
      `SELECT * FROM pending_interactions WHERE session IN (SELECT value FROM json_each(?))
       AND state IN (${visible.map(() => "?").join(",")}) ORDER BY createdAt`,
    ).all(JSON.stringify(sessionIds), ...visible) as unknown as Row[];
    return rows.map(toItem);
  }

  /** 启动时调用：应用退出或异常重启后，等待回复的事项已经不可能再回答。 */
  function interruptAll() {
    const update = db.prepare(
      "UPDATE pending_interactions SET state='interrupted',settledAt=?,result='执行已中断' WHERE state='waiting'",
    ).run(Date.now());
    if (update.changes) changed();
  }

  /** 清理已经结束或过期的记录，避免登记表无限增长。 */
  function prune(now = Date.now()) {
    db.prepare(
      "DELETE FROM pending_interactions WHERE state IN ('answered','cancelled','resumed') AND settledAt<?",
    ).run(now - 7 * 24 * 60 * 60_000);
    db.prepare(
      "DELETE FROM pending_interactions WHERE state IN ('timed-out','interrupted') AND createdAt<?",
    ).run(now - 7 * 24 * 60 * 60_000);
  }

  function forRun(run: string): PendingItem[] {
    return (db.prepare("SELECT * FROM pending_interactions WHERE run=? ORDER BY createdAt").all(run) as unknown as Row[])
      .map(toItem);
  }

  return {
    register,
    get,
    settle,
    claim,
    releaseClaim,
    list,
    interruptAll,
    prune,
    forRun,
    isWaiting: (id: string) => waitable(get(id)?.state),
  };
}

export type PendingItems = ReturnType<typeof createPendingItems>;
