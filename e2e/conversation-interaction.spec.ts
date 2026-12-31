import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { createPendingItems } from "../packages/agent-engine/pending";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";

type SeedApp = Awaited<ReturnType<typeof electron.launch>>;
type SeedPage = Awaited<ReturnType<SeedApp["firstWindow"]>>;

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;

async function launch(profile: string) {
  return electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
}

async function contentSize(app: SeedApp, width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height);
  }, { width, height });
}

async function openSession(page: SeedPage, title: string) {
  await page.locator(".recent-list").getByRole("button", { name: title, exact: true }).click();
  await expect(page.locator(".session .session-bar b")).toHaveText(title);
}

async function notifyChanged(app: SeedApp) {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send("changed");
  });
}

async function stubAnswers(app: SeedApp) {
  await app.evaluate(({ ipcMain }) => {
    Reflect.set(globalThis, "__interactionAnswers", []);
    Reflect.set(globalThis, "__interactionFailNext", false);
    Reflect.set(globalThis, "__interactionRelease", null);
    ipcMain.removeHandler("answer");
    ipcMain.handle("answer", async (_event, run: string, id: string, value: string) => {
      const answers = (Reflect.get(globalThis, "__interactionAnswers") as unknown[] | undefined) ?? [];
      answers.push({ run, id, value });
      Reflect.set(globalThis, "__interactionAnswers", answers);
      if (Reflect.get(globalThis, "__interactionFailNext")) {
        Reflect.set(globalThis, "__interactionFailNext", false);
        throw Error("模拟提交失败");
      }
      await new Promise<void>(resolve => Reflect.set(globalThis, "__interactionRelease", resolve));
    });
  });
}

async function answerCalls(app: SeedApp) {
  return app.evaluate(() => (Reflect.get(globalThis, "__interactionAnswers") as Array<{ run: string; id: string; value: string }> | undefined) ?? []);
}

async function releaseAnswer(app: SeedApp) {
  await app.evaluate(() => {
    const release = Reflect.get(globalThis, "__interactionRelease") as (() => void) | null;
    Reflect.set(globalThis, "__interactionRelease", null);
    release?.();
  });
}

async function closeInteraction(
  database: string, run: string, ref: string, receipt: string,
  options: { final?: boolean; progress?: string } = {},
) {
  const db = new DatabaseSync(database);
  try {
    const now = Date.now();
    db.prepare("INSERT INTO events(run,type,text,ref,at) VALUES (?,?,?,?,?)")
      .run(run, "interaction.closed", receipt, ref, now);
    db.prepare("UPDATE pending_interactions SET state='answered',result=?,settledAt=? WHERE id=?")
      .run(receipt, now, ref);
    if (options.progress) {
      db.prepare("INSERT INTO events(run,type,text,ref,at) VALUES (?,?,?,?,?)")
        .run(run, "message.progress", options.progress, "", now + 1);
    }
    if (options.final) db.prepare("UPDATE runs SET status='completed' WHERE id=?").run(run);
  } finally {
    db.close();
  }
}

async function notifyInteractionChanged(app: SeedApp) {
  await notifyChanged(app);
}

test("待处理交互停靠在输入框上方，支持多项草稿、失败重试与正文回执", async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-interaction-dock-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  await mkdir(ask, { recursive: true });
  const database = join(profile, "desktop.sqlite");
  const qaDir = process.env.STEPLUME_INTERACTION_QA_DIR;
  if (qaDir) await mkdir(qaDir, { recursive: true });

  const store = new Store(database);
  const workspace = store.workspace(ask, "ask");
  const baseSession = store.createSession(workspace, "交互基线会话");
  const baseRun = store.begin({
    workspace, session: baseSession, prompt: "交互基线", requestId: randomUUID(), bases: [], mode: "ask",
  });
  store.finish(baseRun.id, "completed", "基线就绪。");
  store.db.close();

  let app: SeedApp | undefined;
  try {
    app = await launch(profile);
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await contentSize(app, 1440, 900);
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([1440, 900]);
    await stubAnswers(app);

    const post = new Store(database);
    const owner = post.connectorOwner(baseSession) ?? "";
    const session = post.createSession(workspace, "待办切换验收", "", owner);
    const run = post.begin({
      workspace, session, prompt: "请复核培养方案并确认口径。", requestId: randomUUID(), bases: [], mode: "ask",
      agentId: "", expertKind: "builtin",
    }, owner);
    post.status(run.id, "waiting");
    const optionInfo = JSON.stringify({ question: "学时不一致时，以哪份资料为准？", options: ["以课程表为准", "以培养方案为准"] });
    post.emit(run.id, "interaction.expert-options", optionInfo, "opt-1");
    post.emit(run.id, "interaction.question", "岗位实习的学时如何折算？\n请补充实习周数和每周折算学时。", "q-1");
    post.emit(run.id, "interaction.approval", "允许读取本地课程表吗？\n仅读取这一个文件，用于核对培养方案中的课程学时。", "a-1", "call-a", "local-material-read");
    const pending = createPendingItems(post.db);
    const expiresAt = Date.now() + 10 * 60_000;
    pending.register({ interactionId: "opt-1", run: run.id, session, kind: "expert-options", title: "待办切换验收", prompt: "学时不一致时，以哪份资料为准？", expiresAt });
    pending.register({ interactionId: "q-1", run: run.id, session, kind: "question", title: "待办切换验收", prompt: "岗位实习的学时如何折算？", expiresAt });
    pending.register({ interactionId: "a-1", run: run.id, session, kind: "approval", title: "待办切换验收", prompt: "允许读取本地课程表吗？", expiresAt });
    post.db.close();

    await notifyInteractionChanged(app);
    await openSession(page, "待办切换验收");
    const mainDraftInput = page.locator(".conversation-footer .token-input");
    await mainDraftInput.fill("后续要求草稿");
    const dock = page.locator(".interaction-dock");
    const panel = page.locator(".interaction-dock .interaction-panel");
    const composer = page.locator(".conversation-footer .task-composer .askbox");
    await expect(panel).toBeVisible();
    await expect(page.locator(".history .task-card")).toHaveCount(0);
    await expect(page.locator('.history [data-interaction-id="opt-1"]')).toHaveCount(0);

    const geometry = await page.evaluate(() => {
      const panel = document.querySelector<HTMLElement>(".interaction-dock .interaction-panel")!;
      const composer = document.querySelector<HTMLElement>(".conversation-footer .task-composer .askbox")!;
      const p = panel.getBoundingClientRect();
      const c = composer.getBoundingClientRect();
      const s = getComputedStyle(panel);
      const heading = getComputedStyle(panel.querySelector("h3")!);
      const type = getComputedStyle(panel.querySelector(".interaction-type")!);
      return {
        panel: [p.left, p.top, p.right, p.bottom, p.width],
        composer: [c.left, c.top, c.right, c.bottom, c.width],
        gap: c.top - p.bottom,
        style: {
          background: s.backgroundColor,
          border: s.borderTopColor,
          radius: s.borderTopLeftRadius,
          paddingLeft: s.paddingLeft,
          paddingRight: s.paddingRight,
        },
        heading: [heading.fontSize, heading.lineHeight, heading.fontWeight, heading.color],
        type: [type.fontSize, type.color],
      };
    });
    expect(Math.abs(geometry.panel[0] - geometry.composer[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.panel[2] - geometry.composer[2])).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.gap - 12)).toBeLessThanOrEqual(1);
    expect(geometry.style).toEqual({
      background: "rgb(246, 246, 248)",
      border: "rgb(230, 230, 232)",
      radius: "16px",
      paddingLeft: "20px",
      paddingRight: "20px",
    });
    expect(geometry.heading).toEqual(["16px", "22px", "700", "rgb(51, 51, 51)"]);
    expect(geometry.type[0]).toBe("13px");

    const optPanel = page.locator('.interaction-panel[data-interaction-id="opt-1"]');
    await expect(optPanel).toBeVisible();
    await expect(optPanel.locator(".interaction-type")).toHaveText("需要你选择");
    await expect(optPanel.getByRole("heading", { name: "学时不一致时，以哪份资料为准？" })).toBeVisible();
    await expect(optPanel.getByRole("radio")).toHaveCount(2);
    await expect(optPanel.locator(".interaction-nav")).toContainText("1 / 3");
    await expect(optPanel.locator(".interaction-textarea")).toHaveCount(0);
    await expect(optPanel.locator(".interaction-button.primary")).toBeDisabled();
    if (qaDir) await page.screenshot({ path: join(qaDir, "panel-options.png") });
    await optPanel.getByRole("radio", { name: "以课程表为准" }).check();
    await expect(optPanel.locator(".interaction-button.primary")).toBeEnabled();

    await optPanel.getByRole("button", { name: "下一项" }).click();
    const qPanel = page.locator('.interaction-panel[data-interaction-id="q-1"]');
    await expect(qPanel).toBeVisible();
    await expect(qPanel.locator(".interaction-nav")).toContainText("2 / 3");
    await expect(qPanel.locator(".interaction-desc")).toHaveText("请补充实习周数和每周折算学时。");
    await qPanel.locator(".interaction-textarea").fill("实习 4 周，每周折算 20 学时");
    if (qaDir) await page.screenshot({ path: join(qaDir, "panel-question.png") });
    await qPanel.getByRole("button", { name: "下一项" }).click();
    const approvalPanel = page.locator('.interaction-panel[data-interaction-id="a-1"]');
    await expect(approvalPanel).toBeVisible();
    await expect(approvalPanel.locator(".interaction-type")).toHaveText("需要授权");
    await expect(approvalPanel.locator(".interaction-nav")).toContainText("3 / 3");
    await expect(approvalPanel.locator(".interaction-actions button")).toHaveText(["拒绝", "允许读取"]);
    if (qaDir) await page.screenshot({ path: join(qaDir, "panel-approval.png") });
    await approvalPanel.getByRole("button", { name: "下一项" }).click();

    const backToOptions = page.locator('.interaction-panel[data-interaction-id="opt-1"]');
    await expect(backToOptions.getByRole("radio", { name: "以课程表为准" })).toBeChecked();
    await backToOptions.getByRole("button", { name: "下一项" }).click();
    const backToQuestion = page.locator('.interaction-panel[data-interaction-id="q-1"]');
    await expect(backToQuestion.locator(".interaction-textarea")).toHaveValue("实习 4 周，每周折算 20 学时");

    await app.evaluate(() => Reflect.set(globalThis, "__interactionFailNext", true));
    await backToQuestion.getByRole("button", { name: "提交回答" }).click();
    await expect(backToQuestion.locator(".interaction-error")).toBeVisible();
    await expect(backToQuestion.locator(".interaction-textarea")).toHaveValue("实习 4 周，每周折算 20 学时");
    expect((await answerCalls(app)).length).toBe(1);

    await backToQuestion.getByRole("button", { name: "提交回答" }).click();
    await expect.poll(async () => (await answerCalls(app)).length).toBe(2);
    await expect(backToQuestion.locator(".interaction-button.primary")).toHaveText("提交中…");
    await expect(backToQuestion.locator(".interaction-button.primary")).toBeDisabled();
    await closeInteraction(database, run.id, "q-1", "已回答");
    await notifyInteractionChanged(app);
    await expect(backToQuestion).toHaveCount(0);
    await releaseAnswer(app);
    const questionReceipt = page.locator('.history [data-interaction-id="q-1"]');
    await expect(questionReceipt.locator(":scope > .interaction-receipt-text")).toHaveText("你已回答。");
    await expect(page.locator('.interaction-panel[data-interaction-id="opt-1"]')).toBeVisible();
    await expect(page.locator(".interaction-panel .interaction-nav")).toContainText("1 / 2");

    await page.locator('.interaction-panel[data-interaction-id="opt-1"]').getByRole("button", { name: "下一项" }).click();
    const approvalAgain = page.locator('.interaction-panel[data-interaction-id="a-1"]');
    await approvalAgain.getByRole("button", { name: "拒绝", exact: true }).click();
    await expect.poll(async () => (await answerCalls(app)).at(-1)?.value).toBe("deny");
    await closeInteraction(database, run.id, "a-1", "已拒绝");
    await notifyInteractionChanged(app);
    await expect(approvalAgain).toHaveCount(0);
    await releaseAnswer(app);
    await expect(page.locator('.history [data-interaction-id="a-1"]')).toContainText("你已拒绝本次读取。");
    await expect(page.locator(".interaction-dock .interaction-panel")).toHaveCount(1);
    await expect(page.locator(".interaction-panel .interaction-nav")).toHaveCount(0);

    const optionAgain = page.locator('.interaction-panel[data-interaction-id="opt-1"]');
    await expect(optionAgain.getByRole("radio", { name: "以课程表为准" })).toBeChecked();
    await optionAgain.getByRole("button", { name: "提交回答" }).click();
    await expect.poll(async () => (await answerCalls(app)).at(-1)?.value).toBe("option:0");
    await closeInteraction(database, run.id, "opt-1", "已回答 · 以课程表为准", {
      final: true, progress: "复核结果将在后续正文中继续呈现。",
    });
    await notifyInteractionChanged(app);
    await expect(page.locator(".interaction-panel")).toHaveCount(0);
    await expect(dock).toBeEmpty();
    expect(await dock.evaluate(el => getComputedStyle(el).display)).toBe("none");
    await expect(mainDraftInput).toHaveText("后续要求草稿");
    await releaseAnswer(app);

    const receipts = page.locator(".history .interaction-receipt");
    await expect(receipts).toHaveCount(3);
    await expect(receipts.nth(0)).toContainText("你选择了「以课程表为准」。");
    await expect(receipts.nth(1)).toContainText("你已回答。");
    await expect(receipts.nth(2)).toContainText("你已拒绝本次读取。");
    await expect(page.locator(".history .task-card")).toHaveCount(0);
    const receiptStyle = await receipts.first().evaluate(el => {
      const s = getComputedStyle(el);
      const p = getComputedStyle(el.querySelector(".interaction-receipt-text")!);
      return {
        background: s.backgroundColor,
        border: s.borderTopWidth,
        font: [p.fontSize, p.lineHeight, p.fontWeight, p.color],
        controls: el.querySelectorAll("button, input, textarea").length,
      };
    });
    expect(receiptStyle.background).toBe("rgba(0, 0, 0, 0)");
    expect(receiptStyle.border).toBe("0px");
    expect(receiptStyle.font).toEqual(["14px", "20px", "400", "rgb(51, 51, 51)"]);
    expect(receiptStyle.controls).toBe(0);
    const order = await page.locator(".history .reply-wrap").first().evaluate(root =>
      [...root.children].map(el => el.className));
    expect(order.findIndex(name => name.includes("interaction-receipt"))).toBeLessThan(
      order.findIndex(name => name.includes("task-progress")),
    );
    await expect(page.locator(".history .task-progress")).toContainText("复核结果将在后续正文中继续呈现。");
    if (qaDir) await page.screenshot({ path: join(qaDir, "interaction-receipts.png") });

    await page.reload();
    await page.locator(".app-body").waitFor();
    await openSession(page, "待办切换验收");
    await expect(page.locator(".history .interaction-receipt")).toHaveCount(3);
    await expect(page.locator(".interaction-panel")).toHaveCount(0);
    await expect(page.locator(".history .task-card")).toHaveCount(0);
    await expect(page.locator(".history .interaction-receipt").nth(0)).toContainText("你选择了「以课程表为准」。");
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("授权允许拒绝、范围确认、自定义选项与历史超时恢复", async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-interaction-auth-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  await mkdir(ask, { recursive: true });
  const database = join(profile, "desktop.sqlite");
  const qaDir = process.env.STEPLUME_INTERACTION_QA_DIR;
  if (qaDir) await mkdir(qaDir, { recursive: true });

  const store = new Store(database);
  const workspace = store.workspace(ask, "ask");
  const pending = createPendingItems(store.db);
  const legacy = store.createSession(workspace, "历史回执验收");
  const legacyRun = store.begin({
    workspace, session: legacy, prompt: "查看历史交互。", requestId: randomUUID(), bases: [], mode: "ask",
  });
  store.log(legacyRun.id, "interaction.approval", "允许读取本地课程表？\n读取课程表核对学时。", "hist-approval", "call-1", "local-material-read");
  store.log(legacyRun.id, "interaction.closed", "已允许本次操作", "hist-approval", "call-1");
  store.log(legacyRun.id, "interaction.approval", "允许删除临时目录？\n删除临时缓存。", "hist-deny");
  store.log(legacyRun.id, "interaction.closed", "已拒绝", "hist-deny");
  store.log(legacyRun.id, "interaction.expert-options", JSON.stringify({ question: "要补充什么？", options: ["作品背景"] }), "hist-options");
  store.log(legacyRun.id, "interaction.closed", "已回答 · 作品背景 · 主要人物", "hist-options");
  store.log(legacyRun.id, "interaction.expert-scope", JSON.stringify({
    coverage: "partial",
    assessment: [{ requirement: "生成报告", status: "supported", detail: "可以整理正文并保存。" }],
  }), "hist-scope");
  store.log(legacyRun.id, "interaction.closed", "已确认可行范围", "hist-scope");
  store.log(legacyRun.id, "interaction.question", "补充材料？\n请补充说明。", "hist-timeout");
  store.log(legacyRun.id, "interaction.closed", "等待超时", "hist-timeout");
  const timeoutItem = pending.register({
    interactionId: "hist-timeout", run: legacyRun.id, session: legacy, kind: "question", title: "历史回执验收",
    prompt: "补充材料？", expiresAt: Date.now() - 1000,
  });
  pending.settle(timeoutItem.id, "timed-out", "等待超时");
  store.log(legacyRun.id, "interaction.approval", "允许重新操作？\n批量审批。", "hist-repreview");
  store.log(legacyRun.id, "interaction.closed", "审批已超时", "hist-repreview");
  const batchItem = pending.register({
    interactionId: "hist-repreview", run: legacyRun.id, session: legacy, kind: "approval", title: "历史回执验收",
    prompt: "允许重新操作？", expiresAt: Date.now() - 1000, batchId: "batch-1",
  });
  pending.settle(batchItem.id, "timed-out", "审批已超时");
  store.finish(legacyRun.id, "completed", "历史结束。");

  const interrupted = store.createSession(workspace, "中断会话验收");
  const interruptedRun = store.begin({
    workspace, session: interrupted, prompt: "检查中断回执。", requestId: randomUUID(), bases: [], mode: "ask",
  });
  store.log(interruptedRun.id, "interaction.question", "补充材料？\n请补充说明。", "hist-interrupted");
  store.log(interruptedRun.id, "interaction.closed", "已中断", "hist-interrupted");
  const interruptedItem = pending.register({
    interactionId: "hist-interrupted", run: interruptedRun.id, session: interrupted, kind: "question", title: "中断会话验收",
    prompt: "补充材料？", expiresAt: Date.now() - 1000,
  });
  pending.settle(interruptedItem.id, "interrupted", "执行已中断");
  store.finish(interruptedRun.id, "interrupted", "");

  const cancelled = store.createSession(workspace, "取消会话验收");
  const cancelledRun = store.begin({
    workspace, session: cancelled, prompt: "检查取消回执。", requestId: randomUUID(), bases: [], mode: "ask",
  });
  store.log(cancelledRun.id, "interaction.question", "补充材料？\n请补充说明。", "hist-cancelled");
  store.log(cancelledRun.id, "interaction.closed", "已中断", "hist-cancelled");
  store.finish(cancelledRun.id, "cancelled", "");
  store.db.close();

  let app: SeedApp | undefined;
  try {
    app = await launch(profile);
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await contentSize(app, 1440, 900);
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([1440, 900]);
    await stubAnswers(app);

    await openSession(page, "历史回执验收");
    const historyReceipts = page.locator(".history .interaction-receipt");
    await expect(historyReceipts).toHaveCount(6);
    await expect(page.locator(".history .task-card")).toHaveCount(0);
    await expect(page.locator('[data-interaction-id="hist-approval"]')).toContainText("你已允许本次读取。");
    await expect(page.locator('[data-interaction-id="hist-deny"]')).toContainText("你已拒绝本次操作。");
    await expect(page.locator('[data-interaction-id="hist-options"]')).toContainText("你已回答：作品背景 · 主要人物。");
    await expect(page.locator('[data-interaction-id="hist-scope"]')).toContainText("你已确认可行范围。");
    const scopeDetails = page.locator('[data-interaction-id="hist-scope"] details');
    await scopeDetails.locator("summary").click();
    await expect(scopeDetails).toContainText("可以整理正文并保存。");
    await expect(page.locator('[data-interaction-id="hist-timeout"]')).toContainText("等待超时。");
    await expect(page.locator('[data-interaction-id="hist-timeout"]').getByRole("button", { name: "补充后继续" })).toBeVisible();
    await expect(page.locator('[data-interaction-id="hist-repreview"]')).toContainText("审批已超时，未获得许可。");
    await expect(page.locator('[data-interaction-id="hist-repreview"]').getByRole("button", { name: "重新预览并确认" })).toBeVisible();
    if (qaDir) await page.screenshot({ path: join(qaDir, "history-receipts.png") });

    await openSession(page, "中断会话验收");
    await expect(page.locator('[data-interaction-id="hist-interrupted"]')).toContainText("任务已中断，本次回答未确认。");
    await expect(page.locator('[data-interaction-id="hist-interrupted"]').getByRole("button", { name: "补充后继续" })).toBeVisible();

    await openSession(page, "取消会话验收");
    await expect(page.locator('[data-interaction-id="hist-cancelled"] .interaction-receipt-text')).toHaveText("任务已取消，本次回答未确认。");
    await expect(page.locator('[data-interaction-id="hist-cancelled"]').getByRole("button")).toHaveCount(0);

    const post = new Store(database);
    const owner = post.connectorOwner(legacy) ?? "";
    const session = post.createSession(workspace, "授权与范围验收", "", owner);
    const run = post.begin({
      workspace, session, prompt: "请执行授权与范围确认。", requestId: randomUUID(), bases: [], mode: "do",
      agentId: "", expertKind: "builtin",
    }, owner);
    post.status(run.id, "waiting");
    post.emit(run.id, "interaction.approval", "允许删除临时目录？\n目标：临时缓存目录。", "live-deny");
    post.emit(run.id, "interaction.approval", "允许本会话保存临时文件？\n目标：当前任务输出目录。", "live-session", "", "session-approval");
    post.emit(run.id, "interaction.expert-scope", JSON.stringify({
      coverage: "partial",
      assessment: [{ requirement: "核对 23 门课程", status: "supported", detail: "可以整理正文并保存。" }],
      prerequisites: ["开工时选择包含课程表的文件夹。"],
    }), "live-scope");
    post.emit(run.id, "interaction.expert-options", JSON.stringify({ question: "选择或填写核对口径", options: ["以课程表为准", "以培养方案为准"] }), "live-custom");
    const livePending = createPendingItems(post.db);
    const expiresAt = Date.now() + 10 * 60_000;
    for (const item of [
      ["live-deny", "approval", "允许删除临时目录？"],
      ["live-session", "approval", "允许本会话保存临时文件？"],
      ["live-scope", "expert-scope", "核对本次可执行范围"],
      ["live-custom", "expert-options", "选择或填写核对口径"],
    ] as const) {
      livePending.register({
        interactionId: item[0], run: run.id, session, kind: item[1], title: "授权与范围验收",
        prompt: item[2], expiresAt,
      });
    }
    post.db.close();
    await notifyInteractionChanged(app);
    await openSession(page, "授权与范围验收");

    const denyPanel = page.locator('.interaction-panel[data-interaction-id="live-deny"]');
    await expect(denyPanel).toBeVisible();
    await expect(denyPanel.locator(".interaction-actions button")).toHaveText(["拒绝", "允许本次操作"]);
    await denyPanel.getByRole("button", { name: "拒绝", exact: true }).click();
    await expect.poll(async () => (await answerCalls(app)).at(-1)?.value).toBe("deny");
    await closeInteraction(database, run.id, "live-deny", "已拒绝");
    await notifyInteractionChanged(app);
    await releaseAnswer(app);
    await expect(page.locator('.history [data-interaction-id="live-deny"] .interaction-receipt-text')).toHaveText("你已拒绝本次操作。");

    const sessionPanel = page.locator('.interaction-panel[data-interaction-id="live-session"]');
    await expect(sessionPanel).toBeVisible();
    await expect(sessionPanel.locator(".interaction-actions button")).toHaveText(["拒绝", "本会话允许此对象", "允许本次操作"]);
    await sessionPanel.getByRole("button", { name: "本会话允许此对象" }).click();
    await expect.poll(async () => (await answerCalls(app)).at(-1)?.value).toBe("allow-session");
    await closeInteraction(database, run.id, "live-session", "本会话已授权");
    await notifyInteractionChanged(app);
    await releaseAnswer(app);
    await expect(page.locator('.history [data-interaction-id="live-session"] .interaction-receipt-text')).toHaveText("你已授权本会话允许此操作。");

    const scopePanel = page.locator('.interaction-panel[data-interaction-id="live-scope"]');
    await expect(scopePanel).toBeVisible();
    await expect(scopePanel.locator(".interaction-type")).toHaveText("需要确认范围");
    await expect(scopePanel).toContainText("可以整理正文并保存。");
    await expect(scopePanel.locator(".interaction-actions button")).toHaveText(["调整需求", "按可行范围继续"]);
    if (qaDir) await page.screenshot({ path: join(qaDir, "panel-scope.png") });
    await scopePanel.getByRole("button", { name: "按可行范围继续" }).click();
    await expect.poll(async () => (await answerCalls(app)).at(-1)?.value).toBe("approve-scope");
    await closeInteraction(database, run.id, "live-scope", "已确认可行范围");
    await notifyInteractionChanged(app);
    await releaseAnswer(app);
    const scopeReceipt = page.locator('.history [data-interaction-id="live-scope"]');
    await expect(scopeReceipt).toContainText("你已确认可行范围。");
    await scopeReceipt.locator(".interaction-receipt-more > summary").click();
    await expect(scopeReceipt).toContainText("可以整理正文并保存。");
    expect(await scopeReceipt.locator(".interaction-receipt-detail").evaluate(el => {
      const style = getComputedStyle(el);
      return [style.backgroundColor, style.paddingTop, style.paddingLeft, style.borderTopLeftRadius];
    })).toEqual(["rgb(242, 242, 243)", "10px", "12px", "10px"]);

    const customPanel = page.locator('.interaction-panel[data-interaction-id="live-custom"]');
    await expect(customPanel).toBeVisible();
    await expect(customPanel.getByRole("radio", { name: "以课程表为准" })).toBeVisible();
    await customPanel.getByRole("button", { name: "自行填写" }).click();
    const customInput = customPanel.locator(".interaction-textarea");
    await expect(customInput).toBeVisible();
    await customInput.fill("按教务处口径");
    await customPanel.getByRole("button", { name: "提交回答" }).click();
    await expect.poll(async () => (await answerCalls(app)).at(-1)?.value).toBe("text:按教务处口径");
    await closeInteraction(database, run.id, "live-custom", "已回答 · 按教务处口径", { final: true });
    await notifyInteractionChanged(app);
    await releaseAnswer(app);
    await expect(page.locator(".interaction-panel")).toHaveCount(0);
    await expect(page.locator('.history [data-interaction-id="live-custom"] .interaction-receipt-text')).toHaveText("你已回答：按教务处口径。");
    await expect(page.locator(".history .task-card")).toHaveCount(0);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("交互面板适配小窗、分屏、深色与滚动稳定", async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-interaction-responsive-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  const output = join(root, "output");
  await mkdir(ask, { recursive: true });
  await mkdir(output, { recursive: true });
  const database = join(profile, "desktop.sqlite");
  const qaDir = process.env.STEPLUME_INTERACTION_QA_DIR;
  if (qaDir) await mkdir(qaDir, { recursive: true });
  const longMarkdown = [
    "## 长内容验收",
    "",
    ...Array.from({ length: 30 }, (_, index) => `第 ${index + 1} 段，用于验证滚动与固定面板不遮挡正文。`),
  ].join("\n\n");

  const store = new Store(database);
  const projects = new ProjectStorage(store.db, root, profile);
  projects.setDefault(output);
  const workspace = store.workspace(ask, "ask");
  const session = store.createSession(workspace, "响应式交互验收");
  const run = store.begin({
    workspace, session, prompt: "生成长内容并打开预览。", requestId: randomUUID(), bases: [], mode: "do",
  }, undefined, undefined, undefined, id => projects.bind(id));
  const artifactId = randomUUID();
  store.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES (?,?,?,'md')")
    .run(artifactId, run.id, "## 响应式预览文档\n\n预览内容用于分屏测试。");
  projects.record(artifactId, "响应式预览文档", "md");
  store.log(run.id, "artifact.created", "Markdown 报告", artifactId, "call-1", "响应式预览文档");
  await projects.publish(artifactId);
  store.finish(run.id, "completed", longMarkdown);
  store.db.close();

  let app: SeedApp | undefined;
  try {
    app = await launch(profile);
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await contentSize(app, 1440, 900);
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([1440, 900]);
    const post = new Store(database);
    const owner = post.connectorOwner(session) ?? "";
    const pendingRun = post.begin({
      workspace, session, prompt: "请补充响应式交互说明。", requestId: randomUUID(), bases: [], mode: "do",
      agentId: "", expertKind: "builtin",
    }, owner);
    post.status(pendingRun.id, "waiting");
    const longQuestion = "请补充培养方案的学时折算说明\n" +
      Array.from({ length: 16 }, (_, index) => `第 ${index + 1} 条：请说明该课程的理论与实践学时折算依据。`).join("\n");
    post.emit(pendingRun.id, "interaction.question", longQuestion, "responsive-question");
    const livePending = createPendingItems(post.db);
    livePending.register({
      interactionId: "responsive-question", run: pendingRun.id, session, kind: "question",
      title: "响应式交互验收", prompt: "请补充培养方案的学时折算说明", expiresAt: Date.now() + 10 * 60_000,
    });
    post.db.close();
    await notifyInteractionChanged(app);
    await openSession(page, "响应式交互验收");
    const panel = page.locator(".interaction-panel");
    const composer = page.locator(".conversation-footer .task-composer .docard");
    const readDock = () => page.evaluate(() => {
      const p = document.querySelector<HTMLElement>(".interaction-panel")!;
      const c = document.querySelector<HTMLElement>(".conversation-footer .task-composer .docard")!;
      const fields = p.querySelector<HTMLElement>(".interaction-fields")!;
      const pr = p.getBoundingClientRect();
      const cr = c.getBoundingClientRect();
      const style = getComputedStyle(p);
      const primary = p.querySelector<HTMLElement>(".interaction-button.primary");
      const primaryStyle = primary ? getComputedStyle(primary) : undefined;
      return {
        panel: [pr.left, pr.top, pr.right, pr.bottom, pr.width, pr.height],
        composer: [cr.left, cr.top, cr.right, cr.bottom, cr.width, cr.height],
        gap: cr.top - pr.bottom,
        background: style.backgroundColor,
        border: style.borderTopColor,
        headingColor: getComputedStyle(p.querySelector("h3")!).color,
        primaryBg: primaryStyle?.backgroundColor,
        primaryColor: primaryStyle?.color,
        fieldsScroll: [fields.scrollHeight, fields.clientHeight],
        pageOverflow: document.documentElement.scrollWidth - innerWidth,
        historyScrollTop: document.querySelector<HTMLElement>(".history")!.scrollTop,
      };
    });
    const resize = async (width: number, height: number) => {
      await contentSize(app!, width, height);
      await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
      await page.waitForTimeout(60);
    };
    const settle = () => page.locator(".session.conversation").evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });

    await expect(panel).toBeVisible();
    await settle();
    const desktop = await readDock();
    expect(Math.abs(desktop.panel[0] - desktop.composer[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(desktop.panel[2] - desktop.composer[2])).toBeLessThanOrEqual(1);
    expect(Math.abs(desktop.gap - 12)).toBeLessThanOrEqual(1);

    await page.locator(".history").evaluate(history => {
      history.scrollTop = 0;
      history.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    await expect(panel).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(1440);
    await settle();
    const zoomed = await readDock();
    expect(Math.abs(zoomed.panel[0] - zoomed.composer[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(zoomed.panel[2] - zoomed.composer[2])).toBeLessThanOrEqual(1);
    expect(Math.abs(zoomed.gap - 12)).toBeLessThanOrEqual(1);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1);
    });
    await resize(1440, 900);

    await page.evaluate(() => localStorage.setItem("steplume-theme", "dark"));
    await page.reload();
    await page.locator(".app-body").waitFor();
    await openSession(page, "响应式交互验收");
    await expect(page.locator(".interaction-panel")).toBeVisible();
    const dark = await readDock();
    expect(dark.background).toBe("rgb(35, 37, 42)");
    expect(dark.border).toBe("rgb(57, 59, 67)");
    expect(dark.headingColor).toBe("rgb(237, 237, 240)");
    expect(dark.primaryBg).toBe("rgb(230, 231, 233)");
    expect(dark.primaryColor).toBe("rgb(22, 23, 26)");
    if (qaDir) await page.screenshot({ path: join(qaDir, "panel-dark.png") });
    await page.evaluate(() => localStorage.removeItem("steplume-theme"));
    await page.reload();
    await page.locator(".app-body").waitFor();
    await openSession(page, "响应式交互验收");

    await resize(800, 560);
    await settle();
    const small = await readDock();
    expect(Math.abs(small.panel[0] - small.composer[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(small.panel[2] - small.composer[2])).toBeLessThanOrEqual(1);
    expect(Math.abs(small.gap - 8)).toBeLessThanOrEqual(1);
    expect(small.panel[5]).toBeLessThanOrEqual(560 * 0.37 + 1);
    expect(small.fieldsScroll[0]).toBeGreaterThan(small.fieldsScroll[1]);
    expect(small.pageOverflow).toBeLessThanOrEqual(1);
    expect(small.panel[3]).toBeLessThanOrEqual(small.composer[1]);
    if (qaDir) await page.screenshot({ path: join(qaDir, "panel-small.png") });

    await resize(1440, 900);
    await settle();
    await page.locator(".task-output .task-output-name").click();
    const preview = page.locator(".artifact-preview");
    await expect(preview).toBeVisible();
    await expect(preview.getByText("预览内容用于分屏测试。")).toBeVisible();
    await settle();
    const split = await readDock();
    expect(split.panel[0]).toBeGreaterThanOrEqual(split.composer[0] - 1);
    expect(Math.abs(split.panel[0] - split.composer[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(split.panel[2] - split.composer[2])).toBeLessThanOrEqual(1);
    expect(split.panel[4]).toBeLessThanOrEqual(516);
    expect(split.pageOverflow).toBeLessThanOrEqual(1);
    if (qaDir) await page.screenshot({ path: join(qaDir, "panel-split.png") });
    await preview.getByRole("button", { name: "关闭预览" }).click();
    await expect(preview).toHaveCount(0);

    await settle();
    await page.locator(".history").evaluate(history => {
      history.scrollTop = 0;
      history.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    await settle();
    const before = await page.evaluate(() => {
      const history = document.querySelector<HTMLElement>(".history")!;
      const anchor = document.querySelector<HTMLElement>(".history > .turn:first-child .prompt")!;
      return { scrollTop: history.scrollTop, anchorTop: anchor.getBoundingClientRect().top };
    });
    await closeInteraction(database, pendingRun.id, "responsive-question", "已回答", { final: true });
    await notifyInteractionChanged(app);
    await expect(page.locator(".interaction-panel")).toHaveCount(0);
    await settle();
    const after = await page.evaluate(() => {
      const history = document.querySelector<HTMLElement>(".history")!;
      const anchor = document.querySelector<HTMLElement>(".history > .turn:first-child .prompt")!;
      return { scrollTop: history.scrollTop, anchorTop: anchor.getBoundingClientRect().top };
    });
    expect(Math.abs(after.scrollTop - before.scrollTop)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.anchorTop - before.anchorTop)).toBeLessThanOrEqual(1);
    await expect(page.locator('.history [data-interaction-id="responsive-question"] .interaction-receipt-text')).toHaveText("你已回答。");
    if (qaDir) await page.screenshot({ path: join(qaDir, "panel-after-close.png") });
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});