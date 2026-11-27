import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../packages/agent-engine/store";
test("v1 历史会话和报告原地升级且重复启动不丢数据", () => {
  const file = join(mkdtempSync(join(tmpdir(), "enjiu-v1-")), "old.sqlite");
  const old = new DatabaseSync(file);
  old.exec(
    "CREATE TABLE sessions(id TEXT PRIMARY KEY,workspace TEXT,title TEXT,restored INTEGER DEFAULT 0); INSERT INTO sessions VALUES('s','w','旧会话',1); CREATE TABLE artifacts(id TEXT PRIMARY KEY,run TEXT,content TEXT); INSERT INTO artifacts VALUES('a','r','旧报告');PRAGMA user_version=1",
  );
  old.close();
  for (let i = 0; i < 2; i++) {
    const store = new Store(file);
    assert.equal(store.snapshot().sessions[0].agentId, "general");
    assert.equal(
      store.db.prepare("SELECT format FROM artifacts").get()?.format,
      "md",
    );
    store.db.close();
  }
});
