import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { Store } from "../packages/agent-engine/store";

test("新建任务页对齐蓝湖样式，并支持侧栏批量操作", async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-new-task-lanhu-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  await mkdir(ask, { recursive: true });
  const store = new Store(join(profile, "desktop.sqlite"));
  const workspace = store.workspace(ask, "ask");
  for (const title of ["整理本周教研工作计划", "培养方案学时复核"]) {
    const run = store.begin({ workspace, prompt: title, requestId: randomUUID(), bases: [], mode: "do" });
    store.finish(run.id, "completed", "已完成");
  }
  store.db.close();

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    // 启动默认落在侧栏第一项「新建任务」，高亮的首个按钮应与首页一致
    await expect(page.locator(".do-entry .entry-q")).toHaveText("今天想完成什么？");
    await expect(page.locator(".primary-nav button").first()).toHaveClass(/on/);
    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    await expect(page.locator(".do-entry .entry-q")).toHaveText("今天想完成什么？");
    await expect(page.locator(".task-category")).toHaveCount(5);
    await expect(page.locator(".task-example")).toHaveCount(3);

    // 蓝湖视觉对齐断言：标题字体/行高、卡片尺寸与边框、placeholder 行高
    const heroStyle = await page.locator(".do-entry .entry-q").evaluate(el => {
      const s = getComputedStyle(el);
      return { family: s.fontFamily, size: s.fontSize, lineHeight: s.lineHeight, weight: s.fontWeight };
    });
    expect(heroStyle.family).toContain("Noto Sans SC");
    expect(heroStyle.size).toBe("30px");
    expect(heroStyle.lineHeight).toBe("30px");
    expect(heroStyle.weight).toBe("700");

    const cardStyle = await page.locator(".do-entry .docard").evaluate(el => {
      const s = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return { width: s.width, height: rect.height, borderColor: s.borderTopColor, shadow: s.boxShadow, radius: s.borderTopLeftRadius };
    });
    expect(cardStyle.width).toBe("790px");
    // 非整数缩放时 Chromium 会将 1px 边框对齐到设备像素。
    expect(Math.abs(cardStyle.height - 184)).toBeLessThanOrEqual(1);
    expect(cardStyle.borderColor).toBe("rgb(221, 221, 221)");
    expect(cardStyle.shadow).toBe("none");
    expect(cardStyle.radius).toBe("18px");

    const placeholder = await page.locator(".do-entry .token-input").evaluate(el => {
      const s = getComputedStyle(el, "::before");
      return { size: s.fontSize, lineHeight: s.lineHeight };
    });
    expect(placeholder.size).toBe("14px");
    expect(placeholder.lineHeight).toBe("22px");

    const art = page.locator(".task-hero-art");
    await expect(art).toBeVisible();
    expect(await art.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    // 宠物位于输入框后方且被输入框遮住下半身；示例 chip 位于输入框下方
    const layout = await page.evaluate(() => {
      const art = document.querySelector(".do-entry .task-hero-art") as HTMLElement;
      const card = document.querySelector(".do-entry .docard") as HTMLElement;
      const examples = document.querySelector(".do-entry .task-examples") as HTMLElement;
      return {
        artInStage: Boolean(art?.closest(".task-composer-stage")),
        artBottom: art.getBoundingClientRect().bottom,
        cardTop: card.getBoundingClientRect().top,
        cardBottom: card.getBoundingClientRect().bottom,
        examplesTop: examples.getBoundingClientRect().top,
        artZ: Number(getComputedStyle(art).zIndex),
        cardZ: Number(getComputedStyle(card).zIndex),
      };
    });
    expect(layout.artInStage).toBe(true);
    expect(layout.artBottom).toBeGreaterThan(layout.cardTop);
    expect(layout.cardZ).toBeGreaterThan(layout.artZ);
    expect(layout.examplesTop).toBeGreaterThanOrEqual(layout.cardBottom - 1);
    await page.locator(".task-example", { hasText: "整理一份本周教研活动计划" }).click();
    await expect(page.locator(".do-entry .token-input")).toHaveText("整理一份本周教研活动计划");

    const firstRow = page.locator(".recent-list .sidebar-session-row").first();
    await firstRow.hover();
    const more = firstRow.locator(".sidebar-session-more");
    await more.click();
    await page.locator(".workspace-popover button", { hasText: "批量操作" }).click();
    const bar = page.locator(".sidebar-batch-bar");
    await expect(bar).toBeVisible();
    await expect(page.locator(".sidebar-task-check")).toHaveCount(2);
    await expect(bar.locator(".batch-select-all")).toContainText("全选（1）");
    await bar.locator(".batch-select-all input").check();
    await expect(bar.locator(".batch-select-all")).toContainText("全选（2）");
    await bar.getByRole("button", { name: "归档" }).click();
    const dialog = page.getByRole("dialog", { name: "归档 2 个任务" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "归档", exact: true }).click();
    await expect(bar).toHaveCount(0);
    await expect(page.locator(".recent-list .sidebar-session-row")).toHaveCount(0);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("新建任务默认态几何对齐蓝湖并兼容多尺寸窗口", async () => {
  test.setTimeout(120_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-new-task-geometry-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const qaDir = process.env.STEPLUME_NEW_TASK_QA_DIR;
  if (qaDir) await mkdir(qaDir, { recursive: true });
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    const resize = async (width: number, height: number) => {
      await app!.evaluate(({ BrowserWindow }, size) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.setContentSize(size.width, size.height);
      }, { width, height });
      await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, height]);
    };
    const shot = async (name: string) => {
      if (qaDir) await page.screenshot({ path: join(qaDir, name) });
    };
    // 侧栏展开、收起和跨宽度断点时都会过渡 grid-template-columns。
    // 等待实际过渡结束，两帧不足以保证此时已经量到最终列宽。
    const waitForLayout = () => page.locator(".app-body").evaluate(async body => {
      await document.fonts.ready;
      await body.querySelector<HTMLImageElement>(".task-hero-art")!.decode();
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      await Promise.all(body.getAnimations().map(animation => animation.finished));
    });

    await page.locator(".app-body").waitFor();
    await resize(1440, 900);
    await expect(page.locator(".do-entry .entry-q")).toHaveText("今天想完成什么？");
    await waitForLayout();
    const metrics = await page.locator(".do-entry").evaluate(root => {
      const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
      const art = rect(".task-hero-art");
      const card = rect(".docard");
      const chips = Array.from(root.querySelectorAll(".task-example"), el => el.getBoundingClientRect());
      return {
        viewport: [innerWidth, innerHeight],
        art: [art.width, art.height, card.right - art.right, card.top - art.top, art.bottom - card.top],
        card: [card.top, card.width, card.height, card.top - rect(".task-categories").bottom],
        whiteHeight: rect(".ownership-bar").top - card.top,
        chipHeights: chips.map(chip => chip.height),
        examples: [rect(".task-examples .entry-label").top - card.bottom, chips[0].top - card.bottom,
          chips[1].top - chips[0].bottom, chips[2].top - chips[1].bottom],
        whitespace: [Math.min(art.top, rect(".entry-q").top), innerHeight - chips[2].bottom],
      };
    });
    expect(metrics.viewport).toEqual([1440, 900]);
    const near = (values: number[], targets: number[]) => {
      expect(values).toHaveLength(targets.length);
      values.forEach((value, index) => expect(Math.abs(value - targets[index])).toBeLessThanOrEqual(1));
    };
    near(metrics.art, [120, 160, 39, 125, 35]);
    near(metrics.card, [332, 790, 184, 20]);
    near([metrics.whiteHeight], [144]);
    near(metrics.chipHeights, [31, 31, 31]);
    near(metrics.examples, [50, 79, 12, 12]);
    near(metrics.whitespace, [207, 188]);
    if (qaDir) await writeFile(join(qaDir, "actual-metrics.json"), JSON.stringify({ desktop: metrics, responsive: [] }, null, 2));
    await shot("actual-1440.png");

    const cases = [
      { width: 1220, height: 820, collapsed: false, shot: "actual-1220.png" },
      { width: 1024, height: 768, collapsed: false, shot: "actual-1024.png" },
      { width: 800, height: 560, collapsed: false, shot: "actual-800.png" },
      { width: 800, height: 560, collapsed: true, shot: "actual-800-collapsed.png" },
    ];
    const responsive: Array<Record<string, unknown>> = [];
    for (const item of cases) {
      await resize(item.width, item.height);
      const collapsed = await page.locator(".app-body").evaluate(el => el.classList.contains("sidebar-collapsed"));
      if (collapsed !== item.collapsed) await page.locator("button.sidebar-toggle").click();
      await expect(page.locator(".app-body")).toHaveClass(item.collapsed ? /sidebar-collapsed/ : /^(?!.*sidebar-collapsed).*$/);
      await waitForLayout();
      const layout = await page.locator(".do-entry").evaluate(root => {
        const art = root.querySelector(".task-hero-art")!.getBoundingClientRect();
        const area = root.getBoundingClientRect();
        const core = root.querySelector(".entry-core")!.getBoundingClientRect();
        const card = root.querySelector(".docard")!.getBoundingClientRect();
        const firstSample = root.querySelector(".task-example")!.getBoundingClientRect();
        const categories = Array.from(root.querySelectorAll(".task-category"), el => el.getBoundingClientRect());
        const overlaps = categories.some(rect =>
          !(art.right <= rect.left || rect.right <= art.left || art.bottom <= rect.top || rect.bottom <= art.top));
        return {
          viewport: [innerWidth, innerHeight],
          sidebarWidth: document.querySelector(".shell-sidebar")!.getBoundingClientRect().width,
          overlap: overlaps,
          scrollWidth: root.scrollWidth,
          clientWidth: root.clientWidth,
          scrollHeight: root.scrollHeight,
          clientHeight: root.clientHeight,
          artWidth: art.width,
          artRight: card.right - art.right,
          artRise: card.top - art.top,
          categoryRows: new Set(categories.map(rect => Math.round(rect.top))).size,
          coreTop: core.top - area.top,
          coreBottom: area.bottom - core.bottom,
          firstSampleGap: firstSample.top - card.bottom,
        };
      });
      expect(layout.viewport).toEqual([item.width, item.height]);
      expect(layout.overlap).toBe(false);
      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
      expect(layout.scrollHeight).toBeLessThanOrEqual(layout.clientHeight + 1);
      near([layout.sidebarWidth], [item.collapsed ? 64 : item.width <= 1100 ? 224 : 280]);
      near([layout.artWidth, layout.artRight, layout.artRise, layout.firstSampleGap],
        item.height <= 640 ? [90, 12, 93, 53] : [120, 39, 125, 79]);
      expect(layout.categoryRows).toBe(item.width === 800 && !item.collapsed ? 2 : 1);
      if (item.height <= 640) near([layout.coreTop], [layout.coreBottom]);
      else near([layout.coreTop + item.height - layout.clientHeight - layout.coreBottom], [20]);
      if (item.width === 800 && !item.collapsed) {
        expect(Math.abs(layout.coreTop - 24)).toBeLessThanOrEqual(1.5);
      }
      responsive.push({ name: item.shot, collapsed: item.collapsed, ...layout });
      await shot(item.shot);
    }
    if (qaDir) await writeFile(join(qaDir, "actual-metrics.json"), JSON.stringify({ desktop: metrics, responsive }, null, 2));

    await page.locator(".task-example", { hasText: "整理一份本周教研活动计划" }).click();
    await expect(page.locator(".do-entry .token-input")).toHaveText("整理一份本周教研活动计划");
    await page.locator(".do-entry .token-input").fill(Array.from({ length: 30 }, (_, index) => `第 ${index + 1} 行任务说明`).join("\n"));
    expect(await page.locator(".do-entry").evaluate(root => root.scrollHeight > root.clientHeight)).toBe(true);
    await page.locator(".task-example").last().scrollIntoViewIfNeeded();
    await expect(page.locator(".task-example").last()).toBeInViewport();
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    await expect(page.locator(".ask-entry .entry-q")).toHaveText("今天想聊什么？");
    await expect(page.locator(".ask-entry .ask-hero-sub")).toHaveText("问个问题、解读资料，或一起理清思路。");
    await expect(page.locator(".ask-entry .task-composer-stage")).toHaveCount(0);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
