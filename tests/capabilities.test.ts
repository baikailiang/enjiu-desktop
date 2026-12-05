import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveTaskTools } from "../packages/capabilities";
import { createExpertService } from "../packages/custom-experts";
import { createCapabilityState } from "../apps/desktop/capability-state";
import { Store } from "../packages/agent-engine/store";

const settings = () => ({
  model: "deepseek-v4-flash",
  apiKey: "fixture",
  enterprise: "",
  token: "",
});

async function customExpert(root: string) {
  const service = createExpertService(join(root, "experts"));
  const draft = service.createDraft({
    patch: {
      name: "测试专家",
      description: "只读取材料并生成报告",
      instructions: "读取本轮材料并写出结论。",
      tools: ["list_materials", "read_text", "read_excel", "create_word_report"],
    },
    resources: [],
  });
  service.enableDraft(draft.id, draft.revision);
  return { service, id: draft.id };
}

test("技能不再裁剪全局工具", () => {
  const expertTools = [
    "list_materials",
    "read_text",
    "read_excel",
    "search_rules",
    "read_rule",
    "create_word_report",
  ];
  const options = {
    expertId: "custom-12345678",
    expertTools,
    connectors: [],
    bases: 0,
    hasWorkspace: true,
    fileAccess: true,
    mode: "do" as const,
    enterpriseAvailable: false,
    custom: true,
  };
  const all = resolveTaskTools(options);
  const withSkill = resolveTaskTools({
    ...options,
    skills: ["quote-audit"],
    packageSkills: { "quote-audit": ["read_excel", "create_word_report"] },
  });
  assert.deepEqual([...all].sort(), [...withSkill].sort());
  assert.ok(["list_materials", "read_text", "read_excel", "create_word_report"].every((tool) => all.includes(tool)));
});

test("专家 tools 只是建议，不再限制全局工具", () => {
  const options = {
    connectors: [],
    bases: 0,
    hasWorkspace: true,
    fileAccess: true,
    mode: "do" as const,
    enterpriseAvailable: false,
  };
  const withoutTools = resolveTaskTools({ ...options, expertTools: [] });
  const withTools = resolveTaskTools({ ...options, expertTools: ["read_text"] });
  assert.deepEqual(withoutTools.sort(), withTools.sort());
  assert.ok(withoutTools.includes("list_materials"));
  assert.ok(withoutTools.includes("create_report"));
});

test("连接器、资料目录和工作模式仍收窄工具", () => {
  const expertTools = [
    "list_materials",
    "read_text",
    "read_excel",
    "knowledge_search",
    "search_rules",
    "read_rule",
  ];
  const noKnowledge = resolveTaskTools({
    expertId: "custom-12345678",
    expertTools,
    connectors: [],
    bases: 2,
    hasWorkspace: true,
    fileAccess: true,
    mode: "do",
    enterpriseAvailable: true,
    custom: true,
  });
  assert.equal(
    noKnowledge.some((tool) => ["knowledge_search", "search_rules", "read_rule"].includes(tool)),
    false,
  );
  assert.ok(noKnowledge.includes("read_excel"));

  const noFiles = resolveTaskTools({
    expertId: "custom-12345678",
    expertTools,
    connectors: ["enterprise-knowledge"],
    bases: 2,
    hasWorkspace: true,
    fileAccess: false,
    mode: "do",
    enterpriseAvailable: true,
    custom: true,
  });
  assert.equal(
    noFiles.some((tool) => ["read_excel", "read_text", "list_materials"].includes(tool)),
    false,
  );

});

test("纯问答允许没有任何工具", () => {
  const tools = resolveTaskTools({
    expertId: "custom-12345678",
    expertTools: ["list_materials", "read_text"],
    connectors: [],
    bases: 0,
    hasWorkspace: true,
    fileAccess: false,
    mode: "ask",
    enterpriseAvailable: false,
    custom: true,
  });
  assert.deepEqual(tools, ["web_fetch"]);
});

test("聘用状态只针对自建/市场专家持久化", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-capabilities-"));
  const file = join(root, "capabilities.json");
  const { service, id } = await customExpert(root);
  const first = createCapabilityState(file, settings);
  assert.deepEqual(first.catalog().experts, []);

  const state = createCapabilityState(file, settings, service);
  assert.equal(state.catalog().experts[0]?.hired, false);
  const after = state.setHired(id, true);
  assert.equal(after.experts.find((expert) => expert.id === id)?.hired, true);
  assert.equal(createCapabilityState(file, settings, service).isHired(id), true);
  state.setHired(id, false);
  assert.equal(createCapabilityState(file, settings, service).isHired(id), false);
});

test("会话记录模式、问一问空间和本轮能力", () => {
  const store = new Store(":memory:");
  const ask = store.workspace("ask", "ask");
  assert.equal(store.workspaceKind(ask), "ask");
  const run = store.begin({
    requestId: "ask-1",
    workspace: ask,
    mode: "ask",
    agentId: "custom-12345678",
    skills: [],
    connectors: [],
    prompt: "问一个问题",
    bases: [],
  });
  const snapshot = store.snapshot();
  const record = snapshot.runs.find((item) => item.id === run.id);
  assert.equal(record?.mode, "ask");
  assert.deepEqual(record?.skills, []);
  assert.deepEqual(store.lastAbilities(run.session)?.connectors, []);
  assert.equal(snapshot.workspaces.find((item) => item.id === ask)?.kind, "ask");
  store.db.close();
});

test("聘用状态写入失败时回滚内存并保留上一次成功状态", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-capability-failure-"));
  const file = join(root, "capabilities.json");
  const { service, id } = await customExpert(root);
  await mkdir(file);
  const state = createCapabilityState(file, settings, service);
  assert.throws(() => state.setHired(id, true));
  assert.equal(state.isHired(id), false);
});