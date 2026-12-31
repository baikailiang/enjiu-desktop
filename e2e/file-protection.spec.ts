import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { Store } from "../packages/agent-engine/store";

test("任务覆盖前展示路径和备份原因，安全中心保留审批记录并可恢复原版", async () => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-overwrite-e2e-"));
  const profile = join(root, "profile");
  const work = join(root, "work");
  const name = "采购台账.csv";
  const target = join(work, name);
  const original = "货品,数量\n订书机,1\n";
  const updated = "货品,数量\n订书机,3\n";
  const prompt = "把采购台账的数量改成三";
  await mkdir(profile);
  await mkdir(work);
  await writeFile(target, original);
  const store = new Store(join(profile, "desktop.sqlite"));
  const workspace = store.workspace(work, "files");
  const run = store.begin({ workspace, prompt: "采购台账验收", requestId: randomUUID(), bases: [], mode: "do", approvalMode: "auto" });
  store.finish(run.id, "completed", "准备完成");
  store.db.close();

  const toolIds = [randomUUID(), randomUUID()];
  const requests: Array<{ availableTools?: string[]; hasPrompt: boolean; toolResults: unknown[] }> = [];
  const endpoint = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (!body) { response.writeHead(404).end(); return; }
    const { model, messages, tools } = JSON.parse(body) as {
      model: string;
      messages?: Array<{ content: string | Array<{ type: string; tool_use_id?: string }> }>;
      tools?: Array<{ name?: string; function?: { name: string } }>;
    };
    const blocks = messages?.flatMap(message => Array.isArray(message.content) ? message.content : [])
      .filter(block => block.type === "tool_result") ?? [];
    const results = new Set(blocks.map(block => block.tool_use_id));
    const availableTools = tools?.flatMap(tool => tool.name ?? tool.function?.name ?? []);
    const hasPrompt = JSON.stringify(messages ?? []).includes(prompt);
    requests.push({ availableTools, hasPrompt, toolResults: blocks });
    const toolId = hasPrompt && availableTools?.includes("task_file")
      ? toolIds.find(id => !results.has(id))
      : undefined;
    const tool = Boolean(toolId);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit("message_start", { message: { id: randomUUID(), type: "message", role: "assistant", model,
      content: [], stop_reason: null, usage: { input_tokens: 8, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: tool
      ? { type: "tool_use", id: toolId, name: "task_file", input: {} } : { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: tool
      ? { type: "input_json_delta", partial_json: JSON.stringify({ action: "write", path: name, content: updated }) }
      : { type: "text_delta", text: "已更新采购台账。" } });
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
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const folder = join(profile, "dsh", workspace, run.session, "profiles", "sdk-minimal");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "cordis.patch.yml"), JSON.stringify([{
      id: "llm-deepseek", name: "@deepseek-ai/dsh-llm-deepseek-api-key",
      config: { baseURL: `http://127.0.0.1:${address.port}` },
    }]));
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await page.evaluate(() => window.desk.configure({
      provider: "deepseek-official", model: "deepseek-v4-flash", apiKey: "fixture", enterprise: "", token: "",
    }));
    await page.locator(".recent-list").getByRole("button", { name: "采购台账验收", exact: true }).click();
    const input = page.getByRole("textbox", { name: "继续任务" });
    await input.fill(prompt);
    await input.press("Enter");
    const approval = page.locator('.interaction-panel[data-awaiting="true"]');
    const approvalPath = approval.locator(".interaction-desc");
    const task = () => page.evaluate(value => window.desk.state().then(state => state.runs.find(item => item.prompt === value)), prompt);
    await expect.poll(async () => (await task())?.status, { timeout: 60_000 }).toMatch(/^(waiting|completed|failed)$/);
    const runBeforeApproval = await task();
    const events = await page.evaluate(id => window.desk.state().then(state => state.events.filter(item => item.run === id)), runBeforeApproval?.id);
    expect(runBeforeApproval?.status, JSON.stringify({ requests, events })).toBe("waiting");
    await expect(approval.getByRole("heading", { name: "覆盖文件？" })).toBeVisible({ timeout: 45_000 });
    await expect(approvalPath).toContainText(target);
    await expect(approvalPath).toContainText("确认后先备份原版");
    const firstId = await approval.getAttribute("data-interaction-id");
    await approval.getByRole("button", { name: "拒绝", exact: true }).click();
    await expect(approval).not.toHaveAttribute("data-interaction-id", firstId!);
    await expect(approvalPath).toContainText(target);
    expect(await readFile(target, "utf8")).toBe(original);
    await approval.getByRole("button", { name: "允许本次操作" }).click();
    await expect(page.locator(".turn-result").getByText("已更新采购台账。", { exact: true })).toBeVisible({ timeout: 25_000 });
    expect(await readFile(target, "utf8")).toBe(updated);

    await page.getByRole("button", { name: /测试用户/ }).click();
    await page.getByRole("menuitem", { name: /设置/ }).click();
    await page.getByRole("button", { name: "安全中心" }).click();
    await expect(page.getByRole("heading", { name: "文件保护" })).toBeVisible();
    const search = page.getByRole("textbox", { name: "搜索文件名或任务" });
    await search.fill("缺少的记录");
    await expect(page.getByText("没有匹配的覆盖记录")).toBeVisible();
    await search.fill("采购台账");
    await expect(page.getByText("采购台账.csv", { exact: true })).toHaveCount(2);
    await expect(page.getByText(/未获批准 · 未写入/)).toBeVisible();
    await expect(page.getByText(/本次操作已批准 · 已覆盖/)).toBeVisible();
    await app.evaluate(({ app, dialog }) => {
      Reflect.set(dialog, "showMessageBox", async (_window: unknown, options: unknown) => {
        Reflect.set(app, "qaRestoreOptions", options);
        return { response: Reflect.get(app, "qaRestoreApproved") ? 1 : 0, checkboxChecked: false };
      });
    });
    const restore = page.getByRole("button", { name: "恢复原版" });
    await restore.click();
    await expect.poll(() => app!.evaluate(({ app }) => Reflect.get(app, "qaRestoreOptions")?.message)).toBe("恢复覆盖前的文件？");
    expect(await app.evaluate(({ app }) => Reflect.get(app, "qaRestoreOptions").detail)).toContain(target);
    await expect(restore).toBeEnabled();
    expect(await readFile(target, "utf8")).toBe(updated);

    await app.evaluate(({ app }) => Reflect.set(app, "qaRestoreApproved", true));
    await writeFile(target, "用户在覆盖后修改的数据");
    await restore.click();
    await expect(page.getByText(/恢复已停止，当前版本已保留/)).toBeVisible();
    expect(await readFile(target, "utf8")).toBe("用户在覆盖后修改的数据");
    await writeFile(target, updated);
    await restore.click();
    await expect(page.getByText(/本次操作已批准 · 已恢复/)).toBeVisible();
    expect(await readFile(target, "utf8")).toBe(original);
    await page.getByRole("textbox", { name: "搜索安全审计" }).fill("task_file");
    await expect(page.getByText("task_file", { exact: true })).toHaveCount(2);
    await expect(page.getByText(/询问 · 已执行/)).toBeVisible();
    await expect(page.getByText(/询问 · 未执行/)).toBeVisible();
    await page.getByRole("textbox", { name: "禁止站点" }).fill("example.com");
    await page.getByRole("checkbox", { name: "关闭完全访问" }).check();
    await expect.poll(() => page.evaluate(async () => {
      const rules = await window.desk.securityRules();
      return { disabled: rules.disableFullAccess, sites: rules.blockedSites.includes("example.com") };
    })).toEqual({ disabled: true, sites: true });
    await expect(page.evaluate(() => window.desk.requestFullAccess())).rejects.toThrow(/设备规则已关闭完全访问/);
  } finally {
    await app?.close().catch(() => undefined);
    endpoint.closeAllConnections();
    await new Promise<void>(done => endpoint.close(() => done()));
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});
