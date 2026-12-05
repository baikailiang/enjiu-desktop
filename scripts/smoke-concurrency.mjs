import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright";
import { expect } from "@playwright/test";
import { tsImport } from "tsx/esm/api";

const { Store } = await tsImport("../packages/agent-engine/store.ts", import.meta.url);
const { ProjectStorage } = await tsImport("../packages/agent-engine/projects.ts", import.meta.url);
const root = await mkdtemp(join(tmpdir(), "steplume-concurrent-smoke-"));
const profile = join(root, "profile");
const requests = new Map();
const requestedReports = new Set();
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const part of req) raw += part;
  const { model } = JSON.parse(raw);
  const job = raw.match(/Concurrency smoke [A-G]/)?.[0];
  if (!job) { res.writeHead(400).end(); return; }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const emit = (type, data) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
  emit("message_start", { message: { id: randomUUID(), type: "message", role: "assistant",
    model, content: [], stop_reason: null, usage: { input_tokens: 8, output_tokens: 0 } } });
  const reply = (report = false) => {
    const content = report ? {
      type: "tool_use", id: randomUUID(), name: "create_word_report", input: {},
    } : { type: "text", text: "" };
    const delta = report ? {
      type: "input_json_delta", partial_json: JSON.stringify({ content: "# Report for " + job }),
    } : { type: "text_delta", text: "Reply for " + job };
    emit("content_block_start", { index: 0, content_block: content });
    emit("content_block_delta", { index: 0, delta });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: report ? "tool_use" : "end_turn" }, usage: { output_tokens: 10 } });
    emit("message_stop", {});
    res.end();
  };
  if (requestedReports.has(job)) reply();
  else requests.set(job, (report) => {
    if (report) requestedReports.add(job);
    reply(report);
  });
});
await new Promise(done => server.listen(0, "127.0.0.1", done));

const askDir = join(profile, "ask-space");
await mkdir(askDir, { recursive: true });
const output = join(root, "output");
await mkdir(output);
const store = new Store(join(profile, "desktop.sqlite"));
new ProjectStorage(store.db, root, profile).setDefault(output);
const workspace = store.workspace(askDir, "ask");
const gate = store.begin({ workspace, agentId: "", prompt: "Concurrency gate", requestId: randomUUID(), bases: [], mode: "ask" });
store.finish(gate.id, "completed", "Ready");
store.db.close();
async function configureHarness(id) {
  const folder = join(profile, "dsh", workspace, id, "profiles", "sdk-minimal");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "cordis.patch.yml"), JSON.stringify([{
    id: "llm-deepseek", name: "@deepseek-ai/dsh-llm-deepseek-api-key",
    config: { baseURL: "http://127.0.0.1:" + server.address().port },
  }]));
}

let app;
let page;
const launch = () => _electron.launch({ args: [resolve("."), "--user-data-dir=" + profile], timeout: 90_000 });
try {
  await configureHarness(gate.session);
  app = await launch();
  page = await app.firstWindow({ timeout: 90_000 });
  await page.waitForLoadState("load");
  page.on("pageerror", error => console.error(error.message));
  await page.evaluate(async () => {
    await window.desk.configure({
      provider: "deepseek-official", model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "",
    });
  });
  assert.equal(await page.evaluate(() => window.desk.taskConcurrency()), 4);
  const name = letter => "Concurrency smoke " + letter;
  const button = label => page.getByRole("button", { name: label, exact: true });
  const recent = letter => page.locator(".recent-list button").filter({ hasText: name(letter) });
  const waitStatus = (letter, expected) => page.waitForFunction(async ({ prompt, expected }) => {
    const run = (await window.desk.state()).runs.find(item => item.prompt === prompt);
    return run?.status === expected;
  }, { prompt: name(letter), expected }, { timeout: 30_000 });
  const follow = () => page.getByRole("textbox", { name: "继续任务" });
  await page.evaluate(() => window.desk.setTaskConcurrency(1));
  await page.locator(".recent-list button").filter({ hasText: "Concurrency gate" }).click();
  await follow().fill(name("G"));
  await follow().press("Enter");
  await expect.poll(() => requests.has(name("G")), { timeout: 60_000 }).toBe(true);

  for (const letter of "ABCDEF") {
    await button("新建任务").click();
    if (letter === "C" || letter === "D") await button("帮我做").click();
    await page.locator(".token-input").fill(name(letter));
    await page.locator(".token-input").press("Enter");
    await recent(letter).waitFor();
    await follow().waitFor();
  }
  const sessions = await page.evaluate(async () => (await window.desk.state()).sessions);
  for (const session of sessions.filter(item => /Concurrency smoke [A-F]/.test(item.title))) {
    assert.equal(session.workspace, workspace);
    await configureHarness(session.id);
  }
  await page.evaluate(() => window.desk.setTaskConcurrency(4));
  requests.get(name("G"))();
  await waitStatus("G", "completed");
  for (const letter of "ABCD") await waitStatus(letter, "running");
  await expect.poll(() => [...requests.keys()].sort(), { timeout: 60_000 }).toEqual([..."ABCDG"].map(name));
  for (const letter of "EF") await waitStatus(letter, "queued");

  await button("取消排队").click();
  await waitStatus("F", "cancelled");
  assert.equal(requests.has(name("F")), false);

  await recent("A").click();
  await follow().fill("Draft while A is active");
  await recent("B").click();
  assert.equal(await follow().innerText(), "");
  await recent("A").click();
  assert.equal(await follow().innerText(), "Draft while A is active");
  await button("停止任务").click();
  await waitStatus("A", "cancelled");
  await waitStatus("B", "running");
  await waitStatus("E", "running");
  await expect.poll(() => requests.has(name("E")), { timeout: 60_000 }).toBe(true);
  for (const letter of "CD") {
    requests.get(name(letter))(true);
    await waitStatus(letter, "waiting");
  }
  requests.get(name("B"))();
  await waitStatus("B", "completed");
  for (const letter of "CD") {
    await recent(letter).click();
    await button("允许本次生成").click();
    await waitStatus(letter, "completed");
    if (letter === "C") await waitStatus("D", "waiting");
  }
  requests.get(name("E"))();
  await waitStatus("E", "completed");
  await recent("E").click();
  await page.getByText("Reply for " + name("E"), { exact: true }).waitFor();
  await page.evaluate(() => window.desk.setTaskConcurrency(3));
  await app.close();
  app = await launch();
  page = await app.firstWindow({ timeout: 90_000 });
  await page.waitForLoadState("load");
  assert.equal(await page.evaluate(() => window.desk.taskConcurrency()), 3);
  console.log("Electron: four runs, FIFO queue, scoped approvals, stop and drafts, and persistent concurrency verified");
} catch (error) {
  console.error("Model requests:", [...requests.keys()]);
  if (page && !page.isClosed()) console.error(await page.evaluate(async () => {
    const state = await window.desk.state();
    return state.runs.map(({ prompt, status, result }) => ({ prompt, status, result }));
  }).catch(() => []));
  throw error;
} finally {
  if (page && !page.isClosed()) {
    await page.evaluate(async () => {
      const { runs } = await window.desk.state();
      await Promise.all(runs.filter(run => ["queued", "preparing", "running", "waiting", "cancelling"].includes(run.status))
        .map(run => window.desk.cancel(run.id)));
    }).catch(() => {});
  }
  server.closeAllConnections();
  await app?.close();
  await new Promise(done => server.close(done));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
