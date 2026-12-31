import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect as baseExpect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { createConnectorInstaller } from "../apps/desktop/connector-installer";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { SecurityPolicy } from "../packages/agent-engine/security-policy";
import { Store } from "../packages/agent-engine/store";

const expect = baseExpect.configure({ timeout: 45_000 });

test("安全中心搜索与多选，真实任务拦截及解除，按审计预选和设备只读", async () => {
  test.setTimeout(170_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-tool-picker-"));
  const profile = join(root, "profile"), files = join(root, "files");
  await Promise.all([profile, files].map(path => mkdir(path)));
  const store = new Store(join(profile, "desktop.sqlite"));
  const projects = new ProjectStorage(store.db, root, profile);
  const security = new SecurityPolicy(store.db);
  security.save({ protectedDirectories: [], blockedSites: [], blockedTools: ["legacy_old_tool"], disableFullAccess: false });
  const workspace = store.workspace(files);
  const seeded = store.begin({ workspace, requestId: randomUUID(), prompt: "工具选择器验收", bases: [], mode: "ask" },
    undefined, undefined, undefined, id => projects.bind(id));
  store.finish(seeded.id, "completed", "验收资料已就绪");
  store.db.close();

  const book = new ExcelJS.Workbook(), worksheet = book.addWorksheet("采购");
  worksheet.addRow(["项目", "金额"]);
  worksheet.addRow(["验收单元格", 42]);
  await book.xlsx.writeFile(join(files, "采购.xlsx"));
  const installer = createConnectorInstaller(join(profile, "connectors"));
  for (const [slug, name] of [["fixture-one", "台账一"], ["fixture-two", "台账二"]]) {
    const zip = new JSZip();
    zip.file("plugin.json", JSON.stringify({ name: slug, version: "1.0.0", description: "测试用台账",
      extensions: { "ai.enjiu": { displayName: name, auth: { type: "none" }, allowedTools: ["list_items"] } } }));
    zip.file("mcp.json", JSON.stringify({ mcpServers: { [slug]: { type: "http", url: "https://example.com/mcp" } } }));
    await installer.install({ bytes: await zip.generateAsync({ type: "uint8array" }) });
  }

  const toolReplies: string[] = [];
  const prefix = "安全工具实际调用";
  const server = createServer(async (request, response) => {
    if (request.url !== "/v1/chat/completions") { response.writeHead(404).end(); return; }
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const messages = body.messages as Array<{ role: string; content: unknown }>;
    const start = messages.findLastIndex(item => item.role === "user" && JSON.stringify(item.content).includes(prefix));
    const lastTool = start < 0 ? undefined : messages.slice(start + 1).findLast(item => item.role === "tool");
    if (lastTool) toolReplies.push(JSON.stringify(lastTool.content));
    const call = start >= 0 && !lastTool;
    const delta = call ? { role: "assistant", tool_calls: [{
      index: 0, id: "call_" + randomUUID().replaceAll("-", ""), type: "function",
      function: { name: "read_excel", arguments: JSON.stringify({ path: "采购.xlsx", sheet: "采购", range: "A1:B2" }) },
    }] } : { role: "assistant", content: lastTool ? "工具结果已核对。" : "就绪。" };
    const base = { id: randomUUID(), object: "chat.completion.chunk", created: 1, model: "tool-picker-fixture" };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: call ? "tool_calls" : "stop" }])
      response.write("data: " + JSON.stringify({ ...base, choices: [{ index: 0, ...choice }] }) + "\n\n");
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("模型夹具启动失败");
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow({ timeout: 60_000 });
    await page.locator(".app-body").waitFor();
    page.setDefaultTimeout(45_000);
    await page.evaluate(port => window.desk.configure({
      provider: "custom", model: "tool-picker-fixture", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1:" + port + "/v1" } },
    }), address.port);
    async function settings() {
      await page.getByRole("button", { name: "测试用户 · 个人工作台" }).click();
      await page.getByRole("menuitem", { name: "设置", exact: true }).click();
      await page.getByRole("button", { name: "安全中心", exact: true }).click();
    }
    const savedRules = () => page.evaluate(() => window.desk.securityRules());
    await settings();
    const list = page.getByRole("region", { name: "已禁止的工具" });
    await expect(list).toContainText("legacy_old_tool");
    await page.getByRole("button", { name: "添加禁止工具", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "添加禁止工具" });
    const search = picker.getByRole("textbox", { name: "搜索工具" });
    await search.fill("Excel");
    const excel = picker.getByRole("checkbox", { name: "读取 Excel", exact: true });
    await expect(excel).toBeVisible();
    await search.fill("read_excel");
    await excel.check();
    await search.fill("PowerShell");
    await picker.getByRole("checkbox", { name: "执行 PowerShell", exact: true }).check();
    await search.fill("list_items");
    await picker.getByRole("checkbox", { name: "台账一 / list_items", exact: true }).check();
    await expect(picker.getByRole("checkbox", { name: "台账二 / list_items", exact: true })).not.toBeChecked();
    await expect(picker.getByRole("region", { name: "本次添加" })).toContainText("本次添加 3 项");
    await picker.getByRole("button", { name: "确认添加" }).click();
    await expect.poll(async () => (await savedRules()).blockedTools).toEqual(["legacy_old_tool", "read_excel", "task_command"]);
    expect((await savedRules()).blockedConnectorTools).toEqual([{ connectorSlug: "fixture-one", toolName: "list_items" }]);

    await page.getByRole("button", { name: "高级编辑", exact: true }).click();
    const advanced = page.getByRole("dialog", { name: "高级编辑禁止工具" });
    const editor = advanced.getByRole("textbox", { name: "工具标识", exact: true });
    await expect(advanced.getByRole("region", { name: "标识匹配预览" })).toContainText("保留旧规则");
    await editor.fill(await editor.inputValue() + "\nread_exel");
    await expect(advanced.getByRole("region", { name: "标识匹配预览" })).toContainText("未知标识");
    await expect(advanced.getByRole("button", { name: "保存工具规则" })).toBeDisabled();
    await advanced.getByRole("button", { name: "取消", exact: true }).click();

    async function readWorkbook(suffix: string, expectedEvent: string) {
      await page.getByRole("button", { name: "返回应用" }).click();
      await page.locator(".recent-list").getByRole("button", { name: "工具选择器验收", exact: true }).click();
      const input = page.getByRole("textbox", { name: "继续任务" });
      const prompt = prefix + suffix;
      await input.fill(prompt);
      await input.press("Enter");
      await expect.poll(() => page.evaluate(async ({ prompt, expectedEvent }) => {
        const { runs, events } = await window.desk.state();
        const run = runs.find(item => item.prompt === prompt);
        return run?.status === "completed" && events.some(entry => entry.run === run.id &&
          entry.type === expectedEvent && entry.text.includes("read_excel"));
      }, { prompt, expectedEvent }), { timeout: 65_000 }).toBe(true);
    }

    await readWorkbook("，第一次读取", "tool.failed");
    expect(toolReplies.at(-1)).toContain("命中禁止工具规则");
    await settings();
    await expect(list).toContainText("读取 Excel");
    const audit = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "操作审计" }) });
    await audit.getByRole("textbox", { name: "搜索安全审计" }).fill("read_excel");
    await expect(audit).toContainText("命中禁止工具规则");
    await expect(audit.getByText("已禁止", { exact: true }).first()).toBeVisible();
    await list.getByRole("button", { name: "解除禁止 读取 Excel", exact: true }).click();
    await expect.poll(async () => (await savedRules()).blockedTools).toEqual(["legacy_old_tool", "task_command"]);
    await readWorkbook("，解除后读取", "tool.finished");
    expect(toolReplies.at(-1)).toContain("验收单元格");

    await settings();
    await audit.getByRole("textbox", { name: "搜索安全审计" }).fill("read_excel");
    await audit.getByRole("button", { name: "禁止此工具", exact: true }).first().click();
    await expect(picker.getByRole("region", { name: "本次添加" })).toContainText("读取 Excel");
    await picker.getByRole("button", { name: "确认添加" }).click();
    await expect.poll(async () => (await savedRules()).blockedTools).toContain("read_excel");

    // Exercise managed rendering in this isolated app without changing the machine registry.
    const current = await savedRules();
    await page.getByRole("button", { name: "返回应用" }).click();
    await app.evaluate(({ ipcMain }, rules) => {
      ipcMain.removeHandler("security:rules");
      ipcMain.handle("security:rules", () => ({ ...rules, managed: true }));
    }, current);
    await settings();
    await expect(page.getByRole("button", { name: "添加禁止工具", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "高级编辑", exact: true })).toBeDisabled();
    await expect(list.getByRole("button", { name: "解除禁止 读取 Excel", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "浏览工具", exact: true }).click();
    const browse = page.getByRole("dialog", { name: "浏览工具" });
    await browse.getByRole("textbox", { name: "搜索工具" }).fill("read_excel");
    await expect(browse.getByRole("checkbox", { name: "读取 Excel", exact: true })).toBeDisabled();
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
