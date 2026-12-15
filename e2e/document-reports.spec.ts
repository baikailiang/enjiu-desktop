import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import JSZip from "jszip";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";
import { readPdfPages } from "../packages/agent-engine/materials";
import { wordReport } from "../packages/agent-engine/office";

test("生成 PDF、PPTX 和 Word，验证保存、同页预览与跨任务读取", async () => {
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
  const legacy = store.begin({ workspace, prompt: "旧 Word 报告验收", requestId: randomUUID(), bases: [], mode: "ask" },
    undefined, undefined, undefined, id => projects.bind(id));
  const legacyId = randomUUID();
  const oldBody = JSON.stringify({ title: "《红楼梦》导读", sections: [
    { title: "作品简介", paragraphs: ["以贾府的兴衰为背景。"], bullets: ["主要人物"] },
  ] }) + "\n\n## 规则依据\n旧报告附注";
  store.log(legacy.id, "interaction.approval", "保存Word 报告？\n\n" + oldBody, "legacy-approval", "legacy-call");
  store.log(legacy.id, "interaction.closed", "已允许本次操作", "legacy-approval", "legacy-call");
  store.log(legacy.id, "interaction.approval", "是否发送附件？", "denied-approval");
  store.log(legacy.id, "interaction.closed", "已拒绝", "denied-approval");
  store.log(legacy.id, "interaction.approval", "是否读取补充资料？", "expired-approval");
  store.log(legacy.id, "interaction.closed", "等待超时", "expired-approval");
  store.log(legacy.id, "interaction.expert-options", JSON.stringify({ question: "要补充什么？", options: ["作品背景"] }), "answered-question");
  store.log(legacy.id, "interaction.closed", "已回答 · 作品背景 · 主要人物", "answered-question");
  store.log(legacy.id, "interaction.expert-scope", JSON.stringify({ coverage: "partial", assessment: [
    { requirement: "生成 Word 导读", status: "supported", detail: "可以整理正文并保存。" },
  ] }), "confirmed-scope");
  store.log(legacy.id, "interaction.closed", "已确认可行范围", "confirmed-scope");
  store.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES (?,?,?,'docx')").run(legacyId, legacy.id, oldBody);
  projects.record(legacyId, "Word 报告", "docx");
  store.db.prepare("UPDATE artifact_files SET name=? WHERE id=?").run(`Word 报告-${legacyId}.docx`, legacyId);
  store.log(legacy.id, "artifact.created", "Word 报告", legacyId, "legacy-call");
  const legacyPath = await projects.publish(legacyId);
  const legacyFile = await wordReport(oldBody);
  await writeFile(legacyPath, legacyFile);
  store.finish(legacy.id, "completed", "旧报告已生成。");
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
  let releaseFinalReply!: () => void;
  const finalReplyGate = new Promise<void>(resolve => { releaseFinalReply = resolve; });
  const requests: string[] = [];
  const endpoint = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (!body) { response.writeHead(404).end(); return; }
    requests.push(body);
    const { model } = JSON.parse(body);
    const lastArtifact = [...body.matchAll(/artifact:([a-f0-9-]{36})/g)].at(-1)?.[1];
    const actions: Array<{ name: string; input: object } | string> = [
      { name: "create_pdf_report", input: { content: JSON.stringify({ ...pdfReport, title: "拒绝样本" }) } },
      { name: "create_pdf_report", input: { content: JSON.stringify(pdfReport) } },
      { name: "create_pptx_report", input: { content: JSON.stringify(deck) } },
      { name: "create_word_report", input: { content: "# Word 报告\n没有主题的样例。" } },
      { name: "create_word_report", input: { content: JSON.stringify({ title: "采购说明", sections: [
        { title: "交付情况", paragraphs: ["Word 正文已经排版。"], bullets: ["核对交期"] },
      ] }) } },
      `三个文件已交付。\n\n[采购说明.docx](artifact:${lastArtifact})`,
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
    if (!tool && action.startsWith("三个文件已交付。")) {
      const first = "三个文件已交付。";
      emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: first } });
      await finalReplyGate;
      emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: action.slice(first.length) } });
    } else {
      emit("content_block_delta", { index: 0, delta: tool
        ? { type: "input_json_delta", partial_json: JSON.stringify(action.input) } : { type: "text_delta", text: action } });
    }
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
    await page.locator(".app-body").waitFor();
    await page.evaluate(() => window.desk.configure({
      provider: "deepseek-official", model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "",
    }));
    await page.locator(".recent-list").getByRole("button", { name: "旧 Word 报告验收", exact: true }).click();
    const legacyCard = page.locator('[data-interaction-id="legacy-approval"]');
    await expect(legacyCard.getByRole("heading", { name: "生成「《红楼梦》导读」？" })).toBeVisible();
    await expect(legacyCard.getByText("已允许本次操作")).toHaveCount(1);
    await legacyCard.getByRole("button", { name: "预览报告内容" }).click();
    await expect(legacyCard.getByRole("heading", { name: "作品简介" })).toBeVisible();
    await expect(legacyCard.getByText("已允许本次操作")).toHaveCount(1);
    await expect(legacyCard).not.toContainText('"sections"');
    await legacyCard.getByRole("button", { name: "收起预览" }).click();
    await expect(legacyCard.getByRole("heading", { name: "作品简介" })).toHaveCount(0);
    for (const [id, status] of [["denied-approval", "已拒绝"], ["expired-approval", "等待超时"]]) {
      const card = page.locator(`[data-interaction-id="${id}"]`);
      await expect(card.getByText(status)).toHaveCount(1);
      await expect(card.getByRole("button")).toHaveCount(0);
    }
    const question = page.locator('[data-interaction-id="answered-question"]');
    await expect(question.getByText("已回答")).toHaveCount(1);
    await question.getByRole("button", { name: "查看详情" }).click();
    await expect(question.getByText("作品背景 · 主要人物", { exact: false })).toBeVisible();
    const scope = page.locator('[data-interaction-id="confirmed-scope"]');
    await expect(scope.getByText("已确认可行范围")).toHaveCount(1);
    await scope.getByRole("button", { name: "查看详情" }).click();
    await expect(scope.getByText("可以整理正文并保存。")).toBeVisible();
    await page.locator(".task-output").getByRole("button", { name: "《红楼梦》导读", exact: true }).click();
    const legacyPanel = page.getByRole("complementary", { name: "预览 《红楼梦》导读" });
    await expect(legacyPanel.getByText("《红楼梦》导读.docx", { exact: true })).toBeVisible();
    await expect(legacyPanel.getByText("以贾府的兴衰为背景。", { exact: true })).toBeVisible();
    const legacyExport = join(root, "旧报告副本.docx");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async (_window, options) => {
        if (options?.defaultPath !== "《红楼梦》导读.docx") throw Error("历史 Word 的默认文件名未恢复");
        return { canceled: false, filePath };
      };
    }, legacyExport);
    await page.evaluate(id => window.desk.exportReport(id), legacyId);
    const exportedLegacy = await (await JSZip.loadAsync(await readFile(legacyExport))).file("word/document.xml")!.async("string");
    expect(exportedLegacy).toContain("以贾府的兴衰为背景。");
    expect(exportedLegacy).not.toContain("&quot;sections&quot;");
    expect((await readFile(legacyPath)).equals(legacyFile)).toBe(true);
    const openSession = () => page.locator(".recent-list").getByRole("button", { name: "文件产出验收", exact: true }).click();
    await openSession();
    const input = page.getByRole("textbox", { name: "继续任务" });
    await input.fill("请生成 PDF、PowerPoint 和 Word 文件");
    await expect(input).toHaveText("请生成 PDF、PowerPoint 和 Word 文件");
    await input.press("Enter");
    const taskRun = () => page.evaluate(async () => (await window.desk.state()).runs.find(run => run.prompt === "请生成 PDF、PowerPoint 和 Word 文件"));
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
    const wordApproval = approval.filter({ hasText: "生成「采购说明」？" });
    await wordApproval.getByText("预览报告内容").click();
    await expect(wordApproval.getByRole("heading", { name: "交付情况" })).toBeVisible();
    await expect(wordApproval).not.toContainText('"sections"');
    await wordApproval.getByRole("button", { name: "允许本次生成" }).click();
    await expect(page.locator("[data-live-answer]")).toHaveText("三个文件已交付。");
    await expect(page.locator(".turn-result").getByText("三个文件已交付。", { exact: true })).toHaveCount(0);
    releaseFinalReply();
    await expect.poll(async () => (await taskRun())?.status, { timeout: 30_000 }).toMatch(/^(completed|failed|interrupted)$/);
    const finalState = await taskRun();
    expect(finalState?.status, finalState?.result).toBe("completed");
    await expect(page.locator(".turn-result").getByText("三个文件已交付。", { exact: true })).toBeVisible();
    await expect(page.locator("[data-live-answer]")).toHaveCount(0);
    await expect(page.locator(".task-output")).toHaveCount(3);

    const content = page.locator(".shell-content");
    const width = (await content.boundingBox())!.width;
    await input.fill("保留这份输入草稿");
    await page.locator(".turn-result").getByRole("button", { name: "采购说明.docx" }).click();
    const panel = page.getByRole("complementary", { name: "预览 采购说明" });
    await expect(panel).toBeVisible();
    await expect(panel.getByText("Word 正文已经排版。", { exact: true })).toBeVisible();
    expect((await content.boundingBox())!.width).toBeLessThan(width);
    await expect(input).toHaveText("保留这份输入草稿");
    await panel.getByRole("button", { name: "关闭预览" }).click();
    await expect(panel).toHaveCount(0);
    expect((await content.boundingBox())!.width).toBe(width);
    await page.locator(".task-output").getByRole("button", { name: "采购说明", exact: true }).click();
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);

    const products = await page.evaluate(async runId => (await window.desk.state()).events.filter(event => event.run === runId && event.type === "artifact.created"), finalState!.id);
    pdfId = products.find(event => event.text === "PDF 报告")!.ref;
    const pptxId = products.find(event => event.text === "PowerPoint 演示文稿")!.ref;
    const wordId = products.find(event => event.text === "Word 报告")!.ref;
    const pdfRef = "library:artifact:" + pdfId;
    const previewBytes = await page.evaluate(async ref => Array.from((await window.desk.library.bytes(ref)).buffer), pdfRef);
    const chapterTitles = await page.evaluate(() => window.desk.library.list({ source: "artifacts" }));
    expect(chapterTitles.entries.map(item => item.ref)).toEqual(expect.arrayContaining([pdfRef, "library:artifact:" + pptxId]));

    const reopened = new Store(database);
    const storage = new ProjectStorage(reopened.db, root, profile);
    const pdfPath = storage.savedArtifactPath(pdfId);
    const pdf = await readFile(pdfPath);
    const pptx = await readFile(storage.savedArtifactPath(pptxId));
    const wordPath = storage.savedArtifactPath(wordId);
    const word = await readFile(wordPath);
    expect(basename(wordPath)).toBe("采购说明.docx");
    reopened.db.close();
    expect(String(pdf.subarray(0, 5))).toBe("%PDF-");
    expect(Buffer.from(previewBytes).equals(pdf)).toBe(true);
    const preview = await readPdfPages(dirname(pdfPath), basename(pdfPath));
    expect(preview.pageCount).toBeGreaterThan(1);
    expect(preview.pages[0].text).toContain(phrase);
    expect(preview.pages[1].text).toContain("供应商");
    expect(preview.pages.map(item => item.text).join(" ")).toContain("样本供应商 72");
    const zip = await JSZip.loadAsync(pptx);
    const slides = await Promise.all(Object.values(zip.files)
      .filter(file => /^ppt\/slides\/slide\d+\.xml$/.test(file.name)).map(file => file.async("string")));
    expect(slides.length).toBeGreaterThan(deck.slides.length);
    expect(slides.join("")).toContain("<a:t>采购汇报演示</a:t>");
    expect(slides.join("")).toContain("<a:tbl>");
    expect(slides.join("")).toContain("供应商 30");
    const wordXml = await (await JSZip.loadAsync(word)).file("word/document.xml")!.async("string");
    expect(wordXml).toContain("Word 正文已经排版。");
    expect(wordXml).not.toContain("&quot;sections&quot;");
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
    await expect(page.locator(".task-output").getByRole("button", { name: "采购说明", exact: true })).toBeVisible();
    expect(step).toBe(8);
  } finally {
    releaseFinalReply();
    await app?.close().catch(() => undefined);
    endpoint.closeAllConnections();
    await new Promise<void>(done => endpoint.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
