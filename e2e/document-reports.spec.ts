import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import JSZip from "jszip";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";

test("生成中文文本 PDF 和可编辑 PPTX，保存、另存为与跨任务读取使用正式入口", async () => {
  test.setTimeout(160_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-doc-reports-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  const output = join(root, "output");
  await mkdir(ask, { recursive: true });
  await mkdir(output);
  const database = join(profile, "desktop.sqlite");
  const store = new Store(database);
  const projects = new ProjectStorage(store.db, root, profile);
  projects.setDefault(output);
  const workspace = store.workspace(ask, "ask");
  function seed(prompt: string) {
    const run = store.begin({ workspace, prompt, requestId: randomUUID(), bases: [], mode: "ask" },
      undefined, undefined, undefined, id => projects.bind(id));
    store.finish(run.id, "completed", "就绪");
    return run.session;
  }
  const session = seed("文件产出验收");
  const readingSession = seed("独立文件引用验收");
  store.db.close();

  const phrase = "桌面端文本回读验收";
  const pdfReport = {
    title: "采购分析报告", subtitle: "2026 年度样例 / Procurement review",
    sections: [{ title: "交付记录", paragraphs: [`${phrase}，共 72 条记录。<采购组> & 数据复核。`], table: {
      columns: ["序号", "供应商", "结论"],
      rows: Array.from({ length: 72 }, (_, i) => [i + 1, `样本供应商 ${i + 1}`, "已复核，纳入汇总"]),
    } }],
    sources: ["测试夹具提供的采购台账"],
  };
  const deck = {
    title: "采购汇报演示", slides: [
      { layout: "cover", title: "采购汇报演示", subtitle: "2026 年度样例" },
      { layout: "bullets", title: "采购要点", bullets: Array.from({ length: 16 }, (_, i) => `第 ${i + 1} 项需要核对报价与预计交付时间。`) },
      { layout: "table", title: "供应商明细", table: { columns: ["供应商", "得分"], rows: Array.from({ length: 30 }, (_, i) => [`供应商 ${i + 1}`, 97 - i]) } },
      { layout: "summary", title: "最终建议", bullets: ["优先复核交期变化，按月更新台账。"] },
    ],
  };
  let step = 0, pdfId = "";
  const requests: string[] = [];
  const endpoint = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (!body) { response.writeHead(404).end(); return; }
    requests.push(body);
    const { model } = JSON.parse(body);
    const actions: Array<{ name: string; input: object } | string> = [
      { name: "create_pdf_report", input: { content: JSON.stringify({ ...pdfReport, title: "拒绝样本" }) } },
      { name: "create_pdf_report", input: { content: JSON.stringify(pdfReport) } },
      { name: "create_pptx_report", input: { content: JSON.stringify(deck) } },
      "两个文件已交付。",
      { name: "read_text", input: { path: "file:library:artifact:" + pdfId, page: "1" } },
      "新任务已读回 PDF 文本。",
    ];
    const action = actions[step++];
    if (!action) { response.writeHead(400).end(); return; }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const tool = typeof action !== "string";
    emit("message_start", { message: { id: randomUUID(), type: "message", role: "assistant", model,
      content: [], stop_reason: null, usage: { input_tokens: 8, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: tool
      ? { type: "tool_use", id: randomUUID(), name: action.name, input: {} } : { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: tool
      ? { type: "input_json_delta", partial_json: JSON.stringify(action.input) } : { type: "text_delta", text: action } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 10 } });
    emit("message_stop", {});
    response.end();
  });
  await new Promise<void>(done => endpoint.listen(0, "127.0.0.1", done));
  const address = endpoint.address();
  if (!address || typeof address === "string") throw Error("无法启动本地模型夹具");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const executablePath = process.env.STEPLUME_REPORT_QA_EXECUTABLE;
  const launch = () => electron.launch({ executablePath,
    args: [...(executablePath ? [] : ["."]), "--user-data-dir=" + profile, "--disable-gpu"], env });
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    for (const id of [session, readingSession]) {
      const folder = join(profile, "dsh", workspace, id, "profiles", "sdk-minimal");
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "cordis.patch.yml"), JSON.stringify([{
        id: "llm-deepseek", name: "@deepseek-ai/dsh-llm-deepseek-api-key",
        config: { baseURL: `http://127.0.0.1:${address.port}` },
      }]));
    }
    app = await launch();
    let page = await app.firstWindow();
    page.setDefaultTimeout(55_000);
    await page.evaluate(() => window.desk.configure({
      provider: "deepseek-official", model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "",
    }));
    const openSession = () => page.locator(".recent-list").getByRole("button", { name: "文件产出验收", exact: true }).click();
    await openSession();
    const input = page.getByRole("textbox", { name: "继续任务" });
    await input.fill("请生成 PDF 和 PowerPoint 文件");
    await expect(input).toHaveText("请生成 PDF 和 PowerPoint 文件");
    await input.press("Enter");
    const taskRun = () => page.evaluate(async () => (await window.desk.state()).runs.find(run => run.prompt === "请生成 PDF 和 PowerPoint 文件"));
    await expect.poll(async () => (await taskRun())?.status, { timeout: 55_000 }).toMatch(/^(waiting|failed)$/);
    const firstState = await taskRun();
    expect(firstState?.status, firstState?.result).toBe("waiting");
    const approval = page.locator('.task-card[data-awaiting="true"]');
    await approval.getByText("预览内容提纲").click();
    await expect(approval.locator("pre")).toContainText("拒绝样本");
    await approval.getByRole("button", { name: "拒绝", exact: true }).click();
    await approval.getByText("预览内容提纲").click();
    await expect(approval.locator("pre")).toContainText("采购分析报告");
    await approval.getByRole("button", { name: "允许本次生成" }).click();
    const pptxApproval = approval.filter({ hasText: "生成这份 PowerPoint 演示文稿" });
    await pptxApproval.getByRole("button", { name: "允许本次生成" }).click();
    await expect(page.locator(".turn-result").getByText("两个文件已交付。", { exact: true })).toBeVisible();
    await expect(page.locator(".task-output")).toHaveCount(2);
    await expect(page.locator(".task-output-state").filter({ hasText: "已保存" })).toHaveCount(2);

    const products = await page.evaluate(async () => (await window.desk.state()).events.filter(event => event.type === "artifact.created"));
    pdfId = products.find(event => event.text === "PDF 报告")!.ref;
    const pptxId = products.find(event => event.text === "PowerPoint 演示文稿")!.ref;
    const pdfRef = "library:artifact:" + pdfId;
    const preview = await page.evaluate(ref => window.desk.library.preview(ref), pdfRef);
    expect(preview.kind).toBe("pdf");
    if (preview.kind !== "pdf") throw Error("资料库未能预览生成的 PDF");
    expect(preview.pageCount).toBeGreaterThan(1);
    expect(preview.pages?.[0].text).toContain(phrase);
    expect(preview.pages?.[1].text).toContain("供应商");
    expect(preview.pages?.map(item => item.text).join(" ")).toContain("样本供应商 72");
    const chapterTitles = await page.evaluate(() => window.desk.library.list({ source: "artifacts" }));
    expect(chapterTitles.entries.map(item => item.ref)).toEqual(expect.arrayContaining([pdfRef, "library:artifact:" + pptxId]));

    const reopened = new Store(database);
    const storage = new ProjectStorage(reopened.db, root, profile);
    const pdf = await readFile(storage.savedArtifactPath(pdfId));
    const pptx = await readFile(storage.savedArtifactPath(pptxId));
    reopened.db.close();
    expect(String(pdf.subarray(0, 5))).toBe("%PDF-");
    const zip = await JSZip.loadAsync(pptx);
    const slides = await Promise.all(Object.values(zip.files)
      .filter(file => /^ppt\/slides\/slide\d+\.xml$/.test(file.name)).map(file => file.async("string")));
    expect(slides.length).toBeGreaterThan(deck.slides.length);
    expect(slides.join("")).toContain("<a:t>采购汇报演示</a:t>");
    expect(slides.join("")).toContain("<a:tbl>");
    expect(slides.join("")).toContain("供应商 30");
    if (process.env.STEPLUME_REPORT_QA_DIR) {
      const folder = process.env.STEPLUME_REPORT_QA_DIR;
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "report.pdf"), pdf);
      await writeFile(join(folder, "deck.pptx"), pptx);
    }

    for (const [id, bytes, filename] of [[pdfId, pdf, "copy.pdf"], [pptxId, pptx, "copy.pptx"]] as const) {
      const destination = join(root, filename);
      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, destination);
      await page.evaluate(artifact => window.desk.exportReport(artifact), id);
      expect((await readFile(destination)).equals(bytes)).toBe(true);
    }

    const read = await page.evaluate(params => window.desk.submitTask(params), {
      workspace, session: readingSession, mode: "ask", prompt: "读取已选 PDF 的第一页", bases: [], requestId: randomUUID(),
      taskReference: { kind: "artifact", id: pdfId },
    });
    await expect.poll(async () => page.evaluate(async id => (await window.desk.state()).runs.find(item => item.id === id)?.status, read.runId),
      { timeout: 30_000 }).toBe("completed");
    const finalRequest = JSON.parse(requests.at(-1) ?? "{}") as { messages?: Array<{ content?: Array<{ type: string; content?: unknown }> }> };
    const toolResults = finalRequest.messages?.flatMap(message => message.content ?? []).filter(block => block.type === "tool_result");
    expect(JSON.stringify(toolResults)).toContain(phrase);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await openSession();
    await expect(page.locator(".task-output-state").filter({ hasText: "已保存" })).toHaveCount(2);
    expect(step).toBe(6);
  } finally {
    await app?.close().catch(() => undefined);
    endpoint.closeAllConnections();
    await new Promise<void>(done => endpoint.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
