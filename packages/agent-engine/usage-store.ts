import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { usageOutcomes, usageSources } from "../contracts";
import type { UsageEntry, UsageOutcome, UsagePage, UsageQuery, UsageSource, UsageSummary, UsageTotals } from "../contracts";
import { tokenCounters } from "./usage-events";

export type ModelUsage = {
  key?: string;
  run?: string;
  session?: string;
  owner?: string;
  provider: string;
  model: string;
  source: UsageSource;
  outcome: UsageOutcome;
  usage: unknown;
  at?: number;
};

const counts = `COUNT(*) AS calls, COALESCE(SUM(total_tokens),0) AS totalTokens`;
const totals = `${counts}, COALESCE(SUM(input_tokens),0) AS inputTokens,
  COALESCE(SUM(output_tokens),0) AS outputTokens, COALESCE(SUM(cache_read),0) AS cacheRead,
  COALESCE(SUM(cache_write),0) AS cacheWrite, COUNT(*)-SUM(measured) AS unknownCalls,
  SUM(outcome IN ('failed','interrupted','unknown')) AS incompleteCalls`;

function filters(owner: string, query: UsageQuery) {
  const clauses = ["owner=?"];
  const args: Array<string | number> = [owner];
  for (const field of ["provider", "model", "source", "outcome"] as const) {
    const value = query[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length > 300 ||
      field === "source" && !usageSources.includes(value as UsageSource) ||
      field === "outcome" && !usageOutcomes.includes(value as UsageOutcome)) throw Error("用量筛选条件无效");
    clauses.push(field + "=?");
    args.push(value);
  }
  for (const field of ["from", "until"] as const) {
    const value = query[field];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value < 0) throw Error("用量日期无效");
    clauses.push(field === "from" ? "at>=?" : "at<?");
    args.push(value);
  }
  if (query.through !== undefined) {
    if (!Number.isSafeInteger(query.through) || query.through < 0) throw Error("用量快照无效");
    clauses.push("seq<=?");
    args.push(query.through);
  }
  return { where: "WHERE " + clauses.join(" AND "), args };
}

export class UsageStore {
  constructor(private readonly db: DatabaseSync) {}

  /** Migrate the surviving rows once. Old clear operations left the raw events in place. */
  migrate() {
    this.db.exec(`CREATE TABLE IF NOT EXISTS usage_ledger(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE,
      owner TEXT NOT NULL, run TEXT NOT NULL, session TEXT NOT NULL, title TEXT NOT NULL,
      source TEXT NOT NULL, outcome TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
      measured INTEGER NOT NULL, breakdown INTEGER NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
      cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, total_tokens INTEGER NOT NULL,
      cost REAL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS usage_ledger_owner_seq ON usage_ledger(owner,seq);
      CREATE INDEX IF NOT EXISTS usage_ledger_owner_time ON usage_ledger(owner,at);`);
    this.ensureLedgerSchema();
    if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='token_usage'").get()) {
      this.db.exec(`INSERT OR IGNORE INTO usage_ledger(key,owner,run,session,title,source,outcome,provider,model,
          measured,breakdown,input_tokens,output_tokens,cache_read,cache_write,total_tokens,at)
        SELECT 'legacy:'||u.event_seq,COALESCE(o.owner,''),u.run,u.session,s.title,
          CASE WHEN r.trial<>0 THEN 'trial' WHEN s.agentId='expert-builder' THEN 'creation'
            WHEN s.execution='team' THEN 'team' WHEN COALESCE(s.agentId,'')<>'' THEN 'expert'
            WHEN json_valid(r.abilities) AND json_array_length(json_extract(r.abilities,'$.skills'))>0 THEN 'skill'
            ELSE 'task' END,
          'completed',u.provider,u.model,1,u.total_tokens=u.input_tokens+u.output_tokens+u.cache_read+u.cache_write,
          u.input_tokens,u.output_tokens,u.cache_read,u.cache_write,u.total_tokens,u.at
        FROM token_usage u JOIN sessions s ON s.id=u.session JOIN runs r ON r.id=u.run
        LEFT JOIN connector_session_owners o ON o.session=u.session ORDER BY u.event_seq;
        DROP TABLE token_usage;`);
    }
  }

  private ensureLedgerSchema() {
    const columns = new Set(
      (this.db.prepare("PRAGMA table_info(usage_ledger)").all() as Array<{ name: string }>).map(column => column.name),
    );
    const required = ["seq", "key", "owner", "run", "session", "title", "source", "outcome", "provider", "model",
      "measured", "breakdown", "input_tokens", "output_tokens", "cache_read", "cache_write", "total_tokens", "cost", "at"];
    if (required.every(name => columns.has(name))) return;
    const column = (name: string, fallback: string) => columns.has(name) ? '"' + name + '"' : fallback;
    const derived = (query: string) => required.every(name => name === "breakdown" || columns.has(name)) ? query : "0";
    this.db.exec(`CREATE TABLE usage_ledger_upgrade(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE,
      owner TEXT NOT NULL, run TEXT NOT NULL, session TEXT NOT NULL, title TEXT NOT NULL,
      source TEXT NOT NULL, outcome TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
      measured INTEGER NOT NULL, breakdown INTEGER NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
      cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, total_tokens INTEGER NOT NULL,
      cost REAL, at INTEGER NOT NULL);
      INSERT INTO usage_ledger_upgrade(seq,key,owner,run,session,title,source,outcome,provider,model,
        measured,breakdown,input_tokens,output_tokens,cache_read,cache_write,total_tokens,cost,at)
      SELECT ${column("seq", "rowid")},${column("key", "'migrated:'||rowid")},${column("owner", "''")},
        ${column("run", "''")},${column("session", "''")},${column("title", "''")},
        ${column("source", "'task'")},${column("outcome", "'completed'")},
        ${column("provider", "''")},${column("model", "''")},
        ${column("measured", derived(`CASE WHEN total_tokens>0 THEN 1 ELSE 0 END`))},
        ${column("breakdown", derived(`CASE WHEN total_tokens=input_tokens+output_tokens+cache_read+cache_write THEN 1 ELSE 0 END`))},
        ${column("input_tokens", "0")},${column("output_tokens", "0")},
        ${column("cache_read", "0")},${column("cache_write", "0")},${column("total_tokens", "0")},
        ${column("cost", "NULL")},${column("at", "0")}
      FROM usage_ledger;
      DROP TABLE usage_ledger;
      ALTER TABLE usage_ledger_upgrade RENAME TO usage_ledger;
      CREATE INDEX IF NOT EXISTS usage_ledger_owner_seq ON usage_ledger(owner,seq);
      CREATE INDEX IF NOT EXISTS usage_ledger_owner_time ON usage_ledger(owner,at);`);
  }

  claimLocalSessions(owner: string) {
    this.db.prepare(`UPDATE usage_ledger SET owner=? WHERE owner='' AND session IN
      (SELECT session FROM connector_session_owners WHERE owner=?)`).run(owner, owner);
  }

  private context(usage: ModelUsage) {
    const row = (usage.run
      ? this.db.prepare(`SELECT s.id,s.title,o.owner FROM runs r JOIN sessions s ON s.id=r.session
          LEFT JOIN connector_session_owners o ON o.session=s.id WHERE r.id=?`).get(usage.run)
      : usage.session && this.db.prepare(`SELECT s.id,s.title,o.owner FROM sessions s
          LEFT JOIN connector_session_owners o ON o.session=s.id WHERE s.id=?`).get(usage.session)) || undefined;
    const owner = usage.owner ?? String(row?.owner ?? "");
    const mayLink = row && String(row.owner ?? "") === owner;
    return { owner, session: mayLink ? String(row.id) : "", title: mayLink ? String(row.title) : "" };
  }

  record(usage: ModelUsage) {
    if (usage.run && !this.db.prepare("SELECT 1 FROM runs WHERE id=?").get(usage.run)) return;
    const { owner, session, title } = this.context(usage);
    const tokens = tokenCounters(usage.usage);
    this.db.prepare(`INSERT OR IGNORE INTO usage_ledger(key,owner,run,session,title,source,outcome,provider,model,
      measured,breakdown,input_tokens,output_tokens,cache_read,cache_write,total_tokens,at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(usage.key ?? randomUUID(), owner, session ? usage.run ?? "" : "", session, title, usage.source, usage.outcome,
        usage.provider, usage.model, tokens ? 1 : 0, tokens?.breakdown ? 1 : 0, tokens?.input ?? 0, tokens?.output ?? 0,
        tokens?.cacheRead ?? 0, tokens?.cacheWrite ?? 0, tokens?.totalTokens ?? 0, usage.at ?? Date.now());
  }

  summary(owner: string, query: UsageQuery = {}): UsageSummary {
    const through = query.through ?? Number(this.db.prepare("SELECT COALESCE(MAX(seq),0) AS seq FROM usage_ledger WHERE owner=?").get(owner)!.seq);
    const { where, args } = filters(owner, { ...query, through });
    const scope = ` FROM usage_ledger ${where}`;
    const normalize = (row: Record<string, unknown>) => ({
      ...row, unknownCalls: Number(row.unknownCalls ?? 0), incompleteCalls: Number(row.incompleteCalls ?? 0),
    }) as unknown as UsageTotals;
    return {
      through,
      totals: normalize(this.db.prepare(`SELECT ${totals}${scope}`).get(...args)!),
      byModel: this.db.prepare(`SELECT provider,model,${totals}${scope}
        GROUP BY provider,model ORDER BY totalTokens DESC,provider,model`).all(...args).map(row => ({
        ...normalize(row), provider: String(row.provider), model: String(row.model),
      })),
      byDay: this.db.prepare(`SELECT date(at/1000,'unixepoch','localtime') AS day,${counts}${scope}
        GROUP BY day ORDER BY day`).all(...args) as UsageSummary["byDay"],
      bySource: this.db.prepare(`SELECT source,${counts}${scope} GROUP BY source ORDER BY totalTokens DESC,source`)
        .all(...args) as UsageSummary["bySource"],
      bySession: this.db.prepare(`SELECT session,
          COALESCE((SELECT s.title FROM sessions s WHERE s.id=u.session),MAX(title)) AS title,${counts}
          FROM usage_ledger u ${where} AND session<>'' GROUP BY session ORDER BY totalTokens DESC,calls DESC LIMIT 10`)
        .all(...args) as UsageSummary["bySession"],
      models: this.db.prepare("SELECT DISTINCT provider,model FROM usage_ledger WHERE owner=? AND seq<=? ORDER BY provider,model")
        .all(owner, through) as UsageSummary["models"],
    };
  }

  page(owner: string, query: UsageQuery = {}): UsagePage {
    const { where, args } = filters(owner, query);
    const limit = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 0) || 50));
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM usage_ledger ${where}`).get(...args)!.n);
    const before = typeof query.before === "number" && Number.isSafeInteger(query.before) ? query.before : undefined;
    const rows = this.db.prepare(`SELECT seq,run,session,at,provider,model,source,outcome,measured,breakdown,
      COALESCE((SELECT s.title FROM sessions s WHERE s.id=u.session),u.title) AS title,
      input_tokens AS inputTokens, output_tokens AS outputTokens, cache_read AS cacheRead,
      cache_write AS cacheWrite,total_tokens AS totalTokens FROM usage_ledger u ${where}${before === undefined ? "" : " AND seq<?"}
      ORDER BY seq DESC LIMIT ?`).all(...args, ...(before === undefined ? [] : [before]), limit + 1);
    const items = rows.slice(0, limit).map(row => ({ ...row, measured: Boolean(row.measured), breakdown: Boolean(row.breakdown) }) as unknown as UsageEntry);
    return { items, next: rows.length > limit ? items[items.length - 1]!.seq : null, total };
  }

  clear(owner: string) {
    return Number(this.db.prepare("DELETE FROM usage_ledger WHERE owner=?").run(owner).changes);
  }
}
