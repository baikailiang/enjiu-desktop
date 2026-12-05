import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createAgentEngine } from "../packages/agent-engine";

test("真实 DSH 的定时执行可生成本地报告并结束，无需等待交互审批", { timeout: 90_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-scheduled-runtime-"));
  let turn = 0;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const input = JSON.parse(raw);
    const create = ++turn === 1;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, value: object) =>
      response.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...value }) + "\n\n");
    emit("message_start", { message: { id: "schedule-" + turn, type: "message", role: "assistant",
      model: input.model, content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: create
      ? { type: "tool_use", id: "report-1", name: "create_report", input: {} }
      : { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: create
      ? { type: "input_json_delta", partial_json: JSON.stringify({ content: "# 教研动态简报\n已生成样例。".repeat(5) }) }
      : { type: "text_delta", text: "定时报告已生成。" } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: create ? "tool_use" : "end_turn", usage: { output_tokens: 5 } } });
    emit("message_stop", {});
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const engine = createAgentEngine({ data: root, plugin: resolve("build/tools.mjs"), legacyConnectors: false,
    settings: () => ({ model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "" }) });
  try {
    const workspace = await engine.workspace(root, "ask"), session = randomUUID();
    const spec = {
      id: "custom-schedule-test",
      name: "定时测试专家",
      prompt: "生成本地简报。",
      tools: ["create_report"],
      limits: { timeoutSeconds: 60, maxToolCalls: 10 },
    };
    engine.store.db.prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
      .run(session, workspace, "教研动态", spec.id);
    const profile = join(root, "dsh", workspace, session, "profiles", "sdk-minimal");
    await mkdir(profile, { recursive: true });
    await writeFile(join(profile, "cordis.patch.yml"), JSON.stringify([{
      id: "llm-deepseek", name: "@deepseek-ai/dsh-llm-deepseek-api-key",
      config: { baseURL: "http://127.0.0.1:" + address.port },
    }]));
    const id = engine.start({ session, workspace, agentId: spec.id, mode: "do", fileAccess: false, requestId: randomUUID(), prompt: "生成简报", bases: [] },
      { spec, version: "1", kind: "custom" }, { scheduled: { intensity: "deep", owner: "teacher-user" } });
    await engine.active?.done;
    assert.equal(engine.store.snapshot().runs.find((run) => run.id === id)?.status, "completed");
    assert.equal(engine.store.connectorOwner(session), "teacher-user");
    const report = engine.store.db.prepare("SELECT content FROM artifacts WHERE run=?").get(id);
    assert.match(String(report?.content), /教研动态简报/);
  } finally {
    await engine.shutdown();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});