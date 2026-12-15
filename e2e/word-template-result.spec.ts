import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";

test("模板失败后，最终回复按 Word 产物的真实保存状态显示", async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-word-reply-"));
  const profile = join(root, "profile");
  const database = join(profile, "desktop.sqlite");
  const output = join(root, "output");
  const name = "验收报告模板.docx";
  const report = { content: "# 交期验收报告\n\n核对结果已整理。" };
  const templateIssue = `本次任务中未找到可用的「${name}」。`;
  const incorrectReply = "模板没有获得访问授权，请切换专家。报告已按默认排版生成。";
  const missingTemplate = { tool: "create_word_report", args: { ...report, template: name } };
  const createReport = { tool: "create_word_report", args: report };
  const historyFilters = { sources: ["history"], extensions: ["docx"], after: "2020-01-01", before: "2099-01-01" };
  const steps = [
    { tool: "search_work", args: { purpose: "requested", filters: JSON.stringify({ ...historyFilters, query: "上周采购方案" }) } },
    { tool: "search_work", args: { purpose: "supporting", filters: JSON.stringify({ query: name, sources: ["materials", "library"] }) } },
    { tool: "search_work", args: { purpose: "requested", filters: JSON.stringify({ ...historyFilters, query: "本周交付台账" }) } },
    missingTemplate, createReport, incorrectReply,
    missingTemplate, incorrectReply,
    missingTemplate, { ...createReport, occupyOutput: true }, incorrectReply,
  ];
  let step = 0;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    if (!raw) { response.writeHead(404).end(); return; }
    const input = JSON.parse(raw);
    if (!input.stream) {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ action: "normal", confidence: 1 }) } }] }));
      return;
    }
    const action = steps[step++] ?? "已结束。";
    const isTool = typeof action !== "string";
    // Occupy the last run's output filename while leaving its working directory available.
    if (isTool && "occupyOutput" in action) {
      const db = new DatabaseSync(database, { readOnly: true });
      try {
        const row = db.prepare(`SELECT s.taskDate,s.taskLeaf FROM runs r JOIN sessions s ON s.id=r.session
          ORDER BY r.rowid DESC LIMIT 1`).get();
        const date = String(row?.taskDate ?? ""), leaf = String(row?.taskLeaf ?? "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !leaf || leaf !== basename(leaf) || leaf === "." || leaf === "..")
          throw Error("测试任务的输出目录无效");
        const target = join(output, date, leaf);
        await mkdir(target, { recursive: true });
        await writeFile(join(target, "交期验收报告.docx"), "预先存在的文件。", { flag: "wx" });
      } finally { db.close(); }
    }
    const delta = isTool ? { role: "assistant", tool_calls: [{ index: 0, id: "call_" + randomUUID().replaceAll("-", ""),
      type: "function", function: { name: action.tool, arguments: JSON.stringify(action.args) } }] }
      : { role: "assistant", content: action };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: isTool ? "tool_calls" : "stop" }])
      response.write("data: " + JSON.stringify({ id: randomUUID(), object: "chat.completion.chunk", created: 1, model: input.model,
        choices: [{ index: 0, ...choice }] }) + "\n\n");
    response.end("data: [DONE]\n\n");
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await Promise.all([profile, output].map(path => mkdir(path)));
    const store = new Store(database);
    try {
      const projects = new ProjectStorage(store.db, root, profile);
      projects.setDefault(output);
      const workspace = store.workspace(join(profile, "ask-space"), "ask");
      const seed = store.begin({ workspace, requestId: randomUUID(), mode: "ask", prompt: "上周采购方案", bases: [] },
        undefined, undefined, undefined, id => projects.bind(id));
      const artifactId = randomUUID();
      store.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES (?,?,?,'docx')")
        .run(artifactId, seed.id, "# 上周采购方案\n\n供应商报价已核对。");
      projects.record(artifactId, "上周采购方案", "docx");
      store.log(seed.id, "artifact.created", "Word 报告", artifactId, "", "上周采购方案");
      await projects.publish(artifactId);
      store.finish(seed.id, "completed", "上周采购方案已保存。");
    } finally { store.db.close(); }
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("测试服务未启动");
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await page.evaluate(port => window.desk.configure({ provider: "custom", model: "word-reply", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: `http://127.0.0.1:${port}/v1` } } }), address.port);
    const entry = page.locator(".entry .task-composer");
    const send = async (prompt: string, first = false) => {
      await page.getByRole("button", { name: "新建任务", exact: true }).click();
      await entry.getByRole("textbox").fill(prompt);
      if (first) {
        await entry.locator(".task-approval-trigger").click();
        await page.getByRole("menuitemradio", { name: /自动审批/ }).click();
      }
      await entry.getByRole("button", { name: "开始工作", exact: true }).click();
      const reply = page.locator(".history .turn-result");
      await expect(reply).toContainText(templateIssue, { timeout: 55_000 });
      await expect(page.locator(".history")).not.toContainText("模板没有获得访问授权");
      await expect(reply).not.toContainText("切换专家");
      const state = await page.evaluate(() => window.desk.state());
      const run = state.runs.find(run => run.prompt === prompt);
      expect(run?.status, run?.result).toBe("completed");
      const events = state.events.filter(event => event.run === run?.id);
      expect(events.find(event => event.type === "tool.failed")?.detail).toBe("template_not_found");
      return { reply, state, events };
    };

    const saved = await send("先查找并列出上周采购方案，告诉我有没有本周交付台账，再用验收报告模板生成 Word 验收报告。", true);
    const searches = page.getByRole("region", { name: "查找结果" });
    await expect(searches).toHaveCount(2);
    const found = searches.filter({ has: page.getByRole("heading", { name: "查找「上周采购方案」 · 1 项" }) });
    await expect(found).toContainText("历史成果");
    await expect(found).toContainText("2020-01-01 至 2099-01-01");
    await expect(found).toContainText("DOCX");
    const emptySearch = searches.filter({ has: page.getByRole("heading", { name: "查找「本周交付台账」 · 0 项" }) });
    await expect(emptySearch).toContainText("没有找到符合条件的资料。");
    await expect(emptySearch).toContainText("历史成果");
    const searchEvents = saved.events.filter(event => event.type === "work.search").map(event => JSON.parse(event.text));
    expect(searchEvents.map(item => [item.purpose, item.criteria.query, item.total])).toEqual([
      ["requested", "上周采购方案", 1], ["supporting", name, 0], ["requested", "本周交付台账", 0],
    ]);
    await found.getByRole("button", { name: "上周采购方案" }).click();
    const preview = page.getByRole("complementary", { name: "预览 上周采购方案" });
    await expect(preview).toBeVisible();
    await preview.getByRole("button", { name: "关闭预览" }).click();
    await expect(saved.reply).toContainText("已按默认排版生成");
    await expect(saved.reply.getByRole("button", { name: "交期验收报告.docx" })).toBeVisible();
    const savedFile = saved.events.filter(event => event.type === "artifact.created");
    expect(savedFile).toHaveLength(1);
    expect(saved.state.artifactStates[savedFile[0].ref].state).toBe("saved");
    const bytes = await page.evaluate(async id => Array.from((await window.desk.artifactBytes!(id)).buffer).slice(0, 4), savedFile[0].ref);
    expect(bytes).toEqual([0x50, 0x4b, 0x03, 0x04]);

    const empty = await send("用验收报告模板生成 Word 验收报告，验证没有产生文件。");
    await expect(empty.reply).toContainText("本轮未生成 Word 报告。");
    expect(empty.events.filter(event => event.type === "artifact.created")).toHaveLength(0);

    const failed = await send("用验收报告模板生成 Word 验收报告，验证磁盘保存失败。");
    await expect(failed.reply).toContainText("Word 文件保存失败");
    await expect(failed.reply).not.toContainText("已按默认排版生成");
    const failedFile = failed.events.filter(event => event.type === "artifact.created");
    expect(failedFile).toHaveLength(1);
    expect(failed.state.artifactStates[failedFile[0].ref].state).toBe("failed");
  } finally {
    await app?.close().catch(() => undefined);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
