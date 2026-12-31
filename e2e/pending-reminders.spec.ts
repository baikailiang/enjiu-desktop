import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";

const PENDING_ID = "11111111-1111-1111-1111-111111111111";
const RUN_ID = "22222222-2222-2222-2222-222222222222";
const SESSION_ID = "33333333-3333-3333-3333-333333333333";

async function launch(profile: string) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  return electron.launch({
    args: [".", "--user-data-dir=" + profile, "--disable-gpu"],
    env,
  });
}

test("关闭桌面窗口时通知器安全退出", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-pending-close-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(profile);
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    const child = app.process();
    await app.evaluate(({ app }) => {
      process.setUncaughtExceptionCaptureCallback(error => {
        console.error(error);
        app.exit(1);
      });
    });
    const window = await app.browserWindow(page);
    await window.evaluate(win => { setTimeout(() => win.close(), 0); });
    await expect.poll(() => child.exitCode, { timeout: 15_000 }).toBe(0);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("侧栏待处理可在没有通知时定位到原卡片", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-pending-e2e-"));
  const workspace = join(profile, "workspace");
  await mkdir(workspace, { recursive: true });
  let app = await launch(profile);
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1100, height: 760 });
    const entry = page.locator("button.pending-nav-head");
    await expect(entry).toHaveCount(1);
    await expect(entry).toHaveAccessibleName("消息中心");
    await entry.click();
    const panel = page.getByRole("region", { name: "消息中心" });
    await expect(panel).toBeVisible();
    await expect(panel.locator("h1")).toHaveText("消息中心");
    await expect(panel.locator(".message-row")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "全部已读" })).toBeDisabled();
    await panel.getByRole("button", { name: "关闭消息中心" }).click();
    await expect(panel).toHaveCount(0);
    await app.close();
    app = await launch(profile);
    void app;
  } finally {
    await app.close().catch(() => undefined);
  }
  // 写入一条等待回复的审批记录后重新启动，验证侧栏列表与定位。
  const db = new DatabaseSync(join(profile, "desktop.sqlite"));
  try {
    const now = Date.now();
    db.prepare("INSERT INTO workspaces(id,root,kind) VALUES (?,?,?)").run("w1", workspace, "ask");
    db.prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
      .run(SESSION_ID, "w1", "待处理验收", "");
    db.prepare("INSERT INTO runs(id,session,requestId,fingerprint,prompt,status,mode) VALUES (?,?,?,?,?,?,?)")
      .run(RUN_ID, SESSION_ID, "req-1", "fp-1", "检查待处理事项", "waiting", "do");
    db.prepare("INSERT INTO events(run,type,text,ref) VALUES (?,?,?,?)")
      .run(RUN_ID, "interaction.approval", "执行以下操作？\n\n目录演示", PENDING_ID);
    db.prepare("INSERT INTO events(run,type,text,ref) VALUES (?,?,?,?)")
      .run(RUN_ID, "interaction.closed", "审批已超时", PENDING_ID);
    db.prepare(`INSERT INTO pending_interactions(id,run,session,kind,title,prompt,createdAt,expiresAt,state,batchId)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(PENDING_ID, RUN_ID, SESSION_ID, "approval", "待处理验收", "执行以下操作？", now - 65_000, now + 45_000, "timed-out", "44444444-4444-4444-4444-444444444444");
  } finally {
    db.close();
  }
  app = await launch(profile);
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1100, height: 760 });
    const entry = page.locator("button.pending-nav-head");
    await expect(entry).toHaveAccessibleName("消息中心");
    await entry.click();
    const panel = page.getByRole("region", { name: "消息中心" });
    await expect(panel).toBeVisible();
    await expect(panel.locator(".message-row")).toHaveCount(0);
    await expect(panel).not.toContainText("待处理验收");
    await expect(panel).not.toContainText("审批已超时");
    await panel.getByRole("button", { name: "关闭消息中心" }).click();
    await page.locator(".recent-list").getByRole("button", { name: "待处理验收", exact: true }).click();
    await expect(page.locator("h1")).toHaveCount(0);
    const card = page.locator('[data-interaction-id="' + PENDING_ID + '"]');
    await expect(card).toBeVisible();
    await expect(card.locator(".interaction-receipt-text")).toContainText("审批已超时");
    await expect(card).not.toContainText("执行以下操作？");
    await expect(card.getByRole("button", { name: "重新预览并确认" })).toBeVisible();
    await expect(page.getByRole("button", { name: "允许本次操作" })).toHaveCount(0);
  } finally {
    await app.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
});

test("新到的待处理在侧栏计数并给出一次应用内提示", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-pending-live-"));
  const workspace = join(profile, "workspace");
  await mkdir(workspace, { recursive: true });
  const dbFile = join(profile, "desktop.sqlite");
  let app = await launch(profile);
  await (await app.firstWindow()).locator(".app-body").waitFor();
  await app.close().catch(() => undefined);
  const seed = new DatabaseSync(dbFile);
  try {
    seed.prepare("INSERT INTO workspaces(id,root,kind) VALUES (?,?,?)").run("w1", workspace, "ask");
    seed.prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
      .run(SESSION_ID, "w1", "新到的事项", "");
  } finally {
    seed.close();
  }
  app = await launch(profile);
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1100, height: 760 });
    const entry = page.locator("button.pending-nav-head");
    await expect(entry.locator(".account-unread-dot")).toHaveCount(0);
    await expect(entry).toHaveAttribute("aria-label", "消息中心");
    const live = new DatabaseSync(dbFile);
    try {
      live.prepare("INSERT INTO runs(id,session,requestId,fingerprint,prompt,status,mode,unread) VALUES (?,?,?,?,?,?,?,?)")
        .run(RUN_ID, SESSION_ID, "req-2", "fp-2", "新到的事项", "waiting", "do", 1);
      live.prepare("INSERT INTO events(run,type,text,ref) VALUES (?,?,?,?)")
        .run(RUN_ID, "interaction.question", "还需要哪些信息？\n\n请补充品牌名称", PENDING_ID);
      live.prepare(`INSERT INTO pending_interactions(id,run,session,kind,title,prompt,createdAt,expiresAt,state,batchId)
        VALUES (?,?,?,?,?,?,?,?,'waiting',NULL)`)
        .run(PENDING_ID, RUN_ID, SESSION_ID, "question", "新到的事项", "还需要哪些信息？", Date.now(), Date.now() + 900_000);
    } finally {
      live.close();
    }
    // 触发一次主进程变更刷新（同时把未读置为已读）。
    await page.evaluate(async (session) => window.desk.markRead(session, "22222222-2222-2222-2222-222222222222"), SESSION_ID);

    await expect(entry.locator(".account-unread-dot")).toHaveCount(1);
    await expect(entry).toHaveAttribute("aria-label", "消息中心 · 1 项待处理");
    const notice = page.locator(".pending-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("新到的事项");
    await notice.getByRole("button", { name: "前往" }).click();
    const card = page.locator('[data-interaction-id="' + PENDING_ID + '"]');
    await expect(card).toBeVisible();
    await expect(card).toContainText("截止");
    await expect(card.getByRole("button", { name: "提交回答" })).toBeVisible();
    await expect(entry.locator(".account-unread-dot")).toHaveCount(0);
  } finally {
    await app.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
});
