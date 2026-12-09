import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import type { Start } from "../packages/contracts";
import { createAgentEngine } from "../packages/agent-engine";
import { Store } from "../packages/agent-engine/store";

const settings = { model: "fixture", apiKey: "fixture", enterprise: "", token: "" };
const expert = {
  version: "",
  kind: "builtin" as const,
  spec: {
    id: "",
    name: "待处理验收",
    prompt: "",
    tools: ["preview_file_operations", "apply_file_operations"],
    limits: { timeoutSeconds: 60, maxToolCalls: 20 },
  },
};

async function fixture(timeouts?: { approval?: number; question?: number }) {
  const root = await mkdtemp(join(tmpdir(), "steplume-pending-"));
  await mkdir(join(root, "data"), { recursive: true });
  const work = join(root, "work");
  await mkdir(work, { recursive: true });
  let limit = 4;
  const engine = createAgentEngine({
    data: join(root, "data"),
    plugin: "",
    settings: () => settings,
    concurrency: () => limit,
    interactionTimeouts: timeouts,
    workTools: {
      owner: () => "fixture",
      artifact: async () => { throw Error("未使用"); },
      search: async () => [],
      reference: async () => { throw Error("未使用"); },
      draftSchedule: async () => { throw Error("未使用"); },
      networkHost: () => undefined,
    },
  });
  const workspace = await engine.workspace(work);
  const request = (prompt: string, session?: string): Start => ({
    workspace, prompt, requestId: randomUUID(), mode: "do", bases: [], session,
  });
  const hang = (_id: string, signal: AbortSignal) =>
    new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  const runOf = (id: string) => engine.store.snapshot(false).runs.find(item => item.id === id)!;
  const waitFor = async (check: () => boolean, label: string) => {
    for (let attempt = 0; attempt < 300; attempt++) {
      if (check()) return;
      await delay(10);
    }
    throw Error("等待超时：" + label);
  };
  const sessionOf = (id: string) => String(engine.store.db.prepare("SELECT session FROM runs WHERE id=?").get(id)?.session);
  const start = (input: Start, prepare = hang, recoverBatch?: string) =>
    engine.start(input, expert, { request: input, prepare, recoverBatch });
  const close = async () => {
    await engine.shutdown();
    await rm(root, { recursive: true, force: true });
  };
  return {
    root, work, engine, request, start, runOf, sessionOf, waitFor, close,
    setLimit: (value: number) => { limit = value; engine.dispatch(); },
    items: (session: string) => engine.pendingItems.list([session]),
  };
}

test("追问登记为待处理：长等待释放并发名额，回复后按队列恢复", { timeout: 30_000 }, async () => {
  const f = await fixture({ question: 6000 });
  try {
    f.setLimit(1);
    const a = f.request("任务 A");
    const first = f.start(a);
    const sessionA = f.sessionOf(first);
    await f.waitFor(() => f.runOf(first).status === "preparing", "任务 A 准备");

    const active = f.engine.active!;
    const asked = f.engine["ask"](active, "输出哪种格式？\n\n可选 Excel 或 CSV", "question");
    const item = f.items(sessionA)[0];
    assert.ok(item, "应登记待处理事项");
    assert.equal(item.kind, "question");
    assert.equal(item.state, "waiting");
    assert.equal(item.recover, "supplement");
    assert.equal(item.session, sessionA);
    assert.equal(item.run, first);
    assert.ok(item.expiresAt - item.createdAt >= 5000, "追问默认等待更长时间");
    // 仅查看卡片不结算。
    assert.equal(f.items(sessionA)[0].state, "waiting");

    const b = f.request("任务 B");
    const second = f.start(b);
    await f.waitFor(() => f.runOf(second).status === "preparing", "任务 B 开始执行");
    assert.equal(f.runOf(second).status, "preparing", "等待回复的任务应释放并发名额");

    f.engine.answer(first, item.id, "text:Excel");
    await f.waitFor(() => f.runOf(first).status === "queued", "任务 A 等待名额");
    assert.ok(f.engine.store.snapshot().events.some(event =>
      event.run === first && event.type === "task.resume-waiting" && event.text === "已收到回复，等待继续执行"));
    assert.equal(f.engine.pendingItems.get(item.id)?.state, "answered");

    await f.engine.cancel(second);
    await asked;
    await f.waitFor(() => f.runOf(first).status === "running", "任务 A 接续执行");
    await f.engine.cancel(first);
    assert.equal(f.runOf(first).status, "cancelled");
  } finally {
    await f.close();
  }
});

test("审批沿用较短时限，超时后保留记录并只结算一次", { timeout: 30_000 }, async () => {
  const f = await fixture({ approval: 40, question: 40 });
  try {
    const a = f.request("任务 A");
    const run = f.start(a);
    const session = f.sessionOf(run);
    await f.waitFor(() => f.runOf(run).status === "preparing", "任务准备");
    const active = f.engine.active!;
    const asked = f.engine["ask"](active, "执行以下操作？\n\n目录 " + f.work, "approval", "call-1", "");
    const item = f.items(session)[0];
    assert.equal(item.kind, "approval");
    assert.equal(item.expiresAt - item.createdAt, 40, "审批沿用现有 110 秒的配置项");
    assert.equal(await asked, "");
    const timedOut = f.items(session)[0];
    assert.equal(timedOut.state, "timed-out");
    assert.ok(f.engine.store.snapshot().events.some(event =>
      event.run === run && event.type === "interaction.closed" && event.ref === item.id && event.text === "审批已超时"));
    // 超时之后仍然可以定位这条记录，但回答入口已经失效。
    assert.ok(f.engine.pendingItems.get(item.id));
    assert.throws(() => f.engine.answer(run, item.id, "allow"), /交互已过期/);
    assert.equal(f.items(session)[0].state, "timed-out", "超时结果不被回复覆盖");
    await f.engine.cancel(run);
  } finally {
    await f.close();
  }
});

test("批量文件审批超时后从原批次重新预览，再次确认后只执行一次", { timeout: 30_000 }, async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.work, "报价.txt"), "交期 18 天");
    const input = f.request("整理文件");
    const run = f.start(input);
    const session = f.sessionOf(run);
    await f.waitFor(() => f.runOf(run).status === "preparing", "任务准备");
    const call = (id: string, name: string, args: Record<string, unknown>) =>
      f.engine["tool"](f.engine.active!, input, settings, id, name, args);
    const preview = JSON.parse(await call("preview", "preview_file_operations", {
      operations: JSON.stringify([{ kind: "mkdir", to: "整理" }, { kind: "move", from: "报价.txt", to: "整理/报价.txt" }]),
    })) as { batchId: string };
    assert.ok(preview.batchId);
    await f.engine.cancel(run);

    // 模拟原审批超时留下的记录。
    const pending = f.engine.pendingItems.register({
      interactionId: randomUUID(), run, session, kind: "approval",
      title: "整理文件", prompt: "执行以下操作？", expiresAt: Date.now() - 1000,
      batchId: preview.batchId,
    });
    f.engine.pendingItems.settle(pending.id, "timed-out", "审批已超时");
    const expired = f.engine.pendingItems.get(pending.id)!;
    assert.equal(expired.recover, "repreview");

    assert.ok(f.engine.pendingItems.claim(pending.id), "第一次继续应占住记录");
    assert.equal(f.engine.pendingItems.claim(pending.id), false, "重复点击不会再开一轮");
    f.engine.pendingItems.releaseClaim(pending.id, "timed-out", "重新预览未启动");
    assert.equal(f.engine.pendingItems.get(pending.id)?.state, "timed-out");

    const recovery = f.start(f.request("重新预览并确认此前审批已超时的批量文件操作。", session), undefined, preview.batchId);
    const timer = setInterval(() => {
      const open = f.engine.store.snapshot().events.find(event =>
        event.run === recovery && event.type === "interaction.approval" &&
        !f.engine.store.snapshot().events.some(closed =>
          closed.ref === event.ref && closed.type === "interaction.closed"));
      const item = f.engine.pendingItems.forRun(recovery).find(entry => entry.state === "waiting");
      if (open && item) f.engine.answer(recovery, item.id, "allow");
    }, 20);
    try {
      const opened = f.engine.store.snapshot().events.filter(event => event.type === "file.batch-preview");
      for (let i = 0; i < 300; i++) {
        const status = f.runOf(recovery).status;
        if (!["preparing", "running", "waiting"].includes(status)) break;
        await delay(20);
      }
    } finally {
      clearInterval(timer);
    }
    assert.equal(f.runOf(recovery).status, "completed", f.runOf(recovery).result);
    assert.equal(await readFile(join(f.work, "整理/报价.txt"), "utf8"), "交期 18 天");
    const previews = f.engine.store.snapshot().events.filter(event => event.type === "file.batch-preview");
    assert.ok(previews.length >= 2, "新一轮需要新的预览编号");
    assert.notEqual(previews.at(-1)!.ref ?? previews.at(-1)!.text, preview.batchId);
    const applied = f.engine.store.snapshot().events.filter(event => event.type === "file.batch-result");
    assert.equal(applied.length, 1, "写入只发生一次");
    // 重新预览使用的原记录仍保留，真实入口会在发起前原子占住它。
    assert.equal(f.engine.pendingItems.get(pending.id)?.state, "timed-out");
  } finally {
    await f.close();
  }
});

test("重启后未结算的待处理事项显示为执行已中断", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const session = "session-restart";
  try {
    f.engine.store.db.prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
      .run(session, f.engine.store.snapshot(false).workspaces[0]?.id ?? "", "中断验收", "");
    const input = f.request("任务 A", session);
    const run = f.start(input);
    await f.waitFor(() => f.runOf(run).status === "preparing", "任务准备");
    const item = f.engine.pendingItems.register({
      interactionId: randomUUID(), run, session, kind: "question",
      title: "中断验收", prompt: "还需要哪些信息？", expiresAt: Date.now() + 60_000,
    });
    await f.engine.shutdown();
    const reopened = createAgentEngine({ data: join(f.root, "data"), plugin: "", settings: () => settings });
    try {
      const restored = reopened.pendingItems.get(item.id);
      assert.equal(restored?.state, "interrupted");
      assert.equal(restored?.result, "执行已中断");
      assert.equal(restored?.recover, "supplement");
      assert.ok(reopened.pendingItems.list([session]).some(entry => entry.id === item.id));
    } finally {
      await reopened.shutdown();
    }
    const store = new Store(join(f.root, "data", "desktop.sqlite"));
    store.db.close();
  } finally {
    await rm(f.root, { recursive: true, force: true }).catch(() => undefined);
  }
});
