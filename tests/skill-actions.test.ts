import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as tar from "tar";
import { skillActionLanguage, type ExpertDraftPatch, type SkillAction, type Start } from "../packages/contracts";
import { createAgentEngine, type ExpertContext } from "../packages/agent-engine";
import { createExpertService } from "../packages/custom-experts";
import { builderSpec } from "../packages/custom-experts/builder";
import { createLocalSkills, skillKey } from "../packages/local-skills";
import { createExpertMarketRegistry, fingerprintFiles } from "../packages/expert-market";
import { generatedSkillActions, parseSkillActions, writeSkillActions } from "../packages/skills/actions";
import { runSkillAction } from "../packages/agent-engine/skill-actions";
import { exportSkillZip, installSkillZip } from "../apps/desktop/skill-installer";

const score: SkillAction = {
  id: "calculate_score",
  description: "按固定公式计分",
  input: "对象含 points 和 lateDays 两个整数",
  output: "对象含 score",
  script: "param($InputData)\nreturn @{ score = $InputData.points - (3 * $InputData.lateDays) }",
  cases: [{ input: { points: 90, lateDays: 2 }, expected: { score: 84 } }],
};

const javascriptScore: SkillAction = {
  ...score, language: "javascript",
  script: "function run(input) { return { score: input.points - 3 * input.lateDays }; }",
};

test("新动作默认 JavaScript，旧动作保持 PowerShell，未知语言明确拒绝", () => {
  assert.equal(skillActionLanguage(parseSkillActions([score])[0]), "powershell");
  assert.deepEqual(generatedSkillActions([score], [score]), [score]);
  assert.equal(generatedSkillActions([{ ...javascriptScore, language: undefined }])[0].language, "javascript");
  assert.deepEqual(parseSkillActions([javascriptScore]), [javascriptScore]);
  assert.throws(() => parseSkillActions([{ ...score, language: "python" }]), /支持 JavaScript 和 PowerShell/);
});

test("JavaScript 动作只读写 JSON，拒绝越界输出，循环可超时、执行可取消", { timeout: 25_000 }, async () => {
  const signal = new AbortController().signal;
  const run = (script: string) => runSkillAction({ ...javascriptScore, script }, "传入的报价", signal);
  assert.deepEqual(await runSkillAction(javascriptScore, { points: 90, lateDays: 2 }, signal), { score: 84 });
  assert.deepEqual(await run("function run(input) { return { input, globals: [typeof process, typeof require, typeof fetch, typeof std, typeof os] }; }"), {
    input: "传入的报价", globals: Array(5).fill("undefined"),
  });
  await assert.rejects(run("function run() { return import('node:fs'); }"), /同步/);
  await assert.rejects(run("function run() { return undefined; }"), /JSON 数据/);
  await assert.rejects(run("function run() { return '报'.repeat(25000); }"), /JSON 数据过大/);
  await assert.rejects(run("function run() { while (true) {} }"), /执行超时/);
  const cancel = new AbortController();
  const pending = assert.rejects(runSkillAction({ ...javascriptScore, script: "function run() { while (true) {} }" }, null, cancel.signal), /用户取消/);
  cancel.abort(Error("用户取消"));
  await pending;
});

test("旧 PowerShell 动作仍能通过统一入口运行", { skip: process.platform !== "win32" }, async () => {
  assert.deepEqual(await runSkillAction(score, { points: 90, lateDays: 2 }, new AbortController().signal), { score: 84 });
});

test("普通任务创建带脚本的技能时先确认并跑样例，安全规则能拦截验证", { timeout: 20_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-create-skill-action-"));
  const localSkills = createLocalSkills(join(root, "skills"));
  const settings = { model: "fixture", apiKey: "fixture", enterprise: "", token: "" };
  const engine = createAgentEngine({ data: root, plugin: "", localSkills, settings: () => settings });
  try {
    const workspace = await engine.workspace(root, "ask");
    const input: Start = { workspace, requestId: randomUUID(), mode: "do", prompt: "请安装计分技能", bases: [] };
    const id = engine.start(input, { version: "", kind: "builtin",
      spec: { id: "", name: "通用任务", prompt: "", tools: [], limits: { timeoutSeconds: 30, maxToolCalls: 10 } } },
    { prepare: (_run, signal) => new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }) });
    const active = engine.active!;
    const create = (key: string, action: SkillAction) => engine["tool"](active, input, settings, key, "skill_manage", {
      action: "create", name: "计分技能", description: "按样例计算评分", instructions: "运行计分动作。",
      actions: JSON.stringify([action]),
    });
    async function approve(key: string) {
      for (let index = 0; index < 200; index++) {
        const approval = engine.store.snapshot().events.find(entry =>
          entry.run === id && entry.callId === key && entry.type === "interaction.approval");
        if (approval) { engine.answer(id, approval.ref, "allow"); return; }
        await delay(10);
      }
      assert.fail("未出现技能创建确认");
    }
    engine.security.save({ protectedDirectories: [], blockedSites: [], disableFullAccess: false, blockedTools: ["run_skill_action"] });
    const blocked = assert.rejects(create("blocked", javascriptScore), /禁止工具规则/);
    await approve("blocked");
    await blocked;
    assert.equal(localSkills.listEnabled().length, 0);

    engine.security.save({ protectedDirectories: [], blockedSites: [], disableFullAccess: false, blockedTools: [] });
    const failed = assert.rejects(create("invalid", { ...javascriptScore, cases: [{ ...javascriptScore.cases[0], expected: 0 }] }), /未通过/);
    await approve("invalid");
    await failed;
    assert.equal(localSkills.listEnabled().length, 0);

    const pending = create("success", { ...javascriptScore, language: undefined });
    await approve("success");
    await pending;
    const [{ manifest, version }] = localSkills.listEnabled();
    assert.deepEqual(localSkills.entry(manifest.id, version).actions, [javascriptScore]);
  } finally {
    await engine.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test("独立技能和专家市场包保留脚本动作的语言与版本", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-skill-actions-package-"));
  try {
    const library = createLocalSkills(join(root, "library"));
    const draft = library.createDraft({
      patch: { name: "供应商计分", description: "按公式计算", instructions: "加载技能并执行 calculate_score。", actions: [score] },
      resources: [],
    });
    const first = library.enableDraft(draft.id, draft.revision);
    const updated = library.createDraftFromVersion(draft.id);
    const changed = { ...javascriptScore, description: "新版评分" };
    const saved = library.patchDraft(updated.id, updated.revision, { actions: [changed] });
    const second = library.enableDraft(saved.id, saved.revision);
    assert.notEqual(first.version, second.version);
    assert.deepEqual(library.entry(draft.id, first.version).actions, [score]);
    assert.deepEqual(library.entry(draft.id, second.version).actions, [changed]);

    const portable = join(root, "skill.json");
    library.exportPackage(draft.id, portable);
    const clone = createLocalSkills(join(root, "other")).importPackage(portable);
    assert.deepEqual(clone.actions, [changed]);

    const zip = await exportSkillZip(draft.id, library.packageContents(draft.id));
    const installed = await installSkillZip({
      bytes: zip, root: join(root, "skill-market"), slug: draft.id, version: "2.0.0",
      expectedSha256: createHash("sha256").update(zip).digest("hex"),
    });
    assert.deepEqual(installed.actions, [changed]);

    const packageDir = join(root, "expert-package");
    await mkdir(join(packageDir, "agents"), { recursive: true });
    await mkdir(join(packageDir, "skills", "scoring"), { recursive: true });
    await writeFile(join(packageDir, "plugin.json"), JSON.stringify({
      format: "enjiu-expert-1", bundle: "score-expert", version: "1.0.0", displayName: "企业计分专家",
      agentName: "main", agents: ["main"], skills: [{ id: "scoring", name: "评分", tools: [] }],
    }));
    await writeFile(join(packageDir, "agents", "main.md"), "按评分技能处理。");
    await writeFile(join(packageDir, "skills", "scoring", "SKILL.md"), "调用 calculate_score。");
    writeSkillActions(join(packageDir, "skills", "scoring"), [javascriptScore]);
    const archive = join(root, "expert.tar.gz");
    await tar.c({ cwd: packageDir, gzip: true, file: archive },
      ["plugin.json", "agents/main.md", "skills/scoring/SKILL.md", "skills/scoring/actions.json"]);
    const bytes = await readFile(archive);
    const registry = createExpertMarketRegistry(join(root, "expert-market"));
    const expert = await registry.install(bytes, {
      version: "1.0.0", sha256: createHash("sha256").update(bytes).digest("hex"),
      fingerprint: fingerprintFiles(packageDir), resourceId: "ex_scoring",
    });
    assert.deepEqual(registry.resolve(expert.id).skills[0].actions, [javascriptScore]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("对话草稿验证样例，启用后独立技能和随包技能均可经 DSH 执行", {
  timeout: 160_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-skill-actions-runtime-"));
  const localSkills = createLocalSkills(join(root, "skills"));
  const experts = createExpertService(join(root, "experts"));
  type Call = { name: string; input: Record<string, string> };
  let calls: (Call | undefined)[] = [];
  let lastRequest = "";
  let requests = 0;
  const server = createServer(async (req, res) => {
    lastRequest = "";
    for await (const chunk of req) lastRequest += chunk;
    const request = JSON.parse(lastRequest);
    const step = ++requests;
    const call = calls.shift();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, data: object) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
    emit("message_start", { message: {
      id: "msg-" + step, type: "assistant", role: "assistant", model: request.model,
      content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 },
    } });
    emit("content_block_start", { index: 0, content_block: call
      ? { type: "tool_use", id: "call-" + step, name: call.name, input: {} }
      : { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: call
      ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) }
      : { type: "text_delta", text: "处理完毕" } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: call ? "tool_use" : "end_turn" }, usage: { output_tokens: 10 } });
    emit("message_stop", {});
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseURL = "http://127.0.0.1:" + address.port;
  const engine = createAgentEngine({
    data: root, plugin: resolve("build/tools.mjs"), drafts: experts, localSkills,
    settings: () => ({ model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "" }),
  });
  try {
    const workspace = await engine.workspace(root, "ask");
    async function run(context: ExpertContext, next: Call[]) {
      calls = [...next];
      const session = randomUUID();
      engine.store.db.prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
        .run(session, workspace, "脚本动作测试", context.spec.id);
      const profile = join(root, "dsh", workspace, session, "profiles", "sdk-minimal");
      await mkdir(profile, { recursive: true });
      await writeFile(join(profile, "cordis.patch.yml"), JSON.stringify([{
        id: "llm-deepseek", name: "@deepseek-ai/dsh-llm-deepseek-api-key",
        config: { baseURL },
      }]));
      const id = engine.start({
        workspace, session, agentId: context.spec.id, requestId: randomUUID(), bases: [],
        prompt: "按公司公式评分", mode: "ask", fileAccess: false,
        builderDraftId: context.builder ? context.draftId : undefined,
      }, context);
      await engine.active?.done;
      const snapshot = engine.store.snapshot();
      const finished = snapshot.runs.find((row) => row.id === id);
      assert.equal(finished?.status, "completed", finished?.result ||
        snapshot.events.filter((event) => event.run === id).map((event) => event.type + " " + event.text).join("\n"));
      assert.equal(calls.length, 0);
      return engine.store.snapshot().events.filter((event) => event.run === id);
    }

    for (const standalone of [true, false]) {
      const service = standalone ? localSkills : experts;
      const draft = service.createDraft();
      const builder = {
        spec: builderSpec(standalone), version: "builder", kind: "builder" as const,
        builder: true, draftId: draft.id, draftRevision: draft.revision,
      };
      function patchWith(action: SkillAction): Call {
        const patch: ExpertDraftPatch = {
          name: standalone ? "供应商计分" : "供应商审核专家", description: "按公司固定公式评分",
          instructions: "加载评分技能并运行 calculate_score。", tools: [],
          ...(standalone ? { actions: [action] } : { skills: [{
            id: "scoring", name: "随包计分", instructions: "按输入运行 calculate_score。", actions: [action],
          }] }),
        };
        return { name: "expert_draft_patch", input: {
          baseRevision: String(draft.revision), patch: JSON.stringify(patch),
          assessment: JSON.stringify([{ requirement: "固定公式", status: "supported", detail: "脚本动作 calculate_score", tools: [] }]),
        } };
      }
      const attempts = standalone
        ? [patchWith({ ...javascriptScore, cases: [{ ...score.cases[0], expected: { score: 999 } }] }),
          patchWith({ ...javascriptScore, language: undefined })]
        : [patchWith(javascriptScore)];
      const events = await run(builder, attempts);
      const accepted = service.getDraft(draft.id);
      assert.equal(accepted.revision, draft.revision + 1);
      assert.deepEqual(standalone ? accepted.actions : accepted.skills[0].actions, [javascriptScore]);
      assert.equal(events.filter((event) => event.type === "expert.actions-tested").length, 1);
      if (standalone) assert.match(lastRequest, /未通过/);

      const enabled = service.enableDraft(draft.id, accepted.revision);
      const installed = service.resolveExpert(draft.id, enabled.version);
      const key = standalone ? skillKey(draft.id, enabled.version) : draft.id + "/scoring@" + enabled.version;
      await run({
        spec: { id: standalone ? "general" : draft.id, name: "计分", prompt: accepted.instructions,
          tools: [], limits: { timeoutSeconds: 90, maxToolCalls: 10 } },
        version: enabled.version, kind: "custom", skillDocs: standalone ? undefined : installed.skills,
      }, [
        { name: "load_skill", input: { key } },
        { name: "run_skill_action", input: { key, action: score.id, input: '{"points":100,"lateDays":5}' } },
      ]);
      assert.match(lastRequest, /score[^:]{0,6}:\s*85/);
      assert.match(lastRequest, /javascript/);
      assert.doesNotMatch(lastRequest, /function run\(input\)/);
    }
  } finally {
    await engine.shutdown();
    await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()));
    await rm(root, { recursive: true, force: true });
  }
});
