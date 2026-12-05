import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createAgentEngine } from "../packages/agent-engine";
import { createExpertService } from "../packages/custom-experts";
import { builderSpec } from "../packages/custom-experts/builder";
import { createLocalSkills } from "../packages/local-skills";

for (const standalone of [false, true])
test((standalone ? "独立技能" : "专家") + "创建选项与范围确认通过 DSH 工具链，拒绝时不写入草稿", { timeout: 90000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-builder-"));
  const localSkills = createLocalSkills(join(root, "skills"));
  const experts = createExpertService(join(root, "experts"));
  const drafts = standalone ? localSkills : experts;
  const draft = drafts.createDraft();
  const assessment = [
    { requirement: "查询待办", status: "conditional", detail: "需要网页授权", tools: ["web_read"] },
    { requirement: "提交审批", status: "unsupported", detail: "现有网页工具只读", tools: [] },
  ];
  const patch = { name: "待办查询专家", description: "查询待办", instructions: "只读查询待办", tools: ["web_read"], connectors: ["web-sites"] };
  let step = 0;
  let conversation = "";
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const piece of req) raw += piece;
    const request = JSON.parse(raw);
    conversation = JSON.stringify(request.messages);
    const index = step++;
    const call = index === 0
      ? { name: "expert_draft_question", input: { question: "使用哪个资料来源？", options: JSON.stringify(["网页", "本地文件"]) } }
      : index === 1 || index === 2 || index === 4
        ? { name: "expert_draft_patch", input: { baseRevision: String(draft.revision), patch: JSON.stringify(patch), assessment: JSON.stringify(assessment) } }
        : undefined;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, data: object) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
    emit("message_start", { message: { id: "builder-" + index, type: "message", role: "assistant", model: request.model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } });
    if (call) {
      emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call-" + index, name: call.name, input: {} } });
      emit("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } });
    } else {
      emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: "本轮已处理" } });
    }
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
    emit("message_stop", {});
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const engine = createAgentEngine({
    data: root, plugin: resolve("build/tools.mjs"), drafts: experts, localSkills,
    settings: () => ({ model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "" }),
  });
  try {
    const workspace = await engine.workspace(root, "ask");
    const session = randomUUID();
    const spec = builderSpec(standalone);
    engine.store.db.prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
      .run(session, workspace, "创建专家", spec.id);
    const profile = join(root, "dsh", workspace, session, "profiles", "sdk-minimal");
    await mkdir(profile, { recursive: true });
    await writeFile(join(profile, "cordis.patch.yml"), JSON.stringify([{
      id: "llm-deepseek", name: "@deepseek-ai/dsh-llm-deepseek-api-key",
      config: { baseURL: "http://127.0.0.1:" + address.port },
    }]));
    function start(prompt: string) {
      return engine.start({
        workspace, session, requestId: randomUUID(), prompt, bases: [],
        mode: "ask", builderDraftId: draft.id, fileAccess: false,
      }, {
        spec, version: "builder", kind: "builder", builder: true,
        draftId: draft.id, draftRevision: draft.revision,
      });
    }
    async function waitFor(run: string, type: string) {
      for (let n = 0; n < 450; n++) {
        const event = engine.store.snapshot().events.find((item) => item.run === run && item.type === type);
        if (event) return event;
        if (!engine.active) break;
        await delay(100);
      }
      throw Error("未收到 " + type + "：" + JSON.stringify(engine.store.snapshot().runs));
    }
    const first = start("帮我创建一个能查询待办并提交审批的专家");
    const question = await waitFor(first, "interaction.expert-options");
    assert.deepEqual(JSON.parse(question.text).options, ["网页", "本地文件"]);
    engine.answer(first, question.ref, standalone ? "text:使用已授权的网页" : "option:0");
    const denied = await waitFor(first, "interaction.expert-scope");
    assert.match(conversation, /网页/);
    assert.equal(drafts.getDraft(draft.id).revision, draft.revision);
    engine.answer(first, denied.ref, "revise-scope");
    await engine.active?.done;
    assert.equal(drafts.getDraft(draft.id).revision, draft.revision);
    assert.equal(engine.store.snapshot().events.filter((item) => item.run === first && item.type === "interaction.expert-scope").length, 1);

    const second = start("重新核对，只在我同意后保存可行部分");
    const approved = await waitFor(second, "interaction.expert-scope");
    assert.match(approved.text, /提交审批/);
    assert.equal(drafts.getDraft(draft.id).revision, draft.revision);
    engine.answer(second, approved.ref, "approve-scope");
    await engine.active?.done;
    assert.equal(drafts.getDraft(draft.id).revision, draft.revision + 1);
    assert.deepEqual(drafts.getDraft(draft.id).tools, ["web_read"]);
  } finally {
    await engine.shutdown();
    await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()));
    await rm(root, { recursive: true, force: true });
  }
});
