import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createAgentEngine } from "../packages/agent-engine";

test("本地和共享入口使用同一真实 DSH Team，隔离成员工具和共享结果", { timeout: 210000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-team-"));
  const material = { id: randomUUID(), path: join(root, "evidence.txt"), name: "evidence.txt" };
  await writeFile(material.path, "TEAM_EVIDENCE_FIXTURE");
  let leadStep = 0;
  let continuing = false;
  const seen: { lead: boolean; tools: string[]; evidence: boolean; sharedDocument: boolean }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const messages = JSON.stringify(body.messages);
    const lead = messages.includes("STEPLUME_TEAM_LEAD_FIXTURE");
    const evidence = messages.includes("TEAM_EVIDENCE_FIXTURE");
    const tools: string[] = (body.tools ?? []).map((tool: { name: string }) => tool.name);
    seen.push({ lead, tools, evidence, sharedDocument: messages.includes("AUTHORIZED_SHARED_PROJECT_FILE") });
    const step = lead ? leadStep++ : -1;
    let calls: { name: string; input: Record<string, unknown> }[] = [];
    if (!lead) {
      if (!messages.includes('"name":"read_text"')) calls = [{ name: "read_text", input: { path: `file:${material.id}` } }];
    } else if (continuing) {
      if (step === 0) calls = [{ name: "team_task_list", input: {} }];
    } else if (step === 0) {
      calls = [{ name: "team_task_create", input: { subject: "核对资料", description: "找出两项证据" } }];
    } else if (step === 1) {
      calls = ["research", "review"].map(name => ({ name: "subagent",
        input: { name, description: name + " evidence check", prompt: "STEPLUME_TEAM_MEMBER_FIXTURE " + name } }));
    } else if (step === 2 || step === 3 && seen.filter(item => !item.lead && item.evidence).length < 2) {
      calls = [{ name: "wait_agent", input: { timeout_ms: 10000 } }];
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit("message_start", { message: { id: "test-" + randomUUID(), type: "message", role: "assistant", model: "fixture",
      content: [], stop_reason: null, usage: { input_tokens: 8, output_tokens: 0 } } });
    if (calls.length) {
      calls.forEach(({ name, input }, index) => {
        emit("content_block_start", { index, content_block: { type: "tool_use", id: "call-" + randomUUID(), name, input: {} } });
        emit("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
        emit("content_block_stop", { index });
      });
    } else {
      emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: lead ? "Lead 汇总完成" : "成员核对完成" } });
      emit("content_block_stop", { index: 0 });
    }
    emit("message_delta", { delta: { stop_reason: calls.length ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
    emit("message_stop", {});
    response.end();
  });
  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const engine = createAgentEngine({
    data: root, plugin: resolve("build/tools.mjs"),
    settings: () => ({ model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "" }),
  });
  try {
    const folder = join(root, "workspace");
    await mkdir(folder);
    const workspace = await engine.workspace(folder, "ask");
    const context = { version: "", kind: "builtin" as const,
      spec: { id: "", name: "Team", prompt: "Fixture Team", tools: [], limits: { timeoutSeconds: 85, maxToolCalls: 16 } } };
    for (const shared of [false, true]) {
      leadStep = 0;
      continuing = false;
      seen.length = 0;
      const input = { workspace, execution: "team" as const, mode: "ask" as const, fileAccess: true,
        requestId: randomUUID(), prompt: "STEPLUME_TEAM_LEAD_FIXTURE", bases: [], materialFiles: [material] };
      const thread = shared ? "shared-thread" : undefined;
      const owner = shared ? "test-owner" : undefined;
      const state = engine.store.begin(input, owner, undefined, undefined, undefined, { queued: false, teamThread: thread });
      engine.store.finish(state.id, "cancelled", "fixture profile setup");
      const profile = join(root, "dsh", workspace, state.session, "profiles", "sdk-minimal");
      await mkdir(profile, { recursive: true });
      await writeFile(join(profile, "cordis.patch.yml"), JSON.stringify([{
        id: "llm-deepseek", name: "@deepseek-ai/dsh-llm-deepseek-api-key", config: { baseURL: `http://127.0.0.1:${address.port}` },
      }]));
      const runId = engine.start({ ...input, requestId: randomUUID(), session: state.session }, context,
        { connectorOwner: owner, teamThread: thread,
          prepare: shared ? async () => ({ sharedMaterialText: "AUTHORIZED_SHARED_PROJECT_FILE" }) : undefined });
      await engine.active!.done;
      const display = engine.store.snapshot();
      const run = shared ? engine.store.localTeamRun(thread!, owner!, runId) : display.runs.find(item => item.id === runId);
      assert.equal(run?.status, "completed", run?.result);
      assert.match(run?.result ?? "", /Lead 汇总完成/);
      assert.ok(seen.some(item => item.lead && item.tools.includes("team_task_create") && item.tools.includes("wait_agent")), JSON.stringify(seen));
      const children = seen.filter(item => !item.lead && item.evidence);
      assert.equal(children.length, 2, JSON.stringify(seen));
      assert.ok(children.every(item => item.tools.includes("team_task_update") && item.tools.includes("read_text") &&
        !item.tools.includes("subagent") && !item.tools.includes("create_report")));
      const events = engine.store.eventsSince([runId], 0);
      assert.ok(events.some(event => event.type === "team.task" && event.text.includes("核对资料")), JSON.stringify(events));
      assert.equal(new Set(events.filter(event => event.type === "team.member").map(event => event.ref)).size, 2);
      if (shared) {
        assert.ok(seen.some(item => item.lead && item.sharedDocument));
        assert.ok(!run?.prompt.includes("AUTHORIZED_SHARED_PROJECT_FILE"));
        assert.ok(!display.runs.some(item => item.id === runId));
        assert.equal(engine.store.localTeamRun(thread!, "other-owner", runId), undefined);
      }
      leadStep = 0;
      continuing = true;
      seen.length = 0;
      const continued = engine.start({ ...input, requestId: randomUUID(), session: state.session, execution: shared ? "team" : undefined,
        prompt: "STEPLUME_TEAM_LEAD_FIXTURE 继续" }, context, { connectorOwner: owner, teamThread: thread });
      await engine.active!.done;
      const resumed = shared ? engine.store.localTeamRun(thread!, owner!, continued)
        : engine.store.snapshot().runs.find(item => item.id === continued);
      assert.equal(resumed?.session, state.session);
      assert.equal(resumed?.status, "completed", resumed?.result);
      assert.ok(seen.some(item => item.lead && item.tools.includes("team_task_list")));
      assert.ok(!seen.some(item => !item.lead));
    }
  } finally {
    await engine.shutdown();
    server.closeAllConnections();
    server.close();
  }
});
