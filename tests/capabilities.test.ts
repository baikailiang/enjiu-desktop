import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  builtInExperts,
  defaultSkills,
  resolveTaskTools,
} from "../packages/capabilities";
import { agent } from "../packages/agent-engine/agents";
import { createCapabilityState } from "../apps/desktop/capability-state";
import { Store } from "../packages/agent-engine/store";

const settings = () => ({
  model: "deepseek-v4-flash",
  apiKey: "fixture",
  enterprise: "",
  token: "",
});

test("内置专家与现有 agentId 和工具白名单一致", () => {
  assert.deepEqual(
    builtInExperts.map((expert) => expert.id).sort(),
    ["general", "quote-review", "research", "web"],
  );
  for (const expert of builtInExperts) {
    assert.ok(agent(expert.id).tools.length > 0);
    assert.ok(defaultSkills(expert.id).length > 0);
  }
  assert.equal(agent("quote-review").tools.includes("read_excel"), true);
  assert.equal(defaultSkills("quote-review").includes("word-report"), true);
  assert.equal(defaultSkills("web").includes("web-login"), true);
});

test("本轮技能和连接器真正收窄工具白名单", () => {
  const quote = agent("quote-review").tools;
  const all = resolveTaskTools({
    expertId: "quote-review",
    expertTools: quote,
    skills: defaultSkills("quote-review"),
    connectors: ["enterprise-knowledge"],
    bases: 2,
    hasWorkspace: true,
    fileAccess: true,
    mode: "do",
    enterpriseAvailable: true,
  });
  assert.ok(all.includes("read_excel"));
  assert.ok(all.includes("search_rules"));
  assert.ok(all.includes("create_word_report"));

  const noKnowledge = resolveTaskTools({
    expertId: "quote-review",
    expertTools: quote,
    skills: defaultSkills("quote-review"),
    connectors: [],
    bases: 2,
    hasWorkspace: true,
    fileAccess: true,
    mode: "do",
    enterpriseAvailable: true,
  });
  assert.equal(noKnowledge.some((tool) => ["search_rules", "read_rule", "knowledge_search"].includes(tool)), false);
  assert.ok(noKnowledge.includes("read_excel"));

  const noFiles = resolveTaskTools({
    expertId: "quote-review",
    expertTools: quote,
    skills: defaultSkills("quote-review"),
    connectors: ["enterprise-knowledge"],
    bases: 2,
    hasWorkspace: true,
    fileAccess: false,
    mode: "do",
    enterpriseAvailable: true,
  });
  assert.equal(noFiles.some((tool) => ["read_excel", "read_text", "list_materials"].includes(tool)), false);

  const webTools = resolveTaskTools({
    expertId: "web",
    expertTools: agent("web").tools,
    skills: defaultSkills("web"),
    connectors: ["web-sites"],
    bases: 0,
    hasWorkspace: true,
    fileAccess: false,
    mode: "do",
    enterpriseAvailable: false,
  });
  assert.ok(webTools.includes("web_login"));
  assert.throws(
    () =>
      resolveTaskTools({
        expertId: "web",
        expertTools: agent("web").tools,
        skills: defaultSkills("web"),
        connectors: [],
        bases: 0,
        hasWorkspace: true,
        fileAccess: false,
        mode: "do",
        enterpriseAvailable: false,
      }),
    /没有可执行工具/,
  );
  assert.throws(
    () =>
      resolveTaskTools({
        expertId: "general",
        expertTools: agent("general").tools,
        skills: ["excel-read"],
        connectors: [],
        bases: 0,
        hasWorkspace: true,
        fileAccess: true,
        mode: "do",
        enterpriseAvailable: false,
      }),
    /不适用于该专家/,
  );
});

test("纯问答允许没有任何工具", () => {
  const tools = resolveTaskTools({
    expertId: "general",
    expertTools: agent("general").tools,
    skills: defaultSkills("general"),
    connectors: [],
    bases: 0,
    hasWorkspace: true,
    fileAccess: false,
    mode: "ask",
    enterpriseAvailable: false,
  });
  assert.deepEqual(tools, []);
});

test("聘用状态持久化且旧用户默认可用四个专家", async () => {
  const dir = await mkdtemp(join(tmpdir(), "enjiu-capabilities-"));
  const file = join(dir, "capabilities.json");
  const first = createCapabilityState(file, settings);
  assert.equal(first.catalog().experts.every((expert) => expert.hired), true);
  const after = first.setHired("quote-review", false);
  assert.equal(after.experts.find((expert) => expert.id === "quote-review")?.hired, false);
  const reopened = createCapabilityState(file, settings);
  assert.equal(reopened.isHired("quote-review"), false);
  assert.equal(reopened.catalog().experts.filter((expert) => expert.hired).length, 3);
  reopened.setHired("quote-review", true);
  assert.equal(createCapabilityState(file, settings).isHired("quote-review"), true);
});

test("会话记录模式、问一问空间和本轮能力", () => {
  const store = new Store(":memory:");
  const ask = store.workspace("ask", "ask");
  assert.equal(store.workspaceKind(ask), "ask");
  const run = store.begin({
    requestId: "ask-1",
    workspace: ask,
    mode: "ask",
    agentId: "general",
    skills: defaultSkills("general"),
    connectors: [],
    prompt: "问一个问题",
    bases: [],
  });
  const snapshot = store.snapshot();
  const record = snapshot.runs.find((item) => item.id === run.id);
  assert.equal(record?.mode, "ask");
  assert.deepEqual(record?.skills, defaultSkills("general"));
  assert.deepEqual(store.lastAbilities(run.session)?.connectors, []);
  assert.equal(snapshot.workspaces.find((item) => item.id === ask)?.kind, "ask");
  store.db.close();
});

test("聘用状态写入失败时回滚内存并保留上一次成功状态", async () => {
  const root = await mkdtemp(join(tmpdir(), "enjiu-capability-failure-"));
  const file = join(root, "capabilities.json");
  await mkdir(file);
  const state = createCapabilityState(file, settings);
  assert.throws(() => state.setHired("general", false));
  assert.equal(
    state.catalog().experts.find((expert) => expert.id === "general")?.hired,
    true,
  );
});
