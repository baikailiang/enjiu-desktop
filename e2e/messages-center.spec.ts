import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";

const SESSION_ID = "33333333-3333-3333-3333-333333333333";
const RUN_1 = "22222222-2222-2222-2222-222222222221";
const RUN_2 = "22222222-2222-2222-2222-222222222222";
const PENDING_1 = "11111111-1111-1111-1111-111111111111";
const PENDING_2 = "11111111-1111-1111-1111-111111111112";
const OUT = process.env.STEPLUME_MESSAGES_QA_DIR || "";

async function launch(profile: string) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  return electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
}

test("消息中心页按蓝湖样式承接待处理事项并持久化已读", async () => {
  test.setTimeout(150_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-messages-e2e-"));
  const workspace = join(profile, "workspace");
  await mkdir(workspace, { recursive: true });
  let app = await launch(profile);
  await (await app.firstWindow()).locator(".app-body").waitFor();
  await app.close().catch(() => undefined);

  const now = Date.now();
  const longPrompt = "这是一段比较长的待处理事项说明，用于验证消息中心描述在单行超出时显示展开按钮，展开后完整显示全部内容并出现收起按钮；同时确认右侧去处理按钮与整行内容垂直居中。";
  const db = new DatabaseSync(join(profile, "desktop.sqlite"));
  try {
    db.prepare("INSERT INTO workspaces(id,root,kind) VALUES (?,?,?)").run("w1", workspace, "ask");
    db.prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
      .run(SESSION_ID, "w1", "待处理验收", "");
  } finally {
    db.close();
  }

  if (OUT) await mkdir(OUT, { recursive: true });
  app = await launch(profile);
  try {
    let page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator(".app-body").waitFor();
    const live = new DatabaseSync(join(profile, "desktop.sqlite"));
    try {
      live.prepare("INSERT INTO runs(id,session,requestId,fingerprint,prompt,status,mode,unread) VALUES (?,?,?,?,?,?,?,?)")
        .run(RUN_1, SESSION_ID, "req-1", "fp-1", "批量整理目录演示文件", "waiting", "do", 1);
      live.prepare("INSERT INTO runs(id,session,requestId,fingerprint,prompt,status,mode,unread) VALUES (?,?,?,?,?,?,?,?)")
        .run(RUN_2, SESSION_ID, "req-2", "fp-2", "补充品牌资料", "waiting", "do", 1);
      live.prepare("INSERT INTO events(run,type,text,ref) VALUES (?,?,?,?)")
        .run(RUN_1, "interaction.approval", "执行以下操作？\n\n目录演示", PENDING_1);
      live.prepare("INSERT INTO events(run,type,text,ref) VALUES (?,?,?,?)")
        .run(RUN_2, "interaction.question", "还需要哪些信息？\n\n请补充品牌名称", PENDING_2);
      live.prepare(`INSERT INTO pending_interactions(id,run,session,kind,title,prompt,createdAt,expiresAt,state,batchId)
        VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(PENDING_1, RUN_1, SESSION_ID, "approval", "目录演示批量整理", longPrompt, now - 120_000, now + 600_000, "waiting", null);
      live.prepare(`INSERT INTO pending_interactions(id,run,session,kind,title,prompt,createdAt,expiresAt,state,batchId)
        VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(PENDING_2, RUN_2, SESSION_ID, "question", "补充品牌名称", "请补充品牌名称与需要参考的资料范围。", now - 3_600_000, now + 900_000, "waiting", null);
    } finally {
      live.close();
    }
    await page.evaluate(async (session) => window.desk.markRead(session, "22222222-2222-2222-2222-222222222222"), SESSION_ID);
    const entry = page.locator("button.pending-nav-head");
    await expect(entry.locator(".account-unread-dot")).toHaveCount(1);
    await expect(entry).toHaveAttribute("aria-label", "消息中心 · 2 项待处理");

    if (OUT) await page.screenshot({ path: join(OUT, "bell-unread.png") });
    await entry.click();
    const view = page.getByRole("region", { name: "消息中心" });
    await expect(view).toBeVisible();
    await expect(view.locator(".message-row")).toHaveCount(2);
    await expect(view.locator(".message-unread-dot")).toHaveCount(2);
    // 所有消息行样式一致：没有首行特殊高亮，整行可点（指针 + 悬停高亮）
    await expect(view.locator(".message-row.featured")).toHaveCount(0);
    await expect(view.locator(".message-row").first().locator(".message-title")).toHaveText("目录演示批量整理");
    await expect(view.locator(".message-row").nth(1)).toHaveCSS("cursor", "pointer");
    await view.locator(".message-row").nth(1).hover();
    await expect(view.locator(".message-row").nth(1)).toHaveCSS("background-color", "rgb(245, 245, 245)");
    await page.mouse.move(0, 0);

    const metrics = await view.evaluate((root) => {
      const pick = (selector: string) => root.querySelector<HTMLElement>(selector);
      const rect = (selector: string) => {
        const box = pick(selector)?.getBoundingClientRect();
        return box ? { x: +box.x.toFixed(1), y: +box.y.toFixed(1), width: +box.width.toFixed(1), height: +box.height.toFixed(1) } : null;
      };
      const style = (selector: string, keys: string[]) => {
        const el = pick(selector);
        if (!el) return null;
        const cs = getComputedStyle(el);
        return Object.fromEntries(keys.map((key) => [key, cs.getPropertyValue(key)]));
      };
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        pageScrollWidth: pick(".messages-page")?.scrollWidth,
        pageClientWidth: pick(".messages-page")?.clientWidth,
        title: { rect: rect(".messages-head h1"), style: style(".messages-head h1", ["font-size", "line-height", "font-weight", "color"]) },
        readAll: { rect: rect(".messages-read-all"), style: style(".messages-read-all", ["font-size", "line-height", "border-radius", "border-color"]) },
        closeIcon: rect(".messages-close img"),
        row: { rect: rect(".message-row"), style: style(".message-row", ["background-color", "border-radius", "padding"]) },
        icon: { rect: rect(".message-icon"), style: style(".message-icon", ["background-color", "border-radius"]) },
        iconImage: rect(".message-icon img"),
        unreadDot: { rect: rect(".message-unread-dot"), style: style(".message-unread-dot", ["background-color", "border-radius"]) },
        rowTitle: { rect: rect(".message-title"), style: style(".message-title", ["font-size", "line-height", "font-weight", "color"]) },
        desc: { rect: rect(".message-desc"), style: style(".message-desc", ["font-size", "line-height", "color"]) },
        date: { rect: rect(".message-date"), style: style(".message-date", ["font-size", "line-height", "color"]) },
        action: { rect: rect(".message-action"), style: style(".message-action", ["font-size", "line-height", "border-radius", "background-color", "color"]) },
        secondRow: rect(".message-row:nth-child(2)"),
        secondRowIcon: rect(".message-row:nth-child(2) .message-icon"),
        secondRowAction: rect(".message-row:nth-child(2) .message-action"),
      };
    });
    if (OUT) await page.screenshot({ path: join(OUT, "messages-1440.png") });

    const descToggle = view.locator(".message-row").first().locator(".message-desc-toggle");
    await expect(descToggle).toHaveText("展开");
    await descToggle.click();
    await expect(view.locator(".message-row").first().locator(".message-desc")).toHaveClass(/expanded/);
    await expect(descToggle).toHaveText("收起");
    if (OUT) await page.screenshot({ path: join(OUT, "messages-1440-expanded.png") });
    await descToggle.click();
    await expect(view.locator(".message-row").first().locator(".message-desc")).not.toHaveClass(/expanded/);
    // 展开/收起按钮不应触发整行的去处理跳转
    await expect(view).toBeVisible();

    await view.getByRole("button", { name: "全部已读" }).click();
    await expect(view.locator(".message-unread-dot")).toHaveCount(0);
    await expect(view.getByRole("button", { name: "全部已读" })).toBeDisabled();
    await expect(entry.locator(".account-unread-dot")).toHaveCount(0);
    await expect(entry).toHaveAttribute("aria-label", "消息中心");
    // 已读行不再有可点击样式，但等待中的「去处理」按钮仍保留且可点
    await expect(view.locator(".message-row").nth(1)).toHaveCSS("cursor", "auto");
    await view.locator(".message-row").nth(1).hover();
    await expect(view.locator(".message-row").nth(1)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(view.locator(".message-action")).toHaveCount(2);
    await page.mouse.move(0, 0);
    const readIds = JSON.parse(await readFile(join(profile, "pending-read.json"), "utf8")) as string[];
    expect(readIds).toEqual(expect.arrayContaining([PENDING_1, PENDING_2]));
    if (OUT) await page.screenshot({ path: join(OUT, "messages-1440-read.png") });

    await page.setViewportSize({ width: 800, height: 560 });
    await page.waitForTimeout(150);
    const narrow = await view.evaluate((root) => ({
      scrollWidth: root.scrollWidth,
      clientWidth: root.clientWidth,
      actionWidth: root.querySelector(".message-action")?.getBoundingClientRect().width,
    }));
    expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth);
    expect(narrow.actionWidth).toBe(80);
    if (OUT) await page.screenshot({ path: join(OUT, "messages-800x560.png") });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await page.waitForTimeout(100);
    if (OUT) await page.screenshot({ path: join(OUT, "messages-1440-dark.png") });
    await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });

    await view.getByRole("button", { name: "关闭消息中心" }).click();
    await expect(view).toHaveCount(0);
    await expect(page.locator(".app-body")).toBeVisible();

    // 再次进入消息中心，已读状态来自落盘记录。
    await entry.click();
    await expect(view).toBeVisible();
    await expect(view.locator(".message-unread-dot")).toHaveCount(0);
    await expect(view.getByRole("button", { name: "全部已读" })).toBeDisabled();

    // 点击去处理：定位到原待处理卡片并退出消息中心。
    await view.locator(".message-action").first().click();
    await expect(view).toHaveCount(0);
    const card = page.locator('[data-interaction-id="' + PENDING_1 + '"]');
    await expect(card).toBeVisible();

    if (OUT) await writeFile(join(OUT, "metrics.json"), JSON.stringify({
      after: metrics,
      narrow,
      readIds,
      lanhuTarget: {
        page: "1440x900，内容宽 1124，左右 30",
        title: "18/23 700 #333",
        readAll: "110x34 圆角 8 1px #ddd",
        row: "统一行 圆角 20 内边距 16/20，hover #f5f5f5，整行可点",
        icon: "36x36 圆角 10 #e6e4ff，铃铛 24",
        unreadDot: "8x8 红点 + 1px 白边",
        titleRow: "16/21 700 #333",
        desc: "14/24 #888",
        date: "14/18 #666",
        action: "80x30 圆角 6 #222 白字 13/16",
        rowGap: "首卡下 30，其余行间距 50",
      },
    }, null, 2));
  } finally {
    await app.close().catch(() => undefined);
  }

  // 重启后已读状态仍保留。
  app = await launch(profile);
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator(".app-body").waitFor();
    const restore = new DatabaseSync(join(profile, "desktop.sqlite"));
    try {
      restore.prepare("UPDATE pending_interactions SET state='waiting', settledAt=NULL, result=NULL WHERE id IN (?,?)").run(PENDING_1, PENDING_2);
      restore.prepare("UPDATE runs SET status='waiting', unread=1 WHERE id IN (?,?)").run(RUN_1, RUN_2);
    } finally {
      restore.close();
    }
    await page.evaluate(async (session) => window.desk.markRead(session, "22222222-2222-2222-2222-222222222222"), SESSION_ID);
    const entry = page.locator("button.pending-nav-head");
    await expect(entry.locator(".account-unread-dot")).toHaveCount(0);
    await expect(entry).toHaveAttribute("aria-label", "消息中心");
    await entry.click();
    const view = page.getByRole("region", { name: "消息中心" });
    await expect(view).toBeVisible();
    await expect(view.locator(".message-unread-dot")).toHaveCount(0);
    await expect(view.getByRole("button", { name: "全部已读" })).toBeDisabled();
  } finally {
    await app.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
