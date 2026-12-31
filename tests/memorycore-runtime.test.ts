import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { MemoryCoreRuntime } from "../apps/desktop/memorycore-runtime";
import type { ModelUsage } from "../packages/agent-engine/usage-store";

const gateway = [
  'import { createServer } from "node:http";',
  'import { randomUUID } from "node:crypto";',
  'import { mkdirSync, writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  'const data = process.env.TDAI_DATA_DIR;',
  'mkdirSync(data, { recursive: true });',
  'const scopes = new Map();',
  'createServer(async (req, res) => {',
  '  res.setHeader("content-type", "application/json");',
  '  const send = (data) => res.end(JSON.stringify({ code: 0, data }));',
  '  if (req.url === "/health") return res.end(JSON.stringify({ stores: { ftsAvailable: true } }));',
  '  if (req.headers.authorization !== "Bearer " + process.env.TDAI_GATEWAY_API_KEY) { res.statusCode = 401; return send({}); }',
  '  let text = ""; for await (const chunk of req) text += chunk;',
  '  const body = JSON.parse(text);',
  '  const scope = [body.team_id, body.user_id, body.agent_id].join("/");',
  '  const previous = scopes.get(scope) ?? [];',
  '  const future = "2099-01-01T00:00:00Z";',
  '  switch (req.url) {',
  '    case "/v3/atomic/count": return send({ total: previous.length });',
  '    case "/v3/atomic/search": case "/v3/atomic/query": return send({ items: previous });',
  '    case "/v3/core/read": return send({ content: "画像摘要", updated_at: future });',
  '    case "/v3/scenario/ls": return send({ entries: [{ path: "周报.md", summary: "周报" }] });',
  '    case "/v3/scenario/read": return send({ content: "场景摘要", updated_at: future });',
  '    case "/v3/conversation/query": return send({ messages: previous.map(row => ({ ...row, role: "user" })) });',
  '    case "/v3/conversation/add":',
  '      previous.push({ id: randomUUID(), content: body.messages[0].content });',
  '      scopes.set(scope, previous);',
  '      writeFileSync(join(data, "fixture.json"), JSON.stringify([...scopes]));',
  '      process.send?.({ type: "steplume.memory.usage", model: "fixture", usage: { inputTokens: 11, outputTokens: 2 } });',
  '      return send({ total_count: body.messages.length });',
  '    case "/v3/atomic/update": scopes.set(scope, previous.map(row => row.id === body.id ? { ...row, content: body.content } : row)); return send({});',
  '    case "/v3/atomic/delete": scopes.set(scope, previous.filter(row => !body.ids.includes(row.id))); return send({ deleted_count: 1 });',
  '    default: res.statusCode = 404; return send({});',
  '  }',
  '}).listen(Number(process.env.TDAI_GATEWAY_PORT), "127.0.0.1");',
].join("\n");

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await read();
    if (ready(value)) return value;
    await delay(100);
  }
  throw Error("记忆操作未在测试期限内完成");
}

test("自动记忆隔离个人、项目和账号，支持分层召回、更正、停用和清空", async () => {
  const appData = await mkdtemp(join(tmpdir(), "steplume-memorycore-test-"));
  const runtime = join(appData, "fixture");
  await mkdir(join(runtime, "src", "gateway"), { recursive: true });
  await symlink(resolve("node_modules"), join(runtime, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  await writeFile(join(runtime, "src", "gateway", "server.ts"), gateway);
  let owner = "alice";
  let enabled = true;
  const usage: ModelUsage[] = [];
  const memory = new MemoryCoreRuntime({
    appData, runtime, executable: process.execPath,
    settings: () => ({ provider: "custom", model: "fixture", baseURL: "http://127.0.0.1", apiKey: "fixture", enterprise: "", token: "" }),
    enabled: () => enabled,
    owner: () => owner,
    usageOwner: () => owner,
    onUsage: entry => usage.push(entry),
  });
  try {
    assert.deepEqual(await memory.recall(memory.context(), "首次任务", AbortSignal.timeout(1000)), []);
    await until(() => memory.list(), value => value.status === "ready");

    memory.remember(memory.context(), "r1", "s1", "我的周报默认导出 Word", "收到");
    memory.remember(memory.context("a"), "r2", "s1", "项目甲只支持 Windows", "收到");
    await until(() => memory.list("a"), value => value.items.length === 1);
    const personal = await until(() => memory.list(), value => value.items.length === 1);
    await until(async () => usage.length, count => count === 2);
    assert.deepEqual(usage.map(item => [item.owner, item.source, item.model, item.usage]),
      Array.from({ length: 2 }, () => ["alice", "memory", "fixture", { inputTokens: 11, outputTokens: 2 }]));
    assert.equal((await memory.list("b")).items.length, 0);
    assert.ok((await memory.sources("a")).some(row => row.text.includes("Windows")));
    await until(
      () => memory.recall(memory.context("a"), "周报和项目甲", AbortSignal.timeout(1500)),
      sections => Boolean(sections[0]?.lines.some(line => line.includes("Word")) &&
        sections[0].lines.every(line => !line.includes("Windows")) &&
        sections[1]?.lines.some(line => line.includes("Windows")) &&
        sections[1].lines.every(line => !line.includes("Word")) &&
        sections.flatMap(section => section.lines).some(line => line.includes("画像摘要")) &&
        sections.flatMap(section => section.lines).some(line => line.includes("场景摘要"))),
    );

    const item = personal.items[0];
    await memory.change(undefined, item.id, "我的周报默认导出 PDF");
    const corrected = await until(
      () => memory.recall(memory.context(), "周报", AbortSignal.timeout(1500)),
      sections => Boolean(sections[0]?.lines.some(line => line.includes("PDF"))),
    );
    assert.ok(corrected[0].lines.every(line => !line.includes("Word") && !line.includes("画像摘要")));
    await memory.change(undefined, item.id);
    assert.deepEqual((await memory.list()).items, []);

    const oldContext = memory.context();
    owner = "bob";
    await until(() => memory.list(), value => value.status === "ready");
    assert.equal((await memory.list("a")).items.length, 0);
    memory.remember(oldContext, "late", "s1", "旧账号迟到的结果", "收到");
    assert.deepEqual((await memory.list()).items, []);

    await memory.clear();
    await until(() => memory.list(), value => value.status === "ready");
    assert.deepEqual((await memory.list()).items, []);
    enabled = false;
    assert.equal((await memory.list()).status, "off");
  } finally {
    memory.dispose();
  }
});
