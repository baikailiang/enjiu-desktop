import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import ExcelJS from "exceljs";

test("任务和聊天从正文授权资料，随后用内置工具读取文件与目录", async () => {
  test.setTimeout(240_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-typed-materials-"));
  const profile = join(root, "profile");
  const materials = join(root, "报价 资料");
  const note = join(materials, "期限 说明.txt");
  const secret = join(materials, "未授权.txt");
  const quote = (value: string) => `\`${value}\``;
  const streams: string[] = [];
  type Call = { name: string; args: Record<string, unknown> };
  const actions: Array<(request: string) => string | Call> = [
    raw => ({ name: "read_excel", args: { path: raw.match(/file:[a-f0-9-]{36}/i)?.[0], sheet: "报价" } }),
    raw => ({ name: "read_excel", args: { path: [...new Set(raw.match(/file:[a-f0-9-]{36}/gi))][1], sheet: "报价" } }),
    () => ({ name: "read_text", args: { path: secret } }),
    () => "两份报价已读取完毕。",
    raw => ({ name: "read_text", args: { path: raw.match(/file:[a-f0-9-]{36}/i)?.[0] } }),
    () => "聊天已读取期限说明。",
    () => ({ name: "list_materials", args: {} }),
    raw => ({ name: "read_text", args: { path: `${raw.match(/local:[a-f0-9-]{36}/i)?.[0]}/期限 说明.txt` } }),
    () => "聊天已浏览并读取目录。",
    () => ({ name: "list_materials", args: {} }),
    () => "聊天已直接浏览目录。",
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
    streams.push(raw);
    const action = actions[step++]?.(raw) ?? "已完成。";
    const isTool = typeof action !== "string";
    const delta = isTool ? { role: "assistant", tool_calls: [{ index: 0, id: "call_" + randomUUID().replaceAll("-", ""),
      type: "function", function: { name: action.name, arguments: JSON.stringify(action.args) } }] }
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
    await mkdir(materials);
    await writeFile(note, "内部期限为 45 天。", "utf8");
    await writeFile(secret, "超出本轮范围的第三份文件。", "utf8");
    for (const [name, days] of [["报价-A.xlsx", 31], ["报价-B.xlsx", 30]] as const) {
      const book = new ExcelJS.Workbook();
      book.addWorksheet("报价").addRows([["供应商", "设备", "交期天数"], ["甲公司", "打印机", days]]);
      await book.xlsx.writeFile(join(materials, name));
    }
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("测试服务未启动");
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await page.evaluate(port => window.desk.configure({ provider: "custom", model: "typed-materials", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: `http://127.0.0.1:${port}/v1` } } }), address.port);

    const entry = page.locator(".entry .task-composer");
    const card = () => page.getByRole("region", { name: "资料授权" });
    const openEntry = async (mode: "任务" | "聊天", prompt: string) => {
      await page.getByRole("button", { name: `新建${mode}`, exact: true }).click();
      await entry.getByRole("textbox").fill(prompt);
    };
    const send = (mode: "任务" | "聊天") => entry.getByRole("button", { name: mode === "任务" ? "开始工作" : "提问", exact: true }).click();
    const choose = async (label: string) => {
      await entry.locator(".task-approval-trigger").click();
      await page.getByRole("menuitemradio", { name: new RegExp(label) }).click();
    };
    const snapshot = () => page.evaluate(() => window.desk.state());
    const expectReply = async (message: string) => {
      try {
        await expect(page.getByText(message, { exact: true })).toBeVisible({ timeout: 85_000 });
      } catch (error) {
        const state = await snapshot();
        await test.info().attach("任务事件", { contentType: "application/json", body: JSON.stringify({ modelSteps: step,
          runs: state.runs.map(({ id, status }) => ({ id, status })),
          events: state.events.filter(item => /^(tool|run|runtime)\./.test(item.type)).map(({ type, text }) => ({ type, text })) }) });
        throw error;
      }
    };

    await openEntry("任务", `核对 ${quote(materials)} 下的 报价-A.xlsx 和 报价-B.xlsx 的「报价」工作表。`);
    await send("任务");
    await expect(card().getByRole("button", { name: "允许读取" })).toBeVisible({ timeout: 35_000 });
    await expect(card()).toContainText("报价-A.xlsx");
    await expect(card()).toContainText("报价-B.xlsx");
    await expect(card()).not.toContainText("未授权.txt");
    expect(streams).toHaveLength(0);
    await card().getByRole("button", { name: "允许读取" }).click();
    await expectReply("两份报价已读取完毕。");
    expect(streams[1]).toContain("C2=31");
    expect(streams[2]).toContain("C2=30");
    expect(streams[3]).not.toContain("超出本轮范围的第三份文件");
    const task = (await snapshot()).runs.find(run => run.prompt.includes("报价-A.xlsx"));
    expect((await snapshot()).events.filter(e => e.run === task?.id && e.type === "tool.failed").map(e => e.text)).toEqual([
      expect.stringContaining("read_text"),
    ]);

    await openEntry("聊天", `先核对这份期限要求 ${quote(note)}`);
    await send("聊天");
    await card().getByRole("button", { name: "拒绝" }).click();
    await expect(page.getByText(/操作未获批准/)).toBeVisible();
    expect(streams).toHaveLength(4);

    await openEntry("聊天", `读取 ${quote(note)}`);
    await choose("自动审批");
    await send("聊天");
    await expectReply("聊天已读取期限说明。");
    await expect(card()).toHaveCount(0);
    expect(streams[5]).toContain("内部期限为 45 天");

    await openEntry("聊天", `浏览本地文件夹 ${quote(materials)}`);
    await send("聊天");
    await expect(card()).toContainText("文件夹");
    await card().getByRole("button", { name: "允许读取" }).click();
    await expectReply("聊天已浏览并读取目录。");
    expect(streams[8]).toContain("内部期限为 45 天");

    await openEntry("聊天", `列出 ${quote(materials)} 的资料`);
    await choose("完全访问");
    await page.getByRole("dialog", { name: "完全访问授权" }).getByRole("button", { name: "允许直接读取" }).click();
    await expect(entry.locator(".task-approval-trigger")).toHaveText("完全访问");
    await send("聊天");
    await expectReply("聊天已直接浏览目录。");
    await expect(card()).toHaveCount(0);
    expect(JSON.parse(streams[9]).tools.map((tool: { function: { name: string } }) => tool.function.name)).not.toContain("task_command");
    const chatComposer = page.locator(".session .task-composer");
    const chatApproval = chatComposer.locator(".task-approval-trigger");
    await page.locator(".recent-list").getByText(/^读取 /).click();
    await chatComposer.getByRole("textbox").fill(`再核对 ${quote(note)}`);
    await expect(chatApproval).toHaveText("自动审批");
    await page.locator(".recent-list").getByText(/^列出 /).click();
    await chatComposer.getByRole("textbox").fill(`再核对 ${quote(note)}`);
    await expect(chatApproval).toHaveText("完全访问");
    await openEntry("聊天", `读取 ${quote(note)}`);
    await expect(entry.locator(".task-approval-trigger")).toHaveText("每次询问");
    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    await expect(entry.locator(".task-approval-trigger")).toHaveText("每次询问");
    await expect(page.evaluate(async () => {
      const token = await window.desk.requestFullAccess(undefined, "local-read");
      return window.desk.submitTask({ requestId: crypto.randomUUID(), prompt: "任务授权用途检查", mode: "do",
        approvalMode: "full", bases: [] }, token ?? undefined);
    })).rejects.toThrow(/重新选择「完全访问」/);

    await openEntry("任务", `读取 ${quote(join(materials, "缺失.xlsx"))}`);
    await send("任务");
    await expect(page.getByRole("alert")).toContainText("找不到本地资料或没有读取权限：缺失.xlsx");
    await entry.getByRole("textbox").fill(`核对替换前选择的 ${quote(note)}`);
    await send("任务");
    await expect(card().getByRole("button", { name: "允许读取" })).toBeVisible();
    await rename(note, join(materials, "旧期限.txt"));
    await writeFile(note, "新文件内容。", "utf8");
    await card().getByRole("button", { name: "允许读取" }).click();
    await expect(page.getByText(/本地资料已被移动或替换/)).toBeVisible();
    expect(streams).toHaveLength(11);
  } finally {
    await app?.close().catch(() => undefined);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
