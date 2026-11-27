import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryState } from "../apps/desktop/memory-state";
import { memoryPrompt } from "../packages/agent-engine/memory";

test("长期记忆默认关闭，可添加、启停、删除并持久化", async () => {
  const root = await mkdtemp(join(tmpdir(), "enjiu-memory-"));
  const file = join(root, "memory.json");
  const memory = createMemoryState(file);
  assert.deepEqual(memory.get(), { enabled: false, items: [] });
  const added = memory.add("交付物默认导出 Word");
  assert.equal(added.items.length, 1);
  assert.equal(added.enabled, false);
  const enabled = memory.setEnabled(true);
  assert.equal(enabled.enabled, true);
  assert.equal(memoryPrompt(enabled).includes("交付物默认导出 Word"), true);

  const reopened = createMemoryState(file);
  assert.equal(reopened.get().enabled, true);
  assert.equal(reopened.get().items.length, 1);
  const removed = reopened.remove(added.items[0].id);
  assert.equal(removed.items.length, 0);
  assert.equal(createMemoryState(file).get().items.length, 0);
});

test("长期记忆拒绝空内容和超长内容", async () => {
  const root = await mkdtemp(join(tmpdir(), "enjiu-memory-"));
  const memory = createMemoryState(join(root, "memory.json"));
  await assert.rejects(async () => memory.add("   "), /请先写一条/);
  await assert.rejects(async () => memory.add("x".repeat(201)), /最多 200 字/);
});

test("关闭记忆时不向任务注入提示", () => {
  assert.equal(memoryPrompt({ enabled: false, items: [] }), "");
  assert.equal(
    memoryPrompt({
      enabled: false,
      items: [{ id: "1", text: "不要注入", createdAt: "2026-11-26", source: "手动添加" }],
    }),
    "",
  );
  assert.equal(
    memoryPrompt({
      enabled: true,
      items: [{ id: "1", text: "默认导出 Word", createdAt: "2026-11-26", source: "手动添加" }],
    }).includes("默认导出 Word"),
    true,
  );
});
