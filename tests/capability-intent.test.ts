import assert from "node:assert/strict";
import test from "node:test";
import { heuristicCapabilityIntent } from "../apps/desktop/capability-intent";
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
    { action: "normal", confidence: 0.55 },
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

test("同时指向专家和技能且无法判断时要求澄清", () => {
  const intent = heuristicCapabilityIntent("把刚才的专家和技能都保存成可安装的东西");
  assert.equal(intent.action, "clarify");
  assert.ok(intent.question);
});
