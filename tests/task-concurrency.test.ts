import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defaultTaskConcurrency, type Start } from "../packages/contracts";
import { createAgentEngine, type ScheduledExecution } from "../packages/agent-engine";
import { Store } from "../packages/agent-engine/store";

const expert = {
  version: "fixture",
  kind: "builtin" as const,
  spec: {
    id: "",
    name: "并发验收",
    prompt: "",
    tools: [],
    limits: { timeoutSeconds: 30, maxToolCalls: 5 },
  },
};

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "steplume-concurrency-"));
  let limit = defaultTaskConcurrency;
  const engine = createAgentEngine({
    data: root,
    plugin: "",
    settings: () => ({ model: "fixture", apiKey: "fixture", enterprise: "", token: "" }),
    concurrency: () => limit,
  });
  const workspace = await engine.workspace(root, "ask");
  const request = (prompt: string): Start => ({ workspace, prompt, requestId: randomUUID(), bases: [], mode: "ask" });
  const runs = () => engine.store.snapshot(false).runs;
  const run = (id: string) => runs().find(item => item.id === id)!;
  const reservations: string[] = [];
  const prepare = (id: string, signal: AbortSignal) => {
    reservations.push(id);
    return new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
  const submit = (input: Start) => engine.start(input, expert, { request: input, prepare });
  const submitScheduled = (input: Start) => {
    const scheduled: ScheduledExecution = { owner: "fixture", intensity: "standard" };
    return engine.start(input, expert, { scheduled, prepare });
  };
  const close = async () => {
    await engine.shutdown();
    await rm(root, { recursive: true, force: true });
  };
  return { root, engine, request, run, reservations, submit, submitScheduled, close, setLimit: (value: number) => {
    limit = value;
    engine.dispatch();
  } };
}

test("默认四并发，排队按提交顺序，幂等、停止和取消按任务隔离", async () => {
  const f = await fixture();
  try {
    const a = f.request("A");
    const [first, second, third] = [a, f.request("B"), f.request("C")].map(f.submit);
    const fourth = f.submitScheduled(f.request("定时任务 D"));
    const [fifth, sixth] = ["E", "F"].map(f.request).map(f.submit);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.reservations, [first, second, third, fourth]);
    assert.equal(f.run(fifth).status, "queued");
    assert.equal(f.submit(a), first);
    assert.throws(() => f.submit({ ...a, prompt: "其他内容" }), /请求编号冲突/);
    assert.throws(() => f.submit({ ...f.request("同一会话下一轮"), session: f.run(first).session }), /此会话已有任务/);
    assert.throws(() => f.submitScheduled(f.request("另一个定时任务")), /执行位置已满/);

    f.setLimit(3);
    await f.engine.cancel(first);
    assert.equal(f.run(second).status, "preparing");
    assert.equal(f.run(fifth).status, "queued");
    f.setLimit(4);
    assert.equal(f.run(fifth).status, "preparing");
    assert.equal(f.run(sixth).status, "queued");
    await f.engine.cancel(sixth);
    assert.equal(f.run(sixth).status, "cancelled");
    assert.deepEqual(f.reservations, [first, second, third, fourth, fifth]);
  } finally {
    await f.close();
  }
});

test("停止时等待每轮资源回收，重启后保留排队和运行任务的原始输入", async () => {
  const f = await fixture();
  try {
    f.setLimit(1);
    const cleanup = Promise.withResolvers<void>();
    const preparing = Promise.withResolvers<{ close: () => Promise<void> }>();
    const first = f.engine.start(f.request("先执行"), expert, { prepare: () => preparing.promise });
    const next = f.submit(f.request("自动接上"));
    const pending = f.submit(f.request("重新打开后重试"));

    const stop = f.engine.cancel(first);
    preparing.resolve({ close: () => cleanup.promise });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.run(first).status, "cancelling");
    assert.equal(f.run(next).status, "queued");
    cleanup.resolve();
    await stop;
    assert.equal(f.run(next).status, "preparing");

    await f.engine.shutdown();
    const restored = new Store(join(f.root, "desktop.sqlite"));
    try {
      const runs = restored.snapshot(false).runs;
      assert.equal(runs.find(run => run.id === first)?.status, "cancelled");
      assert.equal(runs.find(run => run.id === next)?.status, "interrupted");
      assert.equal(runs.find(run => run.id === pending)?.status, "interrupted");
      assert.equal(runs.find(run => run.id === pending)?.prompt, "重新打开后重试");
    } finally {
      restored.db.close();
    }
  } finally {
    await f.close();
  }
});
