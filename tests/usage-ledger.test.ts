import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";
import { compatibleTokenUsage, dshModelUsage, observeDshUsage, tokenCounters } from "../packages/agent-engine/usage-events";
import { usageCsvRow } from "../apps/desktop/usage-export";

test("统计口径按供应商归一化，失败重试只取同一请求最后一条累计用量", () => {
  const route = { provider: "custom", model: "fixture" };
  const usage = compatibleTokenUsage({ prompt_tokens: 12, completion_tokens: 4, total_tokens: 16,
    prompt_tokens_details: { cached_tokens: 3, cache_write_tokens: 1 } });
  assert.deepEqual(tokenCounters(usage), { input: 8, output: 4, totalTokens: 16, cacheRead: 3, cacheWrite: 1, breakdown: true });
  const normalized = dshModelUsage({ seq: 6, type: "assistant/attempt", data: { stream: [
    { type: "chunk", chunk: { type: "usage", usage: { inputTokens: 1 } } },
    { type: "chunk", chunk: { type: "usage", usage } },
    { type: "chunk", chunk: { type: "finish", reason: { kind: "error" } } },
  ] } }, route);
  assert.equal(normalized?.outcome, "failed");
  assert.equal(normalized?.usage, usage);
  assert.equal(dshModelUsage({ seq: 7, type: "compaction/summary", data: { ...route, llmStreamCall: true, usage } }, route)?.compaction, true);
  assert.equal(dshModelUsage({ seq: 8, type: "compaction/summary", data: { ...route } }, route), undefined);
  assert.equal(dshModelUsage({ seq: 8, type: "assistant/message", data: { message: { source: { kind: "injected" } } } }, route), undefined);
  const synthetic = { seq: 8, type: "assistant/message", data: { message: { source: { kind: "model" } },
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } } };
  assert.equal(dshModelUsage(synthetic, route)?.usage, undefined);
  const notify = { method: "session.event", params: { sessionId: "team-member", event: synthetic } };
  const sessions: string[] = [];
  const settings = { ...route, apiKey: "fixture", enterprise: "", token: "" };
  observeDshUsage(settings, "root", (_, session) => sessions.push(session))(notify);
  assert.equal(sessions.length, 0);
  observeDshUsage(settings, "root", (_, session) => sessions.push(session), true)(notify);
  assert.deepEqual(sessions, ["team-member"]);
  assert.equal(tokenCounters({ totalTokens: 8 })?.breakdown, false);
  assert.equal(tokenCounters(compatibleTokenUsage(undefined)), undefined);
});

test("用量以账号隔离，去重、筛选和任务删除后回看保持一致", () => {
  const store = new Store(":memory:");
  try {
    const workspace = store.workspace(tmpdir());
    store.db.prepare("INSERT INTO sessions(id,workspace,title) VALUES ('session',?,'=公式测试')").run(workspace);
    store.db.exec(`INSERT INTO connector_session_owners(session,owner) VALUES('session','alice');
      INSERT INTO runs(id,session,requestId,fingerprint,prompt,status) VALUES('run','session','r','f','p','completed');`);
    const route = { provider: "custom", model: "fixture" };
    const row = { ...route, run: "run", source: "subagent" as const, outcome: "completed" as const, key: "child:1",
      usage: { inputTokens: 100, outputTokens: 10 }, at: 1000 };
    store.usage.record(row);
    store.usage.record(row);
    store.usage.record({ ...row, key: "child:2", outcome: "failed", usage: undefined, at: 2000 });
    store.usage.record({ ...row, key: "compact:1", source: "compaction", at: 3000 });
    store.usage.record({ ...route, owner: "bob", session: "session", source: "intent", outcome: "completed", usage: { totalTokens: 45 } });

    const query = { source: "subagent" as const, until: 3000 };
    const summary = store.usage.summary("alice", query);
    assert.equal(summary.totals.calls, 2);
    assert.equal(summary.totals.incompleteCalls, 1);
    assert.equal(summary.totals.unknownCalls, 1);
    assert.equal(summary.totals.totalTokens, 110);
    assert.equal(summary.bySession[0]?.session, "session");
    store.usage.record({ ...row, key: "child:3" });
    const page = store.usage.page("alice", { ...query, through: summary.through, limit: 1 });
    assert.equal(page.items[0]?.measured, false);
    assert.equal(page.total, 2);
    const next = store.usage.page("alice", { ...query, through: summary.through, before: page.next! });
    assert.equal(store.usage.page("bob").items[0]?.title, "");
    assert.match(usageCsvRow(next.items[0]!), /"'=公式测试"/);
    const projects = new ProjectStorage(store.db, tmpdir(), tmpdir());
    store.tx(() => projects.deleteTask("session"));
    assert.equal(store.usage.page("alice").total, 4);
    assert.equal(store.usage.page("alice").items[0]?.title, "=公式测试");
    assert.equal(store.usage.clear("alice"), 4);
    assert.equal(store.usage.page("bob").total, 1);
  } finally { store.db.close(); }
});

test("旧表升级只保留仍在账本里的记录，清空后重开不会回填", () => {
  const directory = mkdtempSync(join(tmpdir(), "usage-upgrade-"));
  const path = join(directory, "store.sqlite");
  let store = new Store(path);
  try {
    const workspace = store.workspace(directory);
    store.db.prepare("INSERT INTO sessions(id,workspace,title) VALUES('s',?,'旧任务')").run(workspace);
    store.db.exec(`DROP TABLE usage_ledger;
      INSERT INTO runs(id,session,requestId,fingerprint,prompt,status) VALUES('r','s','r','f','p','completed');
      INSERT INTO events(seq,run,type,text,ref) VALUES(10,'r','usage.updated','{}',''),(11,'r','usage.updated','{}','');
      CREATE TABLE token_usage(event_seq INTEGER,run TEXT,session TEXT,provider TEXT,model TEXT,input_tokens INTEGER,
        output_tokens INTEGER,cache_read INTEGER,cache_write INTEGER,total_tokens INTEGER,at INTEGER);
      INSERT INTO token_usage VALUES(11,'r','s','custom','fixture',5,7,1,0,13,1000);`);
    store.db.close();
    store = new Store(path);
    store.db.exec("INSERT INTO connector_session_owners(session,owner) VALUES ('s','alice')");
    store.usage.claimLocalSessions("alice");
    assert.equal(store.usage.summary("alice").totals.totalTokens, 13);
    assert.equal(store.usage.clear("alice"), 1);
    store.db.close();
    store = new Store(path);
    assert.equal(store.usage.summary("alice").totals.calls, 0);
  } finally {
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("旧版用量账本缺少 breakdown 字段时自动升级并保留明细", () => {
  const directory = mkdtempSync(join(tmpdir(), "usage-ledger-upgrade-"));
  const path = join(directory, "store.sqlite");
  let store = new Store(path);
  try {
    const workspace = store.workspace(directory);
    store.db.prepare("INSERT INTO sessions(id,workspace,title) VALUES('session',?,'旧账本')").run(workspace);
    store.db.close();
    const legacy = new DatabaseSync(path);
    legacy.exec(`DROP TABLE usage_ledger;
      CREATE TABLE usage_ledger(seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE,
        owner TEXT NOT NULL, run TEXT NOT NULL, session TEXT NOT NULL, title TEXT NOT NULL,
        source TEXT NOT NULL, outcome TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
        measured INTEGER NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
        cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, total_tokens INTEGER NOT NULL,
        cost REAL, at INTEGER NOT NULL);
      INSERT INTO usage_ledger(key,owner,run,session,title,source,outcome,provider,model,measured,
        input_tokens,output_tokens,cache_read,cache_write,total_tokens,cost,at)
        VALUES('legacy-row','alice','','session','旧账本','task','completed','custom','fixture',1,5,6,1,0,12,NULL,1000);`);
    legacy.close();
    store = new Store(path);
    const summary = store.usage.summary("alice");
    assert.equal(summary.totals.calls, 1);
    assert.equal(summary.totals.totalTokens, 12);
    const page = store.usage.page("alice");
    assert.equal(page.items[0]?.title, "旧账本");
    assert.equal(page.items[0]?.breakdown, true);
  } finally {
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
