import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createAgentEngine } from "../packages/agent-engine";

test("真实 DSH 只接收本轮选用的市场连接器工具", { timeout: 90_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-connector-runtime-"));
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const turn = requests.push(raw);
    const payload = JSON.parse(raw);
    const read = turn === 1;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, value: object) =>
      response.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...value }) + "\n\n");
    emit("message_start", { message: { id: "connector-" + turn, type: "message",
      role: "assistant", model: payload.model, content: [], stop_reason: null,
      usage: { input_tokens: 5, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: read
      ? { type: "tool_use", id: "read-1", name: "connector_github_get_file_contents", input: {} }
      : { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: read
      ? { type: "input_json_delta", partial_json: '{"owner":"school","repo":"course","path":"README.md"}' }
      : { type: "text_delta", text: "已阅读课程资料。" } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: read ? "tool_use" : "end_turn", usage: { output_tokens: 5 } } });
    emit("message_stop", {});
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const engine = createAgentEngine({
    data: root,
    plugin: resolve("build/tools.mjs"),
    legacyConnectors: false,
    async connectorTool(_run, binding, args) {
      assert.equal(binding.toolName, "get_file_contents");
      assert.deepEqual(args, { owner: "school", repo: "course", path: "README.md" });
      return "测试用课程正文";
    },
    settings: () => ({ model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "" }),
  });
  try {
    const workspace = await engine.workspace(root, "ask");
    const session = randomUUID();
    const spec = {
      id: "custom-connector-test",
      name: "连接器测试",
      prompt: "读取本轮授权的 GitHub 资料。",
      tools: ["connector_github_get_file_contents"],
      limits: { timeoutSeconds: 60, maxToolCalls: 10 },
    };
    engine.store.db.prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
      .run(session, workspace, "查阅资料", spec.id);
    const profile = join(root, "dsh", workspace, session, "profiles", "sdk-minimal");
    await mkdir(profile, { recursive: true });
    await writeFile(join(profile, "cordis.patch.yml"), JSON.stringify([{
      id: "llm-deepseek", name: "@deepseek-ai/dsh-llm-deepseek-api-key",
      config: { baseURL: "http://127.0.0.1:" + address.port },
    }]));
    const input = { workspace, session, requestId: randomUUID(), prompt: "读这份资料", bases: [], fileAccess: false, mode: "do" as const };
    const context = { spec, version: "1", kind: "custom" as const };
    const id = engine.start({ ...input, connectorTools: [{
      name: "connector_github_get_file_contents", connectorSlug: "github", toolName: "get_file_contents",
      description: "Read a file", inputSchema: {
        type: "object", properties: { owner: { type: "string" }, repo: { type: "string" }, path: { type: "string" } },
      },
      requiresApproval: false,
    }] }, context, { scheduled: { intensity: "standard", owner: "teacher" } });
    await engine.active?.done;
    const completed = engine.store.snapshot().runs.find((run) => run.id === id);
    assert.equal(completed?.status, "completed", completed?.result);
    assert.equal(engine.store.connectorOwner(session), "teacher");
    assert.match(requests[0], /connector_github_get_file_contents/);
    assert.doesNotMatch(requests[0], /github_list_repositories|knowledge_search|web_open|测试用课程正文/);
    assert.match(requests[1], /测试用课程正文/);

    engine.start({ ...input, mode: "ask", requestId: randomUUID(), prompt: "新一轮，未选择连接器" }, context);
    await engine.active?.done;
    const lastMessage = JSON.parse(requests.at(-1)!);
    assert.ok(!lastMessage.tools?.some((tool: { name: string }) => tool.name.startsWith("connector_github_")));
  } finally {
    await engine.shutdown();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});