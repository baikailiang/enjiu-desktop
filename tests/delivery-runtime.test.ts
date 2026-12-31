import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createAgentEngine } from "../packages/agent-engine";
import type { DeliveryIntent } from "../packages/contracts";

const settings = { model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "" };

async function deliveryFixture(
  scenario: "reroute" | "complete" | "denied",
  delivery: DeliveryIntent,
) {
  const root = await mkdtemp(join(tmpdir(), "steplume-delivery-"));
  let stage = 0;
  let modelRequests = 0;
  const completionPrompts: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw || "{}") as { messages?: unknown; model?: string };
    modelRequests++;
    const history = JSON.stringify(request.messages ?? []);
    if (history.includes("【交付补全】")) completionPrompts.push(history);
    let action: { name: string; input: Record<string, unknown> } | { text: string };
    if (scenario === "reroute") {
      action = stage++ === 0
        ? { name: "create_word_report", input: { content: "# 学校信息化建设方案\n\n这是默认 Markdown 的**正文**。" } }
        : { text: "已生成 Markdown 文档。" };
    } else if (scenario === "complete") {
      if (stage === 0) action = { text: "这是一份年度工作总结的完整文字内容。" };
      else if (stage === 1) action = { name: "create_report", input: { content: "# 年度工作总结\n\n这是补全后生成的正文。" } };
      else action = { text: "已补全并生成文件。" };
      stage++;
    } else {
      action = stage++ === 0
        ? { name: "create_report", input: { content: "# 被拒绝的文档\n\n不应落盘。" } }
        : { text: "用户已拒绝保存，未生成文件。" };
    }
    const tool = "name" in action;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, data: object) =>
      res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
    emit("message_start", { message: {
      id: "msg-" + modelRequests, type: "message", role: "assistant", model: request.model ?? "fixture",
      content: [], stop_reason: null, usage: { input_tokens: 8, output_tokens: 0 },
    } });
    emit("content_block_start", { index: 0, content_block: tool
      ? { type: "tool_use", id: "call-" + modelRequests, name: (action as { name: string }).name, input: {} }
      : { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: tool
      ? { type: "input_json_delta", partial_json: JSON.stringify((action as { input: unknown }).input) }
      : { type: "text_delta", text: (action as { text: string }).text } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 10 } });
    emit("message_stop", {});
    res.end();
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const engine = createAgentEngine({
    data: root,
    plugin: resolve("build/tools.mjs"),
    settings: () => settings,
  });
  const workspace = await engine.workspace(root);
  const session = crypto.randomUUID();
  engine.store.db.prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
    .run(session, workspace, "交付测试", "");
  const profile = join(root, "dsh", workspace, session, "profiles", "sdk-minimal");
  await mkdir(profile, { recursive: true });
  await writeFile(join(profile, "cordis.patch.yml"), JSON.stringify([{
    id: "llm-deepseek", name: "@deepseek-ai/dsh-llm-deepseek-api-key",
    config: { baseURL: "http://127.0.0.1:" + address.port },
  }]));
  const spec = {
    id: "",
    name: "通用任务",
    prompt: "",
    tools: ["create_report", "create_word_report", "read_text"],
    limits: { timeoutSeconds: 60, maxToolCalls: 20 },
  };
  return {
    root, engine, workspace, session, spec,
    completionPrompts,
    modelRequests: () => modelRequests,
    start(prompt: string, response: string) {
      const run = engine.start({
        workspace, session, requestId: crypto.randomUUID(), prompt, bases: [], mode: "do", delivery,
      }, { spec, version: "", kind: "builtin" });
      const timer = setInterval(() => {
        const events = engine.store.snapshot().events;
        const open = events.find(event => event.type === "interaction.approval" &&
          !events.some(closed => closed.ref === event.ref && closed.type === "interaction.closed"));
        if (open) engine.answer(run, open.ref, response);
      }, 30);
      return { run, timer };
    },
    async close() {
      await engine.shutdown();
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("默认 Markdown 交付会在写入前把误用的 Word 工具路由到 Markdown 流程", { timeout: 60_000 }, async () => {
  const f = await deliveryFixture("reroute", { mode: "document" });
  try {
    const { run, timer } = f.start("帮我写一份学校信息化建设方案", "allow");
    try { await f.engine.active!.done; } finally { clearInterval(timer); }
    const row = f.engine.store.db.prepare("SELECT format,content FROM artifacts WHERE run=?").get(run) as
      { format?: string; content?: string } | undefined;
    assert.equal(row?.format, "md");
    assert.match(String(row?.content), /^# 学校信息化建设方案/);
    assert.match(String(row?.content), /这是默认 Markdown 的\*\*正文\*\*/);
    assert.equal(f.engine.store.snapshot().runs.find(item => item.id === run)?.status, "completed");
  } finally {
    await f.close();
  }
});

test("已确定需要文件但模型只回复文字时执行一次受控交付补全", { timeout: 60_000 }, async () => {
  const f = await deliveryFixture("complete", { mode: "document" });
  try {
    const { run, timer } = f.start("帮我写一份年度工作总结", "allow");
    try { await f.engine.active!.done; } finally { clearInterval(timer); }
    const row = f.engine.store.db.prepare("SELECT format,content FROM artifacts WHERE run=?").get(run) as
      { format?: string; content?: string } | undefined;
    assert.equal(row?.format, "md");
    assert.match(String(row?.content), /这是补全后生成的正文/);
    assert.equal(f.completionPrompts.length >= 1, true, "应触发一次受控交付补全");
    assert.equal(f.modelRequests(), 3, "首轮回复、补全工具调用和最终说明共 3 次模型请求");
    assert.equal(f.engine.store.snapshot().runs.find(item => item.id === run)?.status, "completed");
  } finally {
    await f.close();
  }
});

test("用户拒绝保存后不自动补全重试并如实说明未生成", { timeout: 60_000 }, async () => {
  const f = await deliveryFixture("denied", { mode: "document" });
  try {
    const { run, timer } = f.start("帮我写一份被拒绝的文档", "deny");
    try { await f.engine.active!.done; } finally { clearInterval(timer); }
    const artifacts = f.engine.store.db.prepare("SELECT COUNT(*) count FROM artifacts WHERE run=?").get(run) as { count: number };
    assert.equal(Number(artifacts.count), 0);
    assert.equal(f.completionPrompts.length, 0, "用户拒绝保存后不得自动补全");
    assert.equal(f.modelRequests(), 2, "拒绝工具后只允许模型说明结果，不再发起补全轮次");
    const finished = f.engine.store.snapshot().runs.find(item => item.id === run);
    assert.equal(finished?.status, "completed");
    assert.match(finished?.result ?? "", /用户已拒绝保存/);
    assert.match(finished?.result ?? "", /不会自动补全重试/);
  } finally {
    await f.close();
  }
});
