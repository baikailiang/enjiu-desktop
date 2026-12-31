import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect as defaultExpect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { PDFDocument } from "pdf-lib";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";
import { inspectOffice } from "../packages/agent-engine/artifact-edit";

const expect = defaultExpect.configure({ timeout: 55_000 });

test("普通对话完成批量整理、历史查找、Word 修订、PDF 转换和定时草稿", async () => {
  test.setTimeout(160_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-work-tools-"));
  const profile = join(root, "profile"), input = join(root, "input"), outputs = join(root, "outputs");
  await Promise.all([profile, input, outputs].map(path => mkdir(path)));
  let step = 0, revision = "", batch = "";
  const seed = new Store(join(profile, "desktop.sqlite"));
  const projects = new ProjectStorage(seed.db, root, profile);
  projects.setDefault(outputs);
  const workspace = seed.workspace(input);
  const original = seed.begin({ workspace, mode: "ask", bases: [], prompt: "上周采购方案", requestId: randomUUID() },
    undefined, undefined, undefined, id => projects.bind(id));
  const artifactId = randomUUID();
  seed.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES (?,?,?,'docx')")
    .run(artifactId, original.id, "# 上周采购方案\n\n原始条款。");
  seed.log(original.id, "artifact.created", "Word 报告", artifactId, "", "上周采购方案");
  projects.record(artifactId, "上周采购方案", "docx");
  const originalPath = await projects.publish(artifactId);
  const originalBytes = await readFile(originalPath);
  const inspected = await inspectOffice(originalBytes, "docx");
  const paragraph = inspected.paragraphs?.find(item => item.text.includes("原始条款"))?.paragraph;
  expect(paragraph).toBeTruthy();
  seed.finish(original.id, "completed", "上周采购方案已保存");
  seed.db.close();
  await writeFile(join(input, "旧名.txt"), "改名内容");
  await writeFile(join(input, "源文件.txt"), "移动内容");
  await writeFile(join(input, "应保留.txt"), "原有内容");
  for (const [index, width] of [150, 200, 250].entries()) {
    const pdf = await PDFDocument.create();
    pdf.addPage([width, 300]);
    await writeFile(join(input, (index + 1) + ".pdf"), await pdf.save());
  }

  const task = "批量整理验收，把源文件移入归档并改名，查找并修改上周采购方案，合并三份 PDF，并起草一条每周计划。";
  const server = createServer(async (request, response) => {
    if (request.url !== "/v1/chat/completions") { response.writeHead(404).end(); return; }
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    if (!body.stream) {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ action: "normal", confidence: 1 }) } }] }));
      return;
    }
    const all = JSON.stringify(body.messages ?? []);
    const previous = all.replaceAll("\\", "");
    batch ||= /"batchId"\s*:\s*"([0-9a-f-]{36})"/.exec(previous)?.[1] ?? "";
    revision ||= /"revision"\s*:\s*"([0-9a-f]{64})"/.exec(previous)?.[1] ?? "";
    let action: { name: string; args: object } | string;
    if (all.includes("将用户的自然语言定时工作要求转换成一个 JSON 对象")) {
      action = JSON.stringify({ name: "每周采购例行检查", frequency: "weekly", clock: "15:00", startsOn: "2099-01-01", weekdays: [5] });
    } else if (!all.includes("批量整理验收")) {
      action = "就绪";
    } else {
      const actions: Array<typeof action> = [
        { name: "preview_file_operations", args: { operations: JSON.stringify([
          { kind: "mkdir", to: "归档" },
          { kind: "rename", from: "旧名.txt", to: "新名.txt" },
          { kind: "move", from: "源文件.txt", to: "归档/源文件.txt" },
          { kind: "copy", from: "1.pdf", to: "应保留.txt" },
        ]) } },
        { name: "apply_file_operations", args: { batchId: batch } },
        { name: "search_work", args: { purpose: "requested", filters: JSON.stringify({ query: "上周采购方案", sources: ["history"], extensions: ["docx"] }) } },
        { name: "inspect_artifact", args: { artifactId } },
        { name: "edit_artifact", args: { artifactId, revision, title: "采购方案修订",
          operations: JSON.stringify([{ operation: "replace_paragraph", paragraph, text: "更新后的采购条款。" }]) } },
        { name: "convert_files", args: { plan: JSON.stringify({ operation: "pdf_merge", title: "合并报价",
          sources: ["3.pdf", "1.pdf", "2.pdf"] }) } },
        { name: "draft_schedule", args: { description: "2099 年起每周五下午三点检查采购资料，产出一份采购清单。" } },
        "文件整理完成，已交付合并报价和修订版。定时计划草稿可以编辑并确认。",
      ];
      action = actions[step++] ?? "已完成。";
    }
    const started = { id: randomUUID(), object: "chat.completion.chunk", created: 1, model: "work-fixture" };
    const delta = typeof action === "string" ? { role: "assistant", content: action } : {
      role: "assistant", tool_calls: [{ index: 0, id: "call_" + randomUUID().replaceAll("-", ""), type: "function",
        function: { name: action.name, arguments: JSON.stringify(action.args) } }],
    };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: typeof action === "string" ? "stop" : "tool_calls" }])
      response.write("data: " + JSON.stringify({ ...started, choices: [{ index: 0, ...choice }] }) + "\n\n");
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("模型夹具启动失败");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow({ timeout: 60_000 });
    await page.locator(".app-body").waitFor();
    page.setDefaultTimeout(55_000);
    await page.evaluate(port => window.desk.configure({
      provider: "custom", model: "work-fixture", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1:" + port + "/v1" } },
    }), address.port);
    await page.locator(".recent-list").getByRole("button", { name: "上周采购方案", exact: true }).click();
    const composer = page.getByRole("textbox", { name: "继续任务" });
    await composer.fill(task);
    await composer.press("Enter");

    const approval = page.locator('.interaction-panel[data-awaiting="true"]');
    const readRun = () => page.evaluate(async task => {
      const state = await window.desk.state();
      const run = state.runs.find(item => item.prompt === task);
      return Object.assign({}, run && { status: run.status, result: run.result,
        events: state.events.filter(item => item.run === run.id).map(item => [item.type, item.text]) });
    }, task);
    await expect.poll(async () => (await readRun()).status, { timeout: 55_000 }).toMatch(/waiting|completed|failed|interrupted/);
    const first = await readRun();
    expect(first.status, JSON.stringify(first.events)).toBe("waiting");
    await expect(page.getByRole("region", { name: "批量文件整理" }).first()).toContainText("同名目标已存在");
    await expect(approval).toContainText("执行以下操作");
    await approval.getByRole("button", { name: "允许本次操作" }).click();
    const lookup = page.getByRole("region", { name: "查找结果" });
    await expect(lookup.getByRole("heading", { name: "查找「上周采购方案」 · 1 项" })).toBeVisible();
    await expect(lookup).toContainText("历史成果");
    await expect(approval).toContainText("保存新的成果版本");
    await approval.getByRole("button", { name: "允许本次操作" }).click();
    await expect(approval).toContainText("保存转换结果");
    await approval.getByRole("button", { name: "允许本次操作" }).click();
    const schedule = page.getByRole("region", { name: "定时计划" });
    await expect(schedule).toContainText("每周采购例行检查");
    expect(await page.evaluate(async () => (await window.desk.schedules()).plans)).toHaveLength(0);
    await schedule.getByRole("button", { name: "编辑并确认" }).click();
    const editor = page.getByRole("dialog", { name: "确认定时计划" });
    await expect(editor.getByLabel("时间", { exact: true })).toHaveValue("15:00");
    await editor.getByRole("button", { name: "取消" }).click();
    expect(await page.evaluate(async () => (await window.desk.schedules()).plans)).toHaveLength(0);
    await schedule.getByRole("button", { name: "编辑并确认" }).click();
    await editor.getByLabel("时间", { exact: true }).fill("16:30");
    await editor.getByRole("button", { name: "创建并启用" }).click();
    await expect(schedule.getByRole("button", { name: "查看计划" })).toBeVisible();

    expect(await readFile(join(input, "新名.txt"), "utf8")).toBe("改名内容");
    expect(await readFile(join(input, "归档", "源文件.txt"), "utf8")).toBe("移动内容");
    expect(await readFile(join(input, "应保留.txt"), "utf8")).toBe("原有内容");
    expect(await readFile(originalPath)).toEqual(originalBytes);
    const result = await page.evaluate(async task => {
      const state = await window.desk.state();
      const run = state.runs.find(item => item.prompt === task)!;
      const artifacts = state.events.filter(event => event.run === run.id && event.type === "artifact.created");
      const bytes = await Promise.all(artifacts.map(async entry => ({ label: entry.detail, id: entry.ref,
        buffer: Array.from((await window.desk.artifactBytes!(entry.ref)).buffer) })));
      const draftId = state.events.find(event => event.run === run.id && event.type === "schedule.draft")!.ref;
      return { bytes, draftId };
    }, task);
    const document = result.bytes.find(item => item.label === "采购方案修订")!;
    const word = await inspectOffice(Buffer.from(document.buffer), "docx");
    expect(word.paragraphs?.some(item => item.text === "更新后的采购条款。")).toBe(true);
    const pdf = await PDFDocument.load(Uint8Array.from(result.bytes.find(item => item.label === "合并报价")!.buffer));
    expect(pdf.getPages().map(page => page.getWidth())).toEqual([250, 150, 200]);
    const plans = await page.evaluate(async draftId => {
      const before = (await window.desk.schedules()).plans;
      const prior = await window.desk.conversationSchedule(draftId);
      return { before, replay: await window.desk.confirmConversationSchedule(draftId, prior.draft) };
    }, result.draftId);
    expect(plans.before).toHaveLength(1);
    expect(plans.before[0].draft.clock).toBe("16:30");
    expect(plans.replay).toBe(plans.before[0].id);
    await schedule.getByRole("button", { name: "查看计划" }).click();
    await expect(page.getByRole("dialog", { name: "计划详情" })).toBeVisible();
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
