import assert from "node:assert/strict";
import test from "node:test";
import { classifyCapabilityIntent, heuristicCapabilityIntent } from "../apps/desktop/capability-intent";
import { connectorDraftFromMessage } from "../apps/desktop/local-connector-draft";
import type { CapabilityIntentDraft } from "../packages/contracts";

const expertDraft: CapabilityIntentDraft = {
  id: "custom-12345678",
  kind: "expert",
  name: "会议纪要验收专家",
  description: "按规则整理会议纪要",
  instructions: "整理已决定事项、待办、负责人和截止日期。",
  enabled: false,
};
const skillDraft: CapabilityIntentDraft = {
  id: "skill-12345678",
  kind: "skill",
  name: "审核规则",
  description: "审核采购报价",
  instructions: "按规则审核报价。",
  enabled: false,
};

test("入口不锁死意图：创建专家入口里的 Word 请求仍是普通任务", () => {
  assert.deepEqual(
    heuristicCapabilityIntent("给会议纪要专家写一份 Word 使用说明"),
    { action: "normal", confidence: 0.55, delivery: { mode: "auto" } },
  );
});

test("明确说保存成技能时创建技能草稿", () => {
  assert.equal(
    heuristicCapabilityIntent("把这套审核规则保存成可独立安装的技能").action,
    "create",
  );
  assert.equal(
    heuristicCapabilityIntent("把这套审核规则保存成可独立安装的技能").kind,
    "skill",
  );
});

test("草稿里的普通任务不会继续改草稿", () => {
  assert.equal(
    heuristicCapabilityIntent("帮我把这段会议记录整理成 Word", expertDraft).action,
    "normal",
  );
});

test("草稿里明确改字段才继续草稿", () => {
  assert.equal(
    heuristicCapabilityIntent("把名称改为会议纪要验收专家", expertDraft).action,
    "continue",
  );
});

test("试运行和启用走草稿操作", () => {
  assert.equal(heuristicCapabilityIntent("用刚才那份表试一下", expertDraft).action, "trial");
  assert.equal(heuristicCapabilityIntent("这个版本可以启用了", expertDraft).action, "enable");
});

test("连接器创建与咨询分开", () => {
  assert.equal(
    heuristicCapabilityIntent("把这个测试 MCP 地址加成连接器", skillDraft).action,
    "create",
  );
  assert.equal(
    heuristicCapabilityIntent("把这个测试 MCP 地址加成连接器", skillDraft).kind,
    "connector",
  );
  assert.equal(heuristicCapabilityIntent("怎么创建连接器").action, "normal");
  assert.equal(heuristicCapabilityIntent("用已安装的采购连接器查报价").action, "normal");
});

test("连接器草稿只采用消息里的地址，地址不发送给意图模型", async context => {
  const url = "https://my-company.invalid/mcp";
  const message = "帮我创建一个采购系统连接器，地址是 " + url + "，平时查询采购订单。";
  const model = context.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    assert.doesNotMatch(String(init.body), /my-company\.invalid/);
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      action: "create", kind: "connector", connectorName: "采购系统", connectorPurpose: "查询采购订单",
    }) } }] });
  });
  const intent = await classifyCapabilityIntent({ message, settings: {
    provider: "custom", model: "fixture", apiKey: "fixture", enterprise: "", token: "",
    providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1/v1" } },
  } });
  assert.equal(model.mock.callCount(), 1);
  assert.deepEqual(connectorDraftFromMessage(message, intent), {
    displayName: "采购系统", description: "查询采购订单", mcpUrl: url, authType: "none", apiKeyHeader: "Authorization",
  });
  assert.equal(connectorDraftFromMessage("帮我创建一个连接器").displayName, "");
  assert.equal(connectorDraftFromMessage(message + "，另一个是 https://second.invalid/mcp").mcpUrl, "");
});

test("同时指向专家和技能且无法判断时要求澄清", () => {
  for (const message of [
    "把刚才的专家和技能都保存成可安装的东西",
    "帮我创建一个采购专家或采购技能，我还没决定建哪一种",
    "创建一个采购专家，再创建一个采购技能。",
  ]) {
    const intent = heuristicCapabilityIntent(message);
    assert.equal(intent.action, "clarify", message);
    assert.ok(intent.question);
  }
});

test("明确的创建目标优先于配置说明，且不依赖模型分类", async (context) => {
  const message = "帮我创建一个「QA 会议纪要专家」。简介为「从粘贴的记录提取已决定事项与行动项」。分类为「办公」。典型输入是用户直接粘贴的会议记录，交付物是 Markdown 待办清单，验收规则为负责人或截止日缺失时写「待确认」，禁止补造。工作步骤为先列已决定事项，再列待办、负责人、截止日。示例要求写入「整理以下会议记录，列出决定与待办」。只处理对话里的文字，无需文件、连接器和附加技能。";
  const fetch = context.mock.method(globalThis, "fetch", async () => new Response());
  for (const apiKey of ["", "test-model-key"]) {
    const settings = { apiKey, model: "test", enterprise: "", token: "" };
    for (const prompt of [message, "创建一个采购专家，引用已安装的交期核对技能，并使用 GitHub 连接器。"]) {
      const intent = await classifyCapabilityIntent({ message: prompt, settings });
      assert.equal(intent.action, "create");
      assert.equal(intent.kind, "expert");
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("创建关于专家的文档仍是普通任务", () => {
  for (const message of [
    "帮我创建一个「会议纪要验收专家」的配置说明，保存为 Word。",
    "请生成一份报告，主题是会议纪要专家。",
  ]) {
    assert.equal(heuristicCapabilityIntent(message).action, "normal", message);
  }
});
