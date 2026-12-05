import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createAgentEngine } from "../packages/agent-engine";
import type { TaskMedia } from "../packages/contracts/media";

test("真实 DSH 读取本轮媒体证据并保存可跳转的引用", { timeout: 100_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-dsh-media-"));
  const imageId = "1".repeat(32);
  const audioId = "2".repeat(32);
  const media: TaskMedia[] = [
    { id: imageId, name: "铭牌.png", kind: "image", analysis: {
      durationMs: null, warnings: [], coverage: ["ocr"], evidence: [
        { kind: "ocr", text: "验收批次 63021", startMs: null, endMs: null, speaker: null },
      ],
    } },
    { id: audioId, name: "会议.wav", kind: "audio", analysis: {
      durationMs: 120_000, warnings: [], coverage: ["speech"], evidence: [
        { kind: "speech", text: "验收时间是周五", startMs: 74100, endMs: 77100, speaker: null },
      ],
    } },
  ];
  const requests: string[] = [];
  const actions = [
    { name: "media_search", input: { query: "验收" } },
    { name: "media_read", input: { evidence: imageId + "/1" } },
    { name: "media_read", input: { evidence: audioId + "/1" } },
  ];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const turn = requests.push(raw);
    const action = actions[turn - 1];
    const model = JSON.parse(raw).model;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    function emit(type: string, value: object) {
      response.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...value }) + "\n\n");
    }
    emit("message_start", { message: { id: "media-" + turn, type: "message", role: "assistant", model,
      content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: action
      ? { type: "tool_use", id: "media-call-" + turn, name: action.name, input: {} }
      : { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: action
      ? { type: "input_json_delta", partial_json: JSON.stringify(action.input) }
      : { type: "text_delta", text: "铭牌批次 63021，会议在 01:14 确认周五验收。" } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: action ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 6 } });
    emit("message_stop", {});
    response.end();
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const engine = createAgentEngine({
    data: root, plugin: resolve("build/tools.mjs"), legacyConnectors: false,
    settings: () => ({ model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "" }),
  });
  try {
    const workspace = await engine.workspace(root, "ask");
    const session = randomUUID();
    const spec = { id: "media-test", name: "媒体问答测试", prompt: "使用本轮媒体证据。",
      tools: [], limits: { timeoutSeconds: 75, maxToolCalls: 12 } };
    engine.store.db.prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
      .run(session, workspace, "验证合并问答", spec.id);
    const profile = join(root, "dsh", workspace, session, "profiles", "sdk-minimal");
    await mkdir(profile, { recursive: true });
    await writeFile(join(profile, "cordis.patch.yml"), JSON.stringify([{
      id: "llm-deepseek", name: "@deepseek-ai/dsh-llm-deepseek-api-key",
      config: { baseURL: "http://127.0.0.1:" + address.port },
    }]));
    const id = engine.start({ workspace, session, requestId: randomUUID(), prompt: "结合图片和会议回答验收安排",
      bases: [], fileAccess: false, mode: "do" },
      { spec, version: "1", kind: "custom" }, { mediaPreparation: true, prepare: async () => ({ media }) });
    await engine.active?.done;
    const result = engine.store.snapshot().runs.find(run => run.id === id);
    assert.equal(result?.status, "completed", result?.result);
    assert.match(requests[0], /media_search/);
    assert.match(requests[0], /铭牌.png/);
    assert.match(requests[2], /验收批次 63021/);
    assert.match(requests[3], /验收时间是周五/);
    const citations = engine.store.eventsSince([id], 0).filter(event => event.type === "citation.added")
      .map(event => JSON.parse(event.text));
    assert.deepEqual(citations.map(item => [item.mediaId, item.startMs]), [[imageId, null], [audioId, 74100]]);
  } finally {
    await engine.shutdown();
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
