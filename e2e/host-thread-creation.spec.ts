import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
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

test("从新建聊天发起创建会留在同一条会话，不打开侧栏草稿", async () => {
  test.setTimeout(120_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-host-start-"));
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
    const host = store.createSession(workspace, saved.name);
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
    const bound = experts.getDraft(saved.id);
    await app.evaluate(({ ipcMain }, value) => {
      ipcMain.removeHandler("startExpertCreation");
      ipcMain.handle("startExpertCreation", () => value);
    }, bound);

    const composer = page.locator(".entry .task-composer");
    await composer.getByRole("textbox").fill("帮我创建一个会议纪要验收专家");
    await composer.getByRole("button", { name: "提问", exact: true }).click();

    await expect(page.locator(".session .session-bar b")).toHaveText(saved.name);
    await expect(page.locator(".in-page-draft")).toHaveCount(0);
    await expect(page.locator(".session .task-composer")).toBeVisible();
    await expect(page.locator(".session .history")).toContainText("创建助手");
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
