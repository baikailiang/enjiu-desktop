import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";

test("普通聊天的意图判断和任务分别入账，页面汇总及 CSV 共用口径", async () => {
  test.setTimeout(240_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-usage-e2e-"));
  const csv = join(profile, "..", `${profile.split(/[\\/]/).at(-1)}.csv`);
  const api = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    const marker = { id: "fixture", model: "usage-fixture", created: 1 };
    if (!body.stream) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ...marker, object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: '{"action":"normal","confidence":1}' }, finish_reason: "stop" }],
        usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18, prompt_tokens_details: { cached_tokens: 4 } },
      }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (value: object) => res.write("data: " + JSON.stringify({ ...marker, object: "chat.completion.chunk", ...value }) + "\n\n");
    emit({ choices: [{ index: 0, delta: { role: "assistant", content: "用量验收完成" }, finish_reason: null }] });
    emit({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    emit({ choices: [], usage: { prompt_tokens: 24, completion_tokens: 9, total_tokens: 33, prompt_tokens_details: { cached_tokens: 5 } } });
    res.end("data: [DONE]\n\n");
  });
  let app: ElectronApplication | undefined;
  try {
    await new Promise<void>(resolve => api.listen(0, "127.0.0.1", resolve));
    const address = api.address();
    if (!address || typeof address === "string") throw Error("模型测试服务未启动");
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.evaluate(async port => {
      await window.desk.setMemoryEnabled(false);
      await window.desk.configure({ provider: "custom", model: "usage-fixture", apiKey: "fixture", enterprise: "", token: "",
        providers: { custom: { apiKey: "fixture", baseURL: `http://127.0.0.1:${port}/v1` } } });
    }, address.port);
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    const composer = page.locator(".entry .task-composer");
    await composer.getByRole("textbox").fill("请说一下今天如何安排复习");
    await composer.getByRole("button", { name: "提问", exact: true }).click();
    const lastRun = () => page.evaluate(() => window.desk.state().then(state => state.runs.at(-1)));
    const waitForRun = async () => {
      await expect.poll(async () => ["completed", "failed", "interrupted"].includes((await lastRun())?.status ?? ""),
        { timeout: 80_000 }).toBeTruthy();
      return lastRun();
    };
    const first = await waitForRun();
    if (first?.result.includes("initialize timed out")) {
      // Permit a single DSH cold-start recovery. Keep one intent request in the same conversation.
      await page.evaluate(async ({ prompt, session }) => {
        const workspace = (await window.desk.state()).sessions.find(item => item.id === session)?.workspace;
        return window.desk.submitTask({ requestId: crypto.randomUUID(), prompt, session, workspace, mode: "ask", bases: [] });
      }, first);
      expect((await waitForRun())?.result).toContain("用量验收完成");
    } else expect(first?.result).toContain("用量验收完成");
    await expect(page.getByText("用量验收完成", { exact: true })).toBeVisible({ timeout: 85_000 });
    const usage = await page.evaluate(() => window.desk.usageSummary());
    expect(usage.totals).toMatchObject({ calls: 2, totalTokens: 51, cacheRead: 9, unknownCalls: 0 });
    expect(usage.bySource).toEqual(expect.arrayContaining([
      { source: "task", totalTokens: 33, calls: 1 }, { source: "intent", totalTokens: 18, calls: 1 },
    ]));
    await page.getByRole("button", { name: /测试用户/ }).click();
    await page.getByRole("menuitem", { name: "设置", exact: true }).click();
    await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "模型与用量", exact: true }).click();
    await expect(page.getByText("共 2 条记录", { exact: true })).toBeVisible();
    await expect(page.locator(".usage-entry")).toHaveCount(2);
    await expect(page.locator(".usage-entry").filter({ hasText: "意图判断" })).toContainText("合计 18 Token");
    await app.evaluate(({ dialog }, target) => {
      Reflect.set(dialog, "showSaveDialog", async () => ({ filePath: target, canceled: false }));
    }, csv);
    await page.getByRole("button", { name: "导出 CSV", exact: true }).click();
    await expect.poll(() => readFile(csv, "utf8").catch(() => "")).toContain('"intent","completed"');
    const content = await readFile(csv, "utf8");
    expect(content.trim().split("\r\n")).toHaveLength(3);
    expect(content).toContain(",8,6,4,0,18,");
    expect(content).not.toContain("估算费用");
  } finally {
    await app?.close().catch(() => undefined);
    api.closeAllConnections();
    api.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
    await rm(csv, { force: true });
  }
});
