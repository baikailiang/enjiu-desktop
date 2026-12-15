import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";

test("带引号的专家和技能创建请求进入对应的草稿流程", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-capability-creation-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const desktop = app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await desktop.firstWindow();
    await page.locator(".app-body").waitFor();
    const expert = "帮我创建一个「QA 会议纪要专家」。简介为「从粘贴的记录提取已决定事项与行动项」。分类为「办公」。典型输入是用户直接粘贴的会议记录，交付物是 Markdown 待办清单，验收规则为负责人或截止日缺失时写「待确认」，禁止补造。工作步骤为先列已决定事项，再列待办、负责人、截止日。示例要求写入「整理以下会议记录，列出决定与待办」。只处理对话里的文字，无需文件、连接器和附加技能。";
    const composer = page.locator(".entry .task-composer");
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    await composer.getByRole("textbox").fill(expert);
    await composer.getByRole("button", { name: "提问", exact: true }).click();
    await expect(page.getByText(/尚未配置模型 API Key/)).toBeVisible();
    await expect(page.getByRole("dialog", { name: "你想创建的是专家、技能，还是连接器？" })).toHaveCount(0);

    await desktop.evaluate(({ ipcMain }) => {
      const calls: { channel: string; message: string }[] = [];
      Reflect.set(globalThis, "capabilityCreationTestCalls", calls);
      for (const channel of ["startExpertCreation", "startSkillCreation", "submitTask"]) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, input: string | { prompt: string }) => {
          calls.push({ channel, message: typeof input === "string" ? input : input.prompt });
          throw Error("测试已记录提交入口");
        });
      }
    });

    const skill = "请新增一个“会议纪要技能”，整理会议记录里的待办。";
    const document = "帮我创建一个「会议纪要验收专家」的配置说明，保存为 Word。";
    const cases = [
      { entry: "新建聊天", submit: "提问", channel: "startExpertCreation", message: expert },
      { entry: "新建任务", submit: "开始工作", channel: "startExpertCreation", message: expert },
      { entry: "新建聊天", submit: "提问", channel: "startSkillCreation", message: skill },
      { entry: "新建任务", submit: "开始工作", channel: "submitTask", message: document },
    ];
    const expected: { channel: string; message: string }[] = [];
    for (const { entry, submit, channel, message } of cases) {
      await page.getByRole("button", { name: entry, exact: true }).click();
      await composer.getByRole("textbox").fill(message);
      await composer.getByRole("button", { name: submit, exact: true }).click();
      expected.push({ channel, message });
      await expect.poll(() => desktop.evaluate(() => Reflect.get(globalThis, "capabilityCreationTestCalls"))).toEqual(expected);
    }

    const ambiguous = "「帮我创建一个采购专家或采购技能」";
    const session = page.locator(".session.conversation");
    for (const { entry, keyboard, mode } of [
      { entry: "新建聊天", keyboard: true, mode: "ask" },
      { entry: "新建任务", keyboard: false, mode: "do" },
    ]) {
      await page.getByRole("button", { name: entry, exact: true }).click();
      await composer.getByRole("textbox").fill(ambiguous);
      if (keyboard) await composer.getByRole("textbox").press("Enter");
      else await composer.getByRole("button", { name: "开始工作", exact: true }).click();
      const history = session.locator(".history");
      const turn = history.locator("[data-run-id]").filter({ hasText: ambiguous });
      const card = turn.getByRole("region", { name: "补充信息" });
      await expect(turn.locator(".prompt")).toHaveText(ambiguous);
      await expect(card.getByRole("heading")).toHaveText("你想创建的是专家、技能，还是连接器？");
      await expect(session.locator(".conversation-footer").getByRole("region", { name: "补充信息" })).toHaveCount(0);
      await expect(session.locator(".task-composer").getByRole("textbox")).toBeEmpty();
      await expect(card.getByRole("radio", { name: "创建技能" })).toBeVisible();
      await expect(card.getByRole("radio", { name: "创建连接器" })).toBeVisible();
      const run = await turn.getAttribute("data-run-id");
      expect(await page.evaluate(async id => (await window.desk.state()).runs.find(item => item.id === id), run))
        .toMatchObject({ status: "waiting", mode, prompt: ambiguous });
      const choice = keyboard ? "调整需求" : "创建专家";
      await card.getByRole("radio", { name: choice }).check();
      await card.getByRole("button", { name: "提交回答" }).click();
      await expect(card.getByText("已回答", { exact: true })).toBeVisible();
      await expect(turn).toContainText(keyboard ? "请在当前会话继续发送调整后的需求" : "尚未配置模型 API Key");
      await expect(turn.locator(".prompt")).toHaveCount(1);
    }
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("澄清后创建助手在同一条会话继续输出，原消息只显示一次", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-capability-continuation-"));
  const reply = "请补充采购专家要采用的审核规则。";
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* 消费测试请求 */ }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [
      { delta: { role: "assistant", content: reply }, finish_reason: null },
      { delta: {}, finish_reason: "stop" },
    ]) response.write("data: " + JSON.stringify({
      id: "continuation-test", object: "chat.completion.chunk", created: 1, model: "fixture",
      choices: [{ index: 0, ...choice }],
    }) + "\n\n");
    response.end("data: [DONE]\n\n");
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("无法启动测试模型");
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await page.evaluate(port => window.desk.configure({
      provider: "custom", model: "fixture", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: `http://127.0.0.1:${port}/v1` } },
    }), address.port);
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    const message = "帮我创建一个采购专家或采购技能";
    const input = page.locator(".entry .task-composer").getByRole("textbox");
    await input.fill(message);
    await input.press("Enter");
    const history = page.locator(".history");
    const card = history.getByRole("region", { name: "补充信息" });
    await card.getByRole("radio", { name: "创建专家" }).check();
    await card.getByRole("button", { name: "提交回答" }).click();
    await expect(history).toContainText(reply, { timeout: 60_000 });
    await expect(history.locator(".prompt")).toHaveText([message]);
    await expect(page.locator(".sidebar-session-row")).toHaveCount(1);
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    await page.locator(".recent-list").getByText(message, { exact: true }).click();
    await expect(history).toContainText(reply);
    await expect(history.locator(".prompt")).toHaveText([message]);
  } finally {
    await app?.close().catch(() => undefined);
    await new Promise<void>(done => server.close(() => done()));
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
