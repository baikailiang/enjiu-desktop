import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createAgentEngine } from "../packages/agent-engine";
import type { AgentSpec } from "../packages/agent-engine/agents";
import { createLocalSkills, skillKey } from "../packages/local-skills";

test("真实 DSH 只在调用后收到按需技能正文，停用后历史会话也不能加载", { timeout: 90000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-skill-engine-"));
  const library = createLocalSkills(join(root, "skills"));
  function install(name: string, instructions: string) {
    const draft = library.createDraft({ patch: { name, description: "交期复核", instructions }, resources: [] });
    return { id: draft.id, version: library.enableDraft(draft.id, draft.revision).version };
  }
  const selected = install("固定 30 天", "规则正文甲：30 天。");
  const optional = install("可选 45 天", "规则正文乙：45 天。");
  const selectedKey = skillKey(selected.id, selected.version);
  const optionalKey = skillKey(optional.id, optional.version);
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const payload = JSON.parse(raw);
    const turn = requests.push(raw);
    const load = turn === 1;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, data: object) => response.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
    emit("message_start", { message: { id: "skill-" + turn, type: "message", role: "assistant", model: payload.model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: load
      ? { type: "tool_use", id: "load-" + turn, name: "load_skill", input: {} }
      : { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: load
      ? { type: "input_json_delta", partial_json: JSON.stringify({ key: optionalKey }) }
      : { type: "text_delta", text: "已核对规则。" } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: load ? "tool_use" : "end_turn", usage: { output_tokens: 10 } } });
    emit("message_stop", {});
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const engine = createAgentEngine({
    data: root,
    plugin: resolve("build/tools.mjs"),
    localSkills: library,
    settings: () => ({ model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "" }),
  });
  try {
    const workspace = await engine.workspace(root, "ask");
    const session = randomUUID();
    engine.store.db.prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
      .run(session, workspace, "技能核对", "custom-skill-test");
    const profile = join(root, "dsh", workspace, session, "profiles", "sdk-minimal");
    await mkdir(profile, { recursive: true });
    await writeFile(join(profile, "cordis.patch.yml"), JSON.stringify([{
      id: "llm-deepseek", name: "@deepseek-ai/dsh-llm-deepseek-api-key",
      config: { baseURL: "http://127.0.0.1:" + address.port },
    }]));
    const spec: AgentSpec = {
      id: "custom-skill-test",
      name: "技能测试",
      prompt: "按本轮技能执行。",
      tools: [],
      limits: { timeoutSeconds: 60, maxToolCalls: 10 },
    };
    const context = { spec, kind: "custom" as const, version: "1",
      skillRefs: [{ ...optional, loading: "on-demand" as const }] };
    library.setInstalled(selected.id, false);
    assert.throws(() => engine.start({
      workspace, agentId: spec.id, requestId: randomUUID(), prompt: "使用已卸载技能", bases: [],
      fileAccess: false, mode: "ask", skills: [selectedKey],
    }, context), /技能未安装或已停用/);
    library.setInstalled(selected.id, true);
    const run = engine.start({
      workspace, session, agentId: spec.id, requestId: randomUUID(), prompt: "核对可用规则", bases: [],
      fileAccess: false, mode: "ask", skills: [selectedKey],
    }, context);
    await engine.active?.done;
    const state = engine.store.snapshot();
    assert.equal(state.runs.find((item) => item.id === run)?.status, "completed");
    assert.doesNotMatch(requests[0], /规则正文甲|规则正文乙/);
    assert.match(requests[0], /固定 30 天|可选 45 天/);
    assert.match(requests[1], /规则正文乙/);
    assert.deepEqual(state.events.filter((item) => item.type === "skill.loaded").map((item) => item.ref), [optionalKey]);
    assert.deepEqual(state.runs.find((item) => item.id === run)?.skillVersions, { [optionalKey]: "1", [selectedKey]: "1" });
    library.setInstalled(selected.id, false);
    assert.throws(() => engine.start({
      workspace, session, agentId: spec.id, requestId: randomUUID(), prompt: "沿用上一轮明确点选的技能",
      bases: [], fileAccess: false, mode: "ask",
    }, context), /技能未安装或已停用/);
  } finally {
    await engine.shutdown();
    await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()));
    await rm(root, { recursive: true, force: true });
  }
});
