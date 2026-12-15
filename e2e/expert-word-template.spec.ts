import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { wordReport } from "../packages/agent-engine/office";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";

test("添加模板后在原会话启用专家并用模板交付报价 Word", async () => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-template-"));
  const profile = join(root, "profile");
  const quotes = join(root, "报价资料");
  const output = join(root, "成果");
  const name = "采购报价交付验收专家";
  const templateName = "验收报告模板.docx";
  const templatePath = join(root, templateName);
  const title = "采购报价交付验收报告";
  const prompt = `帮我创建一个「${name}」。用内置工具读取测试目录中两份 XLSX 的「报价」工作表。交期天数严格大于 30 才标为超期，等于 30 标为临界，空白标为待确认。报告列出供应商、设备、交期、文件名、工作表和单元格位置。使用我通过「添加模板或样例」提供的「${templateName}」生成 Word 报告。`;
  const rows = ["甲公司 打印机 30 临界 · 报价-A.xlsx 报价!C2", "乙公司 扫描仪 31 超期 · 报价-A.xlsx 报价!C3",
    "丙公司 路由器 25 正常 · 报价-B.xlsx 报价!C2", "丁公司 交换机 交期空白 待确认 · 报价-B.xlsx 报价!C3"];
  const instructions = "读取两份报价的报价工作表，严格按交期分为超期、临界和待确认，报告保留单元格位置。";
  const tools = ["read_excel", "create_word_report"];
  const oldMessage = `当前模板资源还是空的，请添加「${templateName}」。`;
  const assessment = [{ requirement: "读取两份报价并生成 Word", status: "conditional",
    detail: "由用户提供报价文件和 Word 模板。", tools }];
  const retryPatch = (expectedThreshold: number) => ({ name: "expert_draft_patch", args: {
    baseRevision: "2",
    patch: JSON.stringify({ skills: [{ id: "quote-check", name: "交期核验", instructions: "按 30 天核对交期。",
      tools: [], actions: [{ id: "quote_threshold", description: "返回验收阈值", language: "javascript",
        input: "空对象", output: "包含 threshold 的对象", script: "function run() { return { threshold: 30 }; }",
        cases: [{ input: {}, expected: { threshold: expectedThreshold } }] }] }] }),
    assessment: JSON.stringify(assessment),
  } });
  const steps: Array<string | { name: string; args: object }> = [
    { name: "expert_draft_get", args: {} },
    { name: "expert_draft_patch", args: {
      baseRevision: "1",
      patch: JSON.stringify({ name, description: "读取报价并核对交期", instructions, tools, wordTemplate: templateName }),
      assessment: JSON.stringify(assessment),
    } },
    retryPatch(29),
    retryPatch(31),
    retryPatch(30),
    oldMessage,
    { name: "read_excel", args: { path: "报价-A.xlsx", sheet: "报价" } },
    { name: "read_excel", args: { path: "报价-B.xlsx", sheet: "报价" } },
    // 故意省略 template，验证运行时会使用专家已绑定的模板。
    { name: "create_word_report", args: { title, content: rows.join("\n\n") } },
    "已生成采购报价交付验收报告。",
  ];
  let step = 0;
  const modelRequests: string[] = [];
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
    modelRequests.push(raw);
    const action = steps[step++] ?? "已结束。";
    const tool = typeof action !== "string";
    const delta = tool ? { role: "assistant", tool_calls: [{ index: 0, id: "call_" + randomUUID().replaceAll("-", ""),
      type: "function", function: { name: action.name, arguments: JSON.stringify(action.args) } }] }
      : { role: "assistant", content: action };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = { id: randomUUID(), object: "chat.completion.chunk", created: 1, model: input.model };
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: tool ? "tool_calls" : "stop" }])
      response.write("data: " + JSON.stringify({ ...chunk, choices: [{ index: 0, ...choice }] }) + "\n\n");
    response.end("data: [DONE]\n\n");
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await Promise.all([profile, quotes, output].map(path => mkdir(path, { recursive: true })));
    for (const [file, data] of [
      ["报价-A.xlsx", [["甲公司", "打印机", 30], ["乙公司", "扫描仪", 31]]],
      ["报价-B.xlsx", [["丙公司", "路由器", 25], ["丁公司", "交换机"]]],
    ] as const) {
      const book = new ExcelJS.Workbook();
      book.addWorksheet("报价").addRows([["供应商", "设备", "交期天数"], ...data.map(row => [...row])]);
      await book.xlsx.writeFile(join(quotes, file));
    }
    await writeFile(templatePath, await wordReport("报价验收模板\n{{title}} | {{date}}\n{{content}}"));
    const store = new Store(join(profile, "desktop.sqlite"));
    const workspace = store.workspace(quotes, "files");
    new ProjectStorage(store.db, root, profile).setDefault(output);
    store.db.close();

    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("无法启动测试模型");
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await page.evaluate(port => window.desk.configure({
      provider: "custom", model: "fixture", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: `http://127.0.0.1:${port}/v1` } },
    }), address.port);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, templatePath);

    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    const entry = page.locator(".entry .task-composer");
    await entry.getByRole("textbox").fill(prompt);
    await entry.getByRole("button", { name: "开始工作", exact: true }).click();
    const card = page.getByRole("dialog", { name: `启用专家「${name}」？` });
    const enable = card.getByRole("button", { name: "确认启用" });
    await expect(card.getByRole("status")).toHaveText(`待添加 Word 模板 · ${templateName}`, { timeout: 65_000 });
    await expect(enable).toBeDisabled();
    await expect(page.getByText(oldMessage, { exact: true })).toBeVisible();
    const verification = page.getByRole("region", { name: "草稿验证" });
    await expect(verification).toHaveCount(1);
    await expect(verification.getByRole("heading", { name: "草稿 r3 已保存", exact: true })).toBeVisible();
    await expect(verification.getByText("由用户提供报价文件和 Word 模板。", { exact: true })).toBeVisible();
    await expect(verification.getByText("脚本动作样例已通过 · 1 项", { exact: true }).first()).toBeVisible();
    await expect(verification.getByText(/样例 1 未通过/).first()).toBeHidden();
    await verification.getByText("查看验证过程 · 4 次提交", { exact: true }).click();
    await expect(verification.getByText("未保存", { exact: true })).toHaveCount(2);
    await expect(verification.getByText(/样例 1 未通过/).last()).toBeVisible();
    // 回复的复制/时间应排在启用确认卡之后，确认卡属于这条回复的结尾。
    const metaAfterCard = await page.evaluate(() => {
      const meta = document.querySelector(".turn .reply-meta");
      const confirmation = document.querySelector(".turn .task-confirmation");
      if (!meta || !confirmation) return null;
      return Boolean(meta.compareDocumentPosition(confirmation) & Node.DOCUMENT_POSITION_PRECEDING);
    });
    expect(metaAfterCard).toBe(true);

    const creation = await page.evaluate(async prompt => (await window.desk.state()).runs.find(run => run.prompt === prompt), prompt);
    if (!creation?.draftId) throw Error("缺少创建草稿");
    const draftId = creation.draftId;
    const { hostSessionId } = await page.evaluate(id => window.desk.expertDraft(id), draftId);
    if (!hostSessionId) throw Error("缺少创建会话关联");
    // 模拟旧版本留下的状态文件，数据库仍保留创建子会话与宿主的关联。
    const draftStatePath = join(profile, "experts", "drafts", draftId, "state.json");
    const saved = JSON.parse(await readFile(draftStatePath, "utf8"));
    delete saved.hostSessionId;
    await writeFile(draftStatePath, JSON.stringify(saved));
    const recovered = await page.evaluate(id => window.desk.expertDraftForSession(id), hostSessionId);
    expect(recovered?.hostSessionId).toBe(hostSessionId);
    expect(recovered?.revision).toBe(saved.revision);

    const add = page.getByRole("button", { name: "添加模板或样例" });
    await add.click();
    await expect(card.getByRole("status")).toHaveText(`已添加 Word 模板 · ${templateName}`);
    await expect(enable).toBeEnabled();
    await page.getByRole("button", { name: `移除 ${templateName}` }).click();
    await expect(card.getByRole("status")).toHaveText(`待添加 Word 模板 · ${templateName}`);
    await expect(enable).toBeDisabled();
    await add.click();
    await expect(enable).toBeEnabled();
    const draftTemplate = join(profile, "experts", "drafts", draftId, "resources", templateName);
    const originalTemplate = await readFile(draftTemplate);
    await writeFile(draftTemplate, "无效的 Word 模板");
    await enable.click();
    await expect(card.getByRole("alert")).toContainText(/启用专家失败。.*模板/);
    await expect(page.locator(".history").getByText(/已启用专家「/)).toHaveCount(0);
    await expect(enable).toBeEnabled();
    await writeFile(draftTemplate, originalTemplate);
    await enable.click();
    await expect(page.locator(".history").getByText(/已启用专家「/)).toBeVisible();

    const run = await page.evaluate(({ id, workspace }) => window.desk.submitTask({
      requestId: crypto.randomUUID(), mode: "do", approvalMode: "auto", expertId: id,
      workspace, prompt: "用这两份测试报价完成交付验收。", bases: [],
    }), { id: draftId, workspace });
    const result = () => page.evaluate(id => window.desk.state({ session: id, after: 0 }), run.sessionId);
    await expect.poll(async () => (await result()).runs.find(item => item.id === run.runId)?.status,
      { timeout: 55_000 }).toMatch(/^(completed|failed)$/);
    const finished = await result();
    const record = finished.runs.find(item => item.id === run.runId);
    expect(record?.status, record?.result).toBe("completed");
    const artifact = finished.events.find(item => item.run === run.runId && item.type === "artifact.created");
    if (!artifact) throw Error("报告成果缺失");
    const bytes = await page.evaluate(async id => Array.from((await window.desk.artifactBytes!(id)).buffer), artifact.ref);
    const xml = await (await JSZip.loadAsync(Uint8Array.from(bytes))).file("word/document.xml")!.async("string");
    expect(xml).toContain("报价验收模板");
    expect(xml).toContain(title);
    expect(xml).toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(xml).not.toMatch(/\{\{(?:title|date|content)\}\}/);
    for (const row of rows) expect(xml).toContain(row);
    expect(modelRequests.join("\n")).toContain("C3=31");
    expect(modelRequests.join("\n")).toContain("丁公司");
  } finally {
    await app?.close().catch(() => undefined);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
