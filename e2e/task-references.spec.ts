import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";

test("Electron 任务输入框展示唯一引用、区分同名产物并拒绝已移动的文件", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-reference-e2e-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  const output = join(root, "outputs");
  await mkdir(ask, { recursive: true });
  await mkdir(output);
  const store = new Store(join(profile, "desktop.sqlite"));
  const projects = new ProjectStorage(store.db, root, profile);
  projects.setDefault(output);
  const workspace = store.workspace(ask, "ask");
  const seedRun = (prompt: string, reply: string) => {
    const run = store.begin({ workspace, prompt, requestId: randomUUID(), bases: [], mode: "ask" },
      undefined, undefined, undefined, id => projects.bind(id));
    store.finish(run.id, "completed", reply);
    return run;
  };
  async function seedArtifact(run: string, title: string) {
    const id = randomUUID();
    store.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES (?,?,?,'md')").run(id, run, "# 样本");
    store.log(run, "artifact.created", "Markdown 报告", id, "", title);
    projects.record(id, title, "md");
    return { id, path: await projects.publish(id) };
  }
  const single = seedRun("验收：唯一产物", "这是采购分析结果");
  const report = await seedArtifact(single.id, "采购分析报告");
  const multiple = seedRun("验收：两份同名产物", "这里有两份报告");
  const one = await seedArtifact(multiple.id, "同名分析报告");
  const two = await seedArtifact(multiple.id, "同名分析报告");
  const format = seedRun("验收：只有格式答复", "固定格式：背景、数据、结论。独有标记 FormatExample");
  const gate = seedRun("验收：控制启动队列", "用于本地测试");
  store.db.close();

  const requests: string[] = [];
  const gatePrompt = "Fixture queue gate for local references";
  let releaseGate!: () => void;
  const gateReleased = new Promise<void>(resolve => { releaseGate = resolve; });
  const endpoint = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(body);
    const { model } = JSON.parse(body);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit("message_start", { message: { id: randomUUID(), type: "message", role: "assistant", model,
      content: [], stop_reason: null, usage: { input_tokens: 8, output_tokens: 0 } } });
    if (body.includes(gatePrompt)) await gateReleased;
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: "已收到引用" } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 10 } });
    emit("message_stop", {});
    response.end();
  });
  await new Promise<void>(done => endpoint.listen(0, "127.0.0.1", done));
  const address = endpoint.address();
  if (!address || typeof address === "string") throw Error("无法启动本地测试模型");
  const baseURL = `http://127.0.0.1:${address.port}`;
  async function configureHarness(session: string) {
    const directory = join(profile, "dsh", workspace, session, "profiles", "sdk-minimal");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "cordis.patch.yml"), JSON.stringify([{
      id: "llm-deepseek", name: "@deepseek-ai/dsh-llm-deepseek-api-key", config: { baseURL },
    }]));
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await Promise.all([single.session, multiple.session, format.session, gate.session].map(configureHarness));
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await page.evaluate(async () => window.desk.configure({
      provider: "deepseek-official", model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "",
    }));
    const follow = page.getByRole("textbox", { name: "继续任务" });
    const openSession = (title: string) => page.locator(".recent-list .sidebar-task").filter({ hasText: title }).click();
    const panel = page.getByRole("region", { name: "选择任务引用" });
    const chip = page.locator(".entry-selection .reference-tag");
    const choose = (id: string) => panel.locator(`[data-reference-id="${id}"]`).click();
    const runFor = (prompt: string) => page.evaluate(async value => (await window.desk.state()).runs.find(run => run.prompt === value), prompt);
    async function completed(prompt: string) {
      await expect.poll(async () => (await runFor(prompt))?.status, { timeout: 25_000 }).toMatch(/^(completed|failed)$/);
      const run = await runFor(prompt);
      expect(run?.status, run?.result).toBe("completed");
      return run;
    }

    await openSession("唯一产物");
    const sourceChoices = await page.evaluate(sessionId => window.desk.taskReferences({ sessionId }), single.session);
    expect(sourceChoices.candidates).toContainEqual(expect.objectContaining({ id: report.id, availability: "ready" }));
    await follow.fill("把这个改成表格");
    await expect(follow).toHaveText("把这个改成表格");
    await expect(chip).toContainText("采购分析报告");
    expect(await runFor("把这个改成表格")).toBeUndefined();
    await follow.press("Enter");
    expect((await completed("把这个改成表格"))?.taskReference?.id).toBe(report.id);
    expect(requests.some(value => value.includes("file:library:artifact:" + report.id))).toBe(true);
    await expect(page.locator(".task-reference-used")).toContainText("采购分析报告");

    await openSession("两份同名产物");
    await follow.fill("把那个改一下");
    await follow.press("Enter");
    await expect(panel.locator(".task-reference-option").filter({ hasText: "同名分析报告" })).toHaveCount(2);
    expect(await runFor("把那个改一下")).toBeUndefined();
    await choose(one.id);
    await expect(chip).toContainText("同名分析报告");
    await follow.press("Enter");
    expect((await completed("把那个改一下"))?.taskReference?.id).toBe(one.id);

    await openSession("只有格式答复");
    await follow.fill("按上次的格式继续");
    await follow.press("Enter");
    await panel.getByRole("button", { name: /历史答复.*固定格式/ }).click();
    await follow.press("Enter");
    expect((await completed("按上次的格式继续"))?.taskReference?.runId).toBe(format.id);
    expect(requests.some(value => value.includes("FormatExample"))).toBe(true);

    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    const newInput = page.locator(".entry").getByRole("textbox");
    await newInput.fill("按上次那个来");
    await newInput.press("Enter");
    await choose(two.id);
    expect(await runFor("按上次那个来")).toBeUndefined();
    await rename(two.path, two.path + ".moved");
    await newInput.press("Enter");
    await expect(page.getByText(/所引用的产物.*移动/)).toBeVisible();
    expect(await runFor("按上次那个来")).toBeUndefined();
    await expect(newInput).toHaveText("按上次那个来");
    await chip.hover();
    await chip.getByRole("button", { name: "移除引用 同名分析报告" }).click();
    await newInput.press("Enter");
    await choose(report.id);
    await page.evaluate(async input => {
      await window.desk.setTaskConcurrency(1);
      await window.desk.submitTask(input);
    }, { workspace, session: gate.session, mode: "ask", prompt: gatePrompt, requestId: randomUUID(), bases: [] });
    await expect.poll(() => requests.some(body => body.includes(gatePrompt)), { timeout: 25_000 }).toBe(true);
    await newInput.press("Enter");
    await expect.poll(async () => (await runFor("按上次那个来"))?.status).toBe("queued");
    const queued = await runFor("按上次那个来");
    await configureHarness(queued!.session);
    releaseGate();
    const cross = await completed("按上次那个来");
    expect(cross?.taskReference?.id).toBe(report.id);
    expect(cross?.session).not.toBe(single.session);
    const crossRequest = requests.find(body => body.includes("按上次那个来"));
    expect(crossRequest).toContain("file:library:artifact:" + report.id);
    expect(crossRequest).not.toContain("FormatExample");
  } finally {
    releaseGate();
    await app?.close().catch(() => undefined);
    await new Promise<void>(done => endpoint.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
