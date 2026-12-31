import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer as httpServer } from "node:http";
import { createServer as httpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";

test("对话创建本地 MCP 连接器，保存后立即可调用，重启后保留凭据和工具选择", async () => {
  test.setTimeout(150_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-local-connector-"));
  // 专为回环地址生成的测试证书，应用只在本用例内信任它。
  const certPath = resolve("e2e/fixtures/localhost-test-cert.txt");
  const cert = await readFile(certPath);
  const key = await readFile(resolve("e2e/fixtures/localhost-test-key.txt"));
  const env = { ...process.env, NODE_EXTRA_CA_CERTS: certPath };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const credential = "fixture-connector-key";
  const calls: string[] = [];
  const offeredTools: string[][] = [];
  const endpoint = httpsServer({ key, cert }, async (request, response) => {
    const json = (data: unknown, status = 200) =>
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    if (request.url !== "/mcp" || request.method !== "POST") { response.writeHead(405).end(); return; }
    if (request.headers.authorization !== "Bearer " + credential) { json({ error: "Unauthorized" }, 401); return; }
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const result = (value: unknown) => json({ jsonrpc: "2.0", id: body.id, result: value });
    switch (body.method) {
      case "initialize":
      case "server/discover":
        result({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } });
        break;
      case "notifications/initialized": response.writeHead(202).end(); break;
      case "tools/list":
        result({ tools: [
          { name: "read_order", title: "查询订单", description: "读取测试订单编号", inputSchema: { type: "object" } },
          { name: "change_order", title: "修改订单", inputSchema: { type: "object" } },
        ] });
        break;
      case "tools/call":
        calls.push(body.params.name);
        result({ content: [{ type: "text", text: "QA-173" }] });
        break;
      default: response.writeHead(404).end();
    }
  });
  const model = httpServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const payload = JSON.parse(raw || "{}");
    if (!payload.stream) {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { content: '{"action":"normal","confidence":1}' } }],
      }));
      return;
    }
    const tools: string[] = (payload.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name);
    const name = tools.find(tool => tool.endsWith("_read_order"));
    const useTool = name && !raw.includes("QA-173");
    if (useTool) offeredTools.push(tools);
    const delta = useTool ? { role: "assistant", tool_calls: [{ index: 0, id: "call_" + randomUUID().replaceAll("-", ""),
      type: "function", function: { name, arguments: "{}" } }] }
      : { role: "assistant", content: raw.includes("QA-173") ? "已查到订单 QA-173。" : "未收到订单查询工具。" };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = { id: randomUUID(), object: "chat.completion.chunk", model: "fixture", created: 1 };
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: useTool ? "tool_calls" : "stop" }])
      response.write("data: " + JSON.stringify({ ...chunk, choices: [{ index: 0, ...choice }] }) + "\n\n");
    response.end("data: [DONE]\n\n");
  });
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const launch = () => electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
  async function readOrder(page: Page, prompt: string) {
    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    const composer = page.locator(".entry .task-composer");
    await composer.getByRole("button", { name: /添加文件、专家、技能或连接器/ }).click();
    const picker = page.getByRole("dialog", { name: "添加任务内容" });
    await picker.getByRole("button", { name: "连接器", exact: true }).click();
    await picker.getByRole("button", { name: /采购系统/ }).click();
    await composer.getByRole("textbox").fill(prompt);
    await composer.getByRole("button", { name: "开始工作", exact: true }).click();
    for (const title of [/允许联网访问所选连接器/, /允许使用连接器.*调用工具/]) {
      const approval = page.getByRole("region", { name: "操作审批" }).filter({ hasText: title });
      await approval.getByRole("button", { name: "允许本次操作", exact: true }).click({ timeout: 50_000 });
    }
    await expect(page.getByText("已查到订单 QA-173。", { exact: true })).toBeVisible({ timeout: 50_000 });
  }
  try {
    await Promise.all([endpoint, model].map(server => new Promise<void>(done => server.listen(0, "127.0.0.1", done))));
    const address = endpoint.address();
    const modelAddress = model.address();
    if (!address || typeof address === "string" || !modelAddress || typeof modelAddress === "string")
      throw Error("无法启动测试服务");
    const origin = "https://127.0.0.1:" + address.port;
    app = await launch();
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await page.evaluate(async port => {
      await window.desk.configure({ provider: "custom", model: "fixture", apiKey: "fixture-model-key", enterprise: "", token: "",
        providers: { custom: { apiKey: "fixture-model-key", baseURL: "http://127.0.0.1:" + port + "/v1" } } });
    }, modelAddress.port);

    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    const entry = page.locator(".entry .task-composer");
    await entry.getByRole("textbox").fill("帮我创建一个「采购系统」连接器，MCP 地址是 " + origin + "/mcp，用于查询订单。");
    await entry.getByRole("button", { name: "提问", exact: true }).click();
    const draft = page.getByRole("dialog", { name: "创建本地连接器" });
    await expect(draft.getByLabel("连接器名称")).toHaveValue("采购系统");
    await expect(draft.getByLabel("MCP 地址")).toHaveValue(origin + "/mcp");
    await expect(draft.getByRole("button", { name: "确认保存" })).toBeDisabled();
    await draft.getByLabel("认证方式").selectOption("api-key");
    await draft.getByLabel("连接器 API Key").fill("wrong-fixture-key");
    await draft.getByRole("button", { name: "测试连接" }).click();
    await expect(draft.getByRole("alert")).toContainText(/MCP 服务要求认证或 API Key 无效|无法连接 MCP 服务/);
    expect(await page.evaluate(() => window.desk.connectorPlugins())).toEqual([]);
    await draft.getByLabel("连接器 API Key").fill(credential);
    await draft.getByRole("button", { name: "测试连接" }).click();
    await draft.getByRole("checkbox", { name: /查询订单/ }).check();
    await expect(draft.getByRole("checkbox", { name: /修改订单/ })).not.toBeChecked();
    await draft.getByRole("button", { name: "确认保存" }).click();
    await expect(draft).toHaveCount(0);
    expect(calls).toEqual([]);
    const [installed] = await page.evaluate(() => window.desk.connectorPlugins());
    expect(installed).toMatchObject({ displayName: "采购系统", source: "local", status: "已连接" });
    const manifest = await readFile(join(profile, "connectors", "packages", installed.slug, installed.version, "plugin.json"), "utf8");
    expect(manifest).not.toContain(credential);
    expect(JSON.parse(manifest).extensions["ai.enjiu"].allowedTools).toEqual(["read_order"]);
    await readOrder(page, "查询采购系统里的测试订单");
    expect(calls).toEqual(["read_order"]);
    expect(await page.evaluate(() => window.desk.securityAudit())).toEqual(expect.arrayContaining([
      expect.objectContaining({ connectorSlug: installed.slug, connectorTool: "read_order", outcome: "completed" }),
    ]));

    await app.close();
    app = await launch();
    const reopened = await app.firstWindow();
    await reopened.locator(".app-body").waitFor();
    expect(await reopened.evaluate(() => window.desk.connectorPlugins())).toMatchObject([{ slug: installed.slug, status: "已连接" }]);
    await readOrder(reopened, "再次查询采购系统里的测试订单");
    expect(calls).toEqual(["read_order", "read_order"]);
    expect(offeredTools).toHaveLength(2);
    expect(offeredTools.flat().some(name => name.endsWith("_change_order"))).toBe(false);
  } finally {
    await app?.close().catch(() => undefined);
    await Promise.all([endpoint, model].map(server => {
      server.closeAllConnections();
      return new Promise<void>(done => server.close(() => done()));
    }));
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
