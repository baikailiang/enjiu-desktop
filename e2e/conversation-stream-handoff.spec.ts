import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, type Page } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { Store } from "../packages/agent-engine/store";

const words = ["你好！", "很高兴见到你。", "今天有什么可以帮你的吗？"];
const fullReply = words.join("");

type TraceFrame = {
  t: number;
  live: boolean;
  final: boolean;
  mode: string;
  y: number;
  h: number;
  count: number;
  text: string;
};

type TraceResult = {
  blank: number;
  duplicate: number;
  regression: number;
  moved: boolean;
  finalOK: boolean;
  frames: TraceFrame[];
};

function inspectTrace(frames: TraceFrame[], expected: string, mode: string): TraceResult {
  const firstIndex = frames.findIndex((frame) => Boolean(frame.text));
  if (firstIndex < 0) throw Error("未采到可见正文");
  const first = frames[firstIndex];
  if (!first.live) throw Error("未采到流式正文阶段");
  if (first.mode !== mode) throw Error("运行模式不匹配：" + first.mode);
  const relevant = frames.slice(firstIndex);
  if (!relevant.some((frame) => frame.final)) throw Error("未采到正式终稿阶段");
  const blank = relevant.filter((frame) => !frame.text).length;
  const duplicate = relevant.filter((frame) => frame.count > 1).length;
  const regression = relevant.filter((frame, index) => index > 0 && !frame.text.startsWith(relevant[index - 1].text)).length;
  const moved = relevant.some((frame) => frame.text &&
    (Math.abs(frame.y - first.y) > 1 || Math.abs(frame.h - first.h) > 1));
  const finalOK = relevant.at(-1)!.final && relevant.at(-1)!.text === expected;
  return { blank, duplicate, regression, moved, finalOK, frames: relevant };
}

function installSampler(page: Page, baseline?: number) {
  return page.evaluate((base) => {
    const state = { frames: [] as TraceFrame[], active: true, baseline: base ?? document.querySelectorAll(".turn[data-run-id]").length };
    Reflect.set(window, "__replyTrace", state);
    const sample = () => {
      if (!state.active) return;
      const turns = document.querySelectorAll<HTMLElement>(".turn[data-run-id]");
      if (turns.length > state.baseline) {
        const turn = turns[turns.length - 1];
        const wrap = turn.querySelector<HTMLElement>(".reply-wrap");
        const prose = [...(wrap?.querySelectorAll<HTMLElement>(".task-prose") ?? [])]
          .filter((node) => node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && node.innerText.trim());
        state.frames.push({
          t: performance.now(),
          live: Boolean(wrap?.querySelector("[data-live-answer] .task-prose")),
          final: Boolean(wrap?.querySelector(".turn-result .task-prose")),
          mode: turn.dataset.runMode ?? "",
          y: prose[0]?.getBoundingClientRect().top ?? -1,
          h: wrap?.getBoundingClientRect().height ?? -1,
          count: prose.length,
          text: prose.map((node) => node.innerText).join(""),
        });
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, baseline);
}

function takeTrace(page: Page) {
  return page.evaluate(() => {
    const state = Reflect.get(window, "__replyTrace") as { frames: TraceFrame[]; active: boolean } | undefined;
    if (state) state.active = false;
    Reflect.deleteProperty(window, "__replyTrace");
    return state?.frames ?? [];
  });
}

async function waitFinal(page: Page, baseline: number, expected: string) {
  await expect.poll(() => page.evaluate(({ base, text }) => {
    const turns = document.querySelectorAll<HTMLElement>(".turn[data-run-id]");
    if (turns.length <= base) return "";
    const last = turns[turns.length - 1];
    return last.querySelector(".turn-result .task-prose")?.textContent?.trim() === text;
  }, { base: baseline, text: expected }), { timeout: 90_000 }).toBe(true);
  await page.waitForTimeout(120);
}

test("聊天和任务首轮及继续发送：完整回复与快速结束时逐帧连续且位置稳定", async () => {
  test.setTimeout(180_000);
  const plans: Array<{ lastDelay: number }> = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (!raw) return res.writeHead(404).end();
    const input = JSON.parse(raw);
    if (!input.stream) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ action: "normal", confidence: 1 }) } }] }));
    }
    const plan = plans.shift() ?? { lastDelay: 170 };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const head = { id: randomUUID(), object: "chat.completion.chunk", created: 1, model: input.model };
    const send = (delta: object, finish_reason: string | null = null) =>
      res.write("data: " + JSON.stringify({ ...head, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
    await delay(180);
    for (const [index, content] of words.entries()) {
      send(index === 0 ? { role: "assistant", content } : { content });
      await delay(index === words.length - 1 ? plan.lastDelay : 170);
    }
    send({}, "stop");
    res.end("data: [DONE]\n\n");
  });
  const root = await mkdtemp(join(tmpdir(), "steplume-stream-handoff-"));
  const profile = join(root, "profile");
  await mkdir(profile, { recursive: true });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw Error("测试模型服务未启动");
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1440, 900]);
    await page.evaluate((port) => window.desk.configure({
      provider: "custom", model: "fixture-handoff", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1:" + port + "/v1" } },
    }), address.port);

    const cases: Array<{ name: string; mode: "ask" | "do"; followUp: boolean; lastDelay: number }> = [
      { name: "任务首轮完整回复", mode: "do", followUp: false, lastDelay: 170 },
      { name: "任务同会话快速继续", mode: "do", followUp: true, lastDelay: 8 },
      { name: "聊天首轮快速回复", mode: "ask", followUp: false, lastDelay: 8 },
      { name: "聊天同会话完整继续", mode: "ask", followUp: true, lastDelay: 170 },
    ];
    const results: Record<string, unknown> = {};
    for (const item of cases) {
      let composer;
      if (item.followUp) {
        composer = page.locator(".session .task-composer");
        await composer.waitFor();
      } else {
        await page.getByRole("button", { name: item.mode === "ask" ? "新建聊天" : "新建任务", exact: true }).click();
        composer = page.locator(".entry .task-composer");
        await composer.waitFor();
      }
      const editor = composer.getByRole("textbox");
      await editor.fill("你好");
      const baseline = await page.locator(".turn[data-run-id]").count();
      await installSampler(page, baseline);
      plans.push({ lastDelay: item.lastDelay });
      await composer.getByRole("button", { name: item.mode === "ask" ? "提问" : "开始工作", exact: true }).click();
      await waitFinal(page, baseline, fullReply);
      const frames = await takeTrace(page);
      const result = inspectTrace(frames, fullReply, item.mode);
      results[item.name] = {
        blank: result.blank,
        duplicate: result.duplicate,
        regression: result.regression,
        moved: result.moved,
        finalOK: result.finalOK,
        frames: result.frames.length,
      };
      expect(result).toMatchObject({ blank: 0, duplicate: 0, regression: 0, moved: false, finalOK: true });
    }
    console.log("stream-handoff-real", JSON.stringify(results));
  } finally {
    server.close();
    server.closeAllConnections();
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("正文事件与快照按 0/300/1000ms 延迟交接，事件先到、快照先到和重复通知均不中断", async () => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-stream-sync-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  await mkdir(ask, { recursive: true });
  const database = join(profile, "desktop.sqlite");
  const pre = new Store(database);
  const anchorSession = pre.createSession(pre.workspace(ask, "ask"), "owner-anchor");
  pre.db.close();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    const store = new Store(database);
    const workspace = store.workspace(ask, "ask");
    const owner = store.connectorOwner(anchorSession);
    if (!owner) throw Error("测试账号未绑定会话归属");
    const makeRun = (title: string, mode: "ask" | "do") => {
      const session = store.createSession(workspace, title, "", owner);
      const run = store.begin({ workspace, session, prompt: "你好", requestId: randomUUID(), bases: [], mode }, owner);
      return { title, mode, session, runId: run.id };
    };
    const eventFirst = [
      { ...makeRun("事件先到 0ms", "ask"), syncDelay: 0, duplicate: false },
      { ...makeRun("事件先到 300ms", "do"), syncDelay: 300, duplicate: true },
      { ...makeRun("事件先到 1000ms", "ask"), syncDelay: 1000, duplicate: false },
    ];
    const snapshotFirst = { ...makeRun("快照先到 300ms", "do"), syncDelay: 300 };
    store.db.prepare("DELETE FROM connector_session_owners WHERE session=?").run(anchorSession);
    store.db.prepare("DELETE FROM sessions WHERE id=?").run(anchorSession);
    store.db.close();
    await page.reload();
    await page.locator(".app-body").waitFor();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1440, 900]);
    const open = async (title: string, runId: string) => {
      await page.locator(".recent-list").getByRole("button", { name: title, exact: true }).click();
      await page.locator(`.session .turn[data-run-id="${runId}"]`).waitFor();
    };
    const sendLive = (update: object) => app!.evaluate(({ BrowserWindow }, payload) => {
      BrowserWindow.getAllWindows()[0].webContents.send("task:live-text", payload);
    }, update);
    const refresh = () => app!.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send("changed");
    });
    const insertEvent = (runId: string, type: string, text: string) => {
      const db = new DatabaseSync(database);
      try {
        const info = db.prepare("INSERT INTO events(run,type,text,ref,at) VALUES (?,?,?,?,?)")
          .run(runId, type, text, "", Date.now());
        return Number(info.lastInsertRowid);
      } finally { db.close(); }
    };
    const completeRun = async (runId: string, result: string) => {
      const db = new DatabaseSync(database);
      try {
        db.prepare("UPDATE runs SET status='completed',result=?,unread=1 WHERE id=?").run(result, runId);
        db.prepare("INSERT INTO events(run,type,text,ref,at) VALUES (?,?,?,?,?)")
          .run(runId, "run.completed", result, "", Date.now());
      } finally { db.close(); }
      await refresh();
    };
    const partial = words[0];
    const eventResults: Record<string, unknown> = {};
    for (const item of eventFirst) {
      await open(item.title, item.runId);
      await installSampler(page, 0);
      await sendLive({ session: item.session, runId: item.runId, text: partial, turn: 1, step: 1 });
      await expect(page.locator(`.turn[data-run-id="${item.runId}"] [data-live-answer]`)).toContainText(partial);
      const seq = insertEvent(item.runId, "message.delta", fullReply);
      const update = {
        session: item.session, runId: item.runId, text: "", turn: 1, step: 1,
        committed: { seq, run: item.runId, type: "message.delta", text: fullReply, ref: "" },
      };
      await sendLive(update);
      if (item.duplicate) await sendLive(update);
      await expect.poll(() => page.locator(`.turn[data-run-id="${item.runId}"] [data-live-answer]`).innerText()).toContain(fullReply);
      await page.waitForTimeout(item.syncDelay);
      await refresh();
      await page.waitForTimeout(80);
      await expect.poll(() => page.locator(`.turn[data-run-id="${item.runId}"] .reply-wrap .task-prose`).count()).toBe(1);
      await completeRun(item.runId, fullReply);
      await waitFinal(page, 0, fullReply);
      const frames = await takeTrace(page);
      const result = inspectTrace(frames, fullReply, item.mode);
      eventResults[item.title] = {
        delay: item.syncDelay, duplicate: item.duplicate,
        blank: result.blank, duplicateFrames: result.duplicate, regression: result.regression,
        moved: result.moved, finalOK: result.finalOK, frames: result.frames.length,
      };
      expect(result).toMatchObject({ blank: 0, duplicate: 0, regression: 0, moved: false, finalOK: true });
    }
    console.log("stream-handoff-event-first", JSON.stringify(eventResults));

    await open(snapshotFirst.title, snapshotFirst.runId);
    await installSampler(page, 0);
    await sendLive({ session: snapshotFirst.session, runId: snapshotFirst.runId, text: partial, turn: 1, step: 1 });
    await expect(page.locator(`.turn[data-run-id="${snapshotFirst.runId}"] [data-live-answer]`)).toContainText(partial);
    const snapshotSeq = insertEvent(snapshotFirst.runId, "message.delta", fullReply);
    await refresh();
    await expect.poll(() => page.locator(`.turn[data-run-id="${snapshotFirst.runId}"] .reply-wrap .task-prose`).count()).toBe(1);
    await page.waitForTimeout(snapshotFirst.syncDelay);
    const delayedCommit = {
      session: snapshotFirst.session, runId: snapshotFirst.runId, text: "", turn: 1, step: 1,
      committed: { seq: snapshotSeq, run: snapshotFirst.runId, type: "message.delta", text: fullReply, ref: "" },
    };
    await sendLive(delayedCommit);
    await sendLive(delayedCommit);
    await expect.poll(() => page.locator(`.turn[data-run-id="${snapshotFirst.runId}"] [data-live-answer]`).innerText()).toContain(fullReply);
    await completeRun(snapshotFirst.runId, fullReply);
    await waitFinal(page, 0, fullReply);
    const snapshotFrames = await takeTrace(page);
    const snapshotResult = inspectTrace(snapshotFrames, fullReply, snapshotFirst.mode);
    console.log("stream-handoff-snapshot-first", JSON.stringify({
      blank: snapshotResult.blank, duplicate: snapshotResult.duplicate, regression: snapshotResult.regression,
      moved: snapshotResult.moved, finalOK: snapshotResult.finalOK, frames: snapshotResult.frames.length,
    }));
    expect(snapshotResult).toMatchObject({ blank: 0, duplicate: 0, regression: 0, moved: false, finalOK: true });
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("多步骤进度、并发会话隔离与失败终态清理", async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-stream-multi-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  await mkdir(ask, { recursive: true });
  const database = join(profile, "desktop.sqlite");
  const pre = new Store(database);
  const anchorSession = pre.createSession(pre.workspace(ask, "ask"), "owner-anchor");
  pre.db.close();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    const store = new Store(database);
    const workspace = store.workspace(ask, "ask");
    const owner = store.connectorOwner(anchorSession);
    if (!owner) throw Error("测试账号未绑定会话归属");
    const multiSession = store.createSession(workspace, "多步骤任务", "", owner);
    const multiRun = store.begin({ workspace, session: multiSession, prompt: "多步骤你好", requestId: randomUUID(), bases: [], mode: "do" }, owner);
    store.emit(multiRun.id, "message.progress", "先核对资料。");
    store.emit(multiRun.id, "tool.started", "read_text", "", "call-1");
    store.emit(multiRun.id, "tool.finished", "read_text", "", "call-1");
    const otherSession = store.createSession(workspace, "并发会话", "", owner);
    const otherRun = store.begin({ workspace, session: otherSession, prompt: "并发你好", requestId: randomUUID(), bases: [], mode: "ask" }, owner);
    const failedSession = store.createSession(workspace, "失败会话", "", owner);
    const failedRun = store.begin({ workspace, session: failedSession, prompt: "失败你好", requestId: randomUUID(), bases: [], mode: "do" }, owner);
    store.db.prepare("DELETE FROM connector_session_owners WHERE session=?").run(anchorSession);
    store.db.prepare("DELETE FROM sessions WHERE id=?").run(anchorSession);
    store.db.close();
    await page.reload();
    await page.locator(".app-body").waitFor();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1440, 900]);
    const open = async (title: string, runId: string) => {
      await page.locator(".recent-list").getByRole("button", { name: title, exact: true }).click();
      await page.locator(`.session .turn[data-run-id="${runId}"]`).waitFor();
    };
    const sendLive = (update: object) => app!.evaluate(({ BrowserWindow }, payload) => {
      BrowserWindow.getAllWindows()[0].webContents.send("task:live-text", payload);
    }, update);
    const refresh = () => app!.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send("changed");
    });
    const insertEvent = (runId: string, type: string, text: string) => {
      const db = new DatabaseSync(database);
      try {
        const info = db.prepare("INSERT INTO events(run,type,text,ref,at) VALUES (?,?,?,?,?)")
          .run(runId, type, text, "", Date.now());
        return Number(info.lastInsertRowid);
      } finally { db.close(); }
    };

    await open("多步骤任务", multiRun.id);
    const progress = page.locator(".session .turn .task-progress:not([data-live-answer]) .task-prose");
    await expect(progress).toHaveCount(1);
    await expect(progress).toContainText("先核对资料。");
    const livePartial = "正在整理";
    await sendLive({ session: multiSession, runId: multiRun.id, text: livePartial, turn: 1, step: 1 });
    const live = page.locator(`.turn[data-run-id="${multiRun.id}"] [data-live-answer]`);
    await expect(live).toContainText(livePartial);
    const liveY = await live.evaluate((el) => el.getBoundingClientRect().top);
    const seq = insertEvent(multiRun.id, "message.delta", "多步骤任务最终答复。");
    await sendLive({
      session: multiSession, runId: multiRun.id, text: "", turn: 1, step: 1,
      committed: { seq, run: multiRun.id, type: "message.delta", text: "多步骤任务最终答复。", ref: "" },
    });
    await expect(live).toContainText("多步骤任务最终答复。");
    const handoffY = await live.evaluate((el) => el.getBoundingClientRect().top);
    expect(Math.abs(handoffY - liveY)).toBeLessThanOrEqual(1);
    await expect(page.locator(`.turn[data-run-id="${multiRun.id}"] .task-prose`)).toHaveCount(2);
    {
      const db = new DatabaseSync(database);
      try {
        db.prepare("UPDATE runs SET status='completed',result=?,unread=1 WHERE id=?").run("多步骤任务最终答复。", multiRun.id);
        db.prepare("INSERT INTO events(run,type,text,ref,at) VALUES (?,?,?,?,?)")
          .run(multiRun.id, "run.completed", "多步骤任务最终答复。", "", Date.now());
      } finally { db.close(); }
    }
    await refresh();
    await expect(page.locator(`.turn[data-run-id="${multiRun.id}"] .turn-result`)).toContainText("多步骤任务最终答复。");
    await expect(page.locator(`.turn[data-run-id="${multiRun.id}"] [data-live-answer]`)).toHaveCount(0);
    await expect(page.locator(`.turn[data-run-id="${multiRun.id}"] .task-prose`)).toHaveCount(2);
    await expect(progress).toHaveCount(1);

    await open("并发会话", otherRun.id);
    await sendLive({ session: otherSession, runId: otherRun.id, text: "另一会话流式内容", turn: 1, step: 1 });
    const otherLive = page.locator(`.turn[data-run-id="${otherRun.id}"] [data-live-answer]`);
    await expect(otherLive).toContainText("另一会话流式内容");
    await open("多步骤任务", multiRun.id);
    await expect(page.locator(`.turn[data-run-id="${multiRun.id}"]`)).not.toContainText("另一会话流式内容");
    await expect(page.locator(`.turn[data-run-id="${multiRun.id}"] .turn-result`)).toContainText("多步骤任务最终答复。");

    await open("失败会话", failedRun.id);
    await sendLive({ session: failedSession, runId: failedRun.id, text: "失败前文本", turn: 1, step: 1 });
    await expect(page.locator(`.turn[data-run-id="${failedRun.id}"] [data-live-answer]`)).toContainText("失败前文本");
    {
      const db = new DatabaseSync(database);
      try {
        db.prepare("UPDATE runs SET status='failed',result=? WHERE id=?").run("任务未完成", failedRun.id);
        db.prepare("INSERT INTO events(run,type,text,ref,at) VALUES (?,?,?,?,?)")
          .run(failedRun.id, "run.failed", "任务未完成", "", Date.now());
      } finally { db.close(); }
    }
    await refresh();
    await expect(page.locator(`.turn[data-run-id="${failedRun.id}"] [data-live-answer]`)).toHaveCount(0);
    await expect(page.locator(`.turn[data-run-id="${failedRun.id}"] .turn-result`)).toHaveCount(0);
    await expect(page.locator(`.turn[data-run-id="${failedRun.id}"]`)).toContainText("任务失败");
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
