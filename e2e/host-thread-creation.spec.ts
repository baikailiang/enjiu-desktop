import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { Store } from "../packages/agent-engine/store";
import { createExpertService } from "../packages/custom-experts";

test("创建专家内联在宿主会话，启用后可以继续普通任务", async () => {
  test.setTimeout(120_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-host-thread-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const experts = createExpertService(join(profile, "experts"));
    const draft = experts.createDraft();
    const saved = experts.saveDraft(draft.id, draft.revision, {
      name: "会议纪要验收专家",
      description: "整理会议记录里的待办和负责人",
      instructions: "只根据会议记录整理已决定事项、待办、负责人和截止日期；缺失时填待确认。",
    });
    const store = new Store(join(profile, "desktop.sqlite"));
    const workspace = store.workspace(join(profile, "ask-space"), "ask");
    const host = store.createSession(workspace, "创建专家");
    const run = store.begin({
      requestId: randomUUID(),
      workspace,
      prompt: "帮我创建一个会议纪要验收专家",
      bases: [],
      mode: "ask",
      agentId: "expert-builder",
      builderDraftId: saved.id,
      draftRevision: saved.revision,
    });
    experts.bindSession(saved.id, run.session);
    experts.bindHostSession(saved.id, host);
    store.setSessionHost(run.session, host);
    store.setSessionDraft(host, saved.id);
    store.finish(run.id, "completed", "已整理草稿，请确认。");
    store.db.close();

    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();

    // 宿主线程只出现一次；创建子会话不单独出现在侧栏。
    await expect(page.locator(".sidebar-session-row")).toHaveCount(1);
    const sessionCount = await page.evaluate(async () => (await window.desk.state()).sessions.length);
    expect(sessionCount).toBe(2);

    await page.locator(".recent-list").getByText("创建专家", { exact: true }).click();
    await expect(page.locator(".session-bar b")).toHaveText("创建专家");
    await expect(page.locator(".history")).toContainText("帮我创建一个会议纪要验收专家");
    await expect(page.locator(".history")).toContainText("创建助手");

    await page.getByRole("button", { name: "确认启用" }).click();
    await expect(page.getByRole("button", { name: "确认启用" })).toHaveCount(0);
    await expect(page.locator(".session-bar b")).toHaveText(saved.name);
    await expect(page.locator(".task-composer")).toBeVisible();

    // 启用后继续普通任务：提交仍然落在同一个宿主会话，身份回到通用助手。
    await app.evaluate(({ ipcMain }) => {
      Reflect.set(globalThis, "hostThreadSubmit", undefined);
      ipcMain.removeHandler("submitTask");
      ipcMain.handle("submitTask", (_event, input) => {
        Reflect.set(globalThis, "hostThreadSubmit", input);
        throw Error("测试已记录提交");
      });
    });
    const composer = page.locator(".session .task-composer");
    await composer.getByRole("textbox").fill("继续整理这次会议");
    await composer.getByRole("button", { name: "开始工作", exact: true }).click();
    await expect
      .poll(() => app!.evaluate(() => Reflect.get(globalThis, "hostThreadSubmit")))
      .toMatchObject({ session: host, agentId: "" });

    const ambiguous = "帮我创建一个采购专家或采购技能。";
    await composer.getByRole("textbox").fill(ambiguous);
    await composer.getByRole("button", { name: "开始工作", exact: true }).click();
    const turn = page.locator(".history [data-run-id]").filter({ hasText: ambiguous });
    const card = turn.getByRole("region", { name: "补充信息" });
    await expect(card).toBeVisible();
    await expect(composer.getByRole("textbox")).toBeEmpty();
    const id = await turn.getAttribute("data-run-id");
    expect(await page.evaluate(async id => (await window.desk.state()).runs.find(row => row.id === id)?.session, id)).toBe(host);
    await card.getByRole("radio", { name: "创建技能" }).check();
    await card.getByRole("button", { name: "提交回答" }).click();
    await expect(card.getByText("已回答", { exact: true })).toBeVisible();
    await expect(turn).toContainText("尚未配置模型 API Key");
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("从新建聊天或任务发起创建，任务审批档位保留在创建会话", async () => {
  test.setTimeout(120_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-host-start-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const message = [
      "帮我创建一个「采购报价交付验收专家」。",
      "用内置工具读取测试目录中两份 XLSX 的「报价」工作表。",
      "交期天数严格大于 30 才标为超期，等于 30 标为临界，空白标为待确认。",
      "报告列出供应商、设备、交期、文件名、工作表和单元格位置。",
      "使用我通过「添加模板或样例」提供的「验收报告模板.docx」生成 Word 报告。",
    ].join("");
    const experts = createExpertService(join(profile, "experts"));
    const draft = experts.createDraft();
    const saved = experts.saveDraft(draft.id, draft.revision, {
      name: "采购报价交付验收专家",
      description: "按交期审核报价并生成报告",
      instructions: "读取两份报价，按交期分类并生成 Word 报告。",
    });
    const store = new Store(join(profile, "desktop.sqlite"));
    const workspace = store.workspace(join(profile, "ask-space"), "ask");
    const host = store.createSession(workspace, saved.name);
    const run = store.begin({
      requestId: randomUUID(),
      workspace,
      prompt: message,
      bases: [],
      mode: "ask",
      agentId: "expert-builder",
      builderDraftId: saved.id,
      draftRevision: saved.revision,
    });
    experts.bindSession(saved.id, run.session);
    experts.bindHostSession(saved.id, host);
    store.setSessionHost(run.session, host);
    store.setSessionDraft(host, saved.id);
    store.finish(run.id, "completed", "已整理草稿，请确认。");
    store.db.close();

    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    const bound = experts.getDraft(saved.id);
    await app.evaluate(({ ipcMain }, { value, expectedPrompt }) => {
      ipcMain.removeHandler("startExpertCreation");
      ipcMain.handle("startExpertCreation", (_event, prompt) => {
        if (prompt !== expectedPrompt) throw Error("创建请求没有保留完整原文");
        return value;
      });
    }, { value: bound, expectedPrompt: message });

    const composer = page.locator(".entry .task-composer");
    await composer.getByRole("textbox").fill(message);
    await composer.getByRole("button", { name: "提问", exact: true }).click();

    await expect(page.locator(".session .session-bar b")).toHaveText(saved.name);
    await expect(page.locator(".in-page-draft")).toHaveCount(0);
    await expect(page.locator(".session .task-composer")).toBeVisible();
    await expect(page.locator(".session .history")).toContainText("创建助手");

    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    await composer.getByRole("textbox").fill(message);
    const approval = composer.locator(".task-approval-trigger");
    await expect(approval).toHaveText("每次询问");
    await approval.click();
    await page.getByRole("menuitemradio", { name: /完全访问/ }).click();
    const grant = page.locator("dialog.full-access-dialog");
    await grant.getByRole("button", { name: "允许完全访问" }).click();
    await expect(approval).toHaveText("完全访问");
    await composer.getByRole("button", { name: "开始工作", exact: true }).click();

    const created = page.locator(".session .task-composer");
    await expect(page.locator(".session .history")).toContainText(message);
    await expect(created.locator(".task-approval-trigger")).toHaveText("完全访问");
    await expect(created.locator(".task-approval-trigger")).toHaveAttribute("title", /后续的普通任务/);
    expect(await page.evaluate(async id => (await window.desk.state()).runs.find(row => row.id === id)?.approvalMode, run.id)).toBeUndefined();

    await page.getByRole("button", { name: "确认启用" }).click();
    await expect(page.getByRole("button", { name: "确认启用" })).toHaveCount(0);
    await expect(created.locator(".task-approval-trigger")).toHaveText("完全访问");
    // 完全访问档位已确认过：启用后的普通任务直接发送，不再弹授权确认。
    await page.evaluate(() => window.desk.configure({
      provider: "custom", model: "fixture", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1:1/v1" } },
    }));
    await created.getByRole("textbox").fill("整理下面的报价记录");
    await created.getByRole("button", { name: "开始工作", exact: true }).click();
    await expect(grant).toHaveCount(0);
    await expect.poll(() => page.evaluate(async () => (await window.desk.state()).runs.some(
      run => run.prompt === "整理下面的报价记录" && run.approvalMode === "full"))).toBe(true);
    // 启用提示来自创建轮的真实事件：发送新任务后仍保留在历史里。
    await expect(page.locator(".session .history")).toContainText("已启用专家「采购报价交付验收专家」");
    await expect(page.locator(".session .history")).not.toContainText("可以继续在这个会话里输入任务");
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("创建助手运行和等待追问时可以放弃，确认后保留会话", async () => {
  test.setTimeout(120_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-discard-creation-"));
  const { promise: allowQuestion, resolve: showQuestion } = Promise.withResolvers<void>();
  const question = "请确认使用哪个资料来源？";
  const model = createServer(async (request, response) => {
    for await (const _chunk of request) { /* 读完模型请求 */ }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    await allowQuestion;
    if (response.destroyed) return;
    for (const choice of [{
      delta: { role: "assistant", tool_calls: [{ index: 0, id: "question-1", type: "function", function: {
        name: "expert_draft_question",
        arguments: JSON.stringify({ question, options: JSON.stringify(["文字", "文件"]) }),
      } }] },
      finish_reason: null,
    }, { delta: {}, finish_reason: "tool_calls" }]) {
      response.write("data: " + JSON.stringify({ id: "discard-fixture", object: "chat.completion.chunk",
        created: 1, model: "fixture", choices: [{ index: 0, ...choice }] }) + "\n\n");
    }
    response.end("data: [DONE]\n\n");
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    if (!address || typeof address === "string") throw Error("无法启动测试模型");
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await page.evaluate(port => window.desk.configure({
      provider: "custom", model: "fixture", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: `http://127.0.0.1:${port}/v1` } },
    }), address.port);
    const prompt = "帮我创建一个「会议纪要专家」。";
    const composer = page.locator(".entry .task-composer");
    await composer.getByRole("textbox").fill(prompt);
    await composer.getByRole("button", { name: "提问", exact: true }).click();

    const session = page.locator(".session.conversation");
    const discard = session.getByRole("button", { name: "放弃本次创建" });
    const confirm = page.getByRole("dialog", { name: "放弃本次创建？" });
    await expect(session.getByRole("button", { name: "停止任务", exact: true })).toBeVisible();
    await discard.click();
    await confirm.getByRole("button", { name: "取消", exact: true }).click();
    await expect(discard).toBeEnabled();

    showQuestion();
    const turn = session.locator(".history [data-run-id]").filter({ hasText: prompt });
    await expect(turn.getByText(question, { exact: true })).toBeVisible({ timeout: 60_000 });
    const runId = await turn.getAttribute("data-run-id");
    const state = () => page.evaluate(() => window.desk.state());
    const run = (await state()).runs.find(item => item.id === runId);
    const host = (await state()).sessions.find(item => item.hostDraftId === run?.draftId);
    if (!run?.draftId || !host) throw Error("缺少创建会话");
    expect(run.status).toBe("waiting");

    await discard.click();
    await confirm.getByRole("button", { name: "放弃创建", exact: true }).click();
    await expect(discard).toHaveCount(0, { timeout: 25_000 });
    await expect(turn).toContainText(prompt);
    await expect.poll(async () => (await state()).runs.find(item => item.id === runId)?.status).toBe("cancelled");
    expect(await page.evaluate(id => window.desk.expertDraftForSession(id), host.id)).toBeUndefined();
    expect((await state()).pending?.some(item => item.run === runId && item.state === "waiting")).not.toBe(true);
    await expect(session.getByRole("textbox", { name: "继续任务" })).toBeEditable();
  } finally {
    showQuestion();
    await app?.close().catch(() => undefined);
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
