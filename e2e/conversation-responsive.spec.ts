import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";

const askTitle = "形成性评价和总结性评价";
const taskTitle = "培养方案学时复核";
const askPrompt = "形成性评价和总结性评价有什么区别？请用课堂例子解释。";
const askMarkdown = [
  "## 区别在于评价发生的时点和用途。",
  "",
  "形成性评价发生在学习过程中，用来发现困难、调整教学。  ",
  "比如，课中做一道小测，教师根据错题再讲一次关键概念。",
  "",
  "总结性评价通常在一个教学阶段结束时，用来判断学习成果。  ",
  "比如，期末用一份试卷或项目作品评定学生的达成水平。",
].join("\n");
const taskPrompt = "请复核智能制造专业培养方案，列出学时差异和待补资料。";
const taskMarkdown = [
  "## 复核结果",
  "",
  "已核对 24 门课程。2 门课程的理论与实践学时合计不一致，另有 1 项资料待补。",
  "",
  "1. 机械制图 · 课程表 64 学时，培养方案 60 学时。",
  "2. 工业机器人实训 · 课程表 32 学时，培养方案 36 学时。",
  "3. 岗位实习 · 缺少折算依据，待补实习周数和折算标准。",
].join("\n");
const longMarkdown = [
  "## 长内容验收",
  "",
  "超长地址 https://example.com/" + "a".repeat(240),
  "",
  "| 项目 | 说明 |",
  "| --- | --- |",
  "| 字段 | " + "很长的中文内容".repeat(20) + " |",
  "",
  "```js",
  "const veryLongValue = \"" + "x".repeat(200) + "\";",
  "```",
  "",
  "最后一段用于验证没有页面级横向溢出。",
].join("\n");
const combinedMarkdown = [
  "第一行  ",
  "第二行",
  "",
  "第一行",
  "第二行",
  "",
  "1. 主项",
  "   - 子项",
  "",
  "```js",
  "    nested();",
  "```",
  "",
  "`a  b`",
  "",
  "[测试](javascript:alert(1))",
].join("\n");
const shortStability = askMarkdown;
const longStability = [
  askMarkdown,
  ...Array.from({ length: 36 }, (_, index) => `\n\n第 ${index + 1} 段，观察滚动跟随与回答结束时的内容位置。`),
].join("");

test("会话列宽、双排输入框、预览拖拽与窄窗响应式", async () => {
  test.setTimeout(240_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-conversation-responsive-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  const output = join(root, "output");
  const longTitle = "长内容溢出验收";
  const qaDir = process.env.STEPLUME_FINAL_QA_DIR;
  if (qaDir) await mkdir(qaDir, { recursive: true });
  const finalMetrics: Record<string, unknown> = {};
  await mkdir(ask, { recursive: true });
  await mkdir(output, { recursive: true });
  const database = join(profile, "desktop.sqlite");
  const store = new Store(database);
  const projects = new ProjectStorage(store.db, root, profile);
  projects.setDefault(output);
  const workspace = store.workspace(ask, "ask");

  const askSession = store.createSession(workspace, askTitle);
  const askRun = store.begin({
    workspace, session: askSession, prompt: askPrompt, requestId: randomUUID(), bases: [], mode: "ask",
    agentId: "", expertKind: "builtin",
  });
  store.finish(askRun.id, "completed", askMarkdown);

  const taskSession = store.createSession(workspace, taskTitle);
  const taskRun = store.begin({
    workspace, session: taskSession, prompt: taskPrompt, requestId: randomUUID(), bases: [], mode: "do",
    agentId: "", expertKind: "builtin",
  }, undefined, undefined, undefined, id => projects.bind(id));
  const artifactId = randomUUID();
  store.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES (?,?,?,'md')")
    .run(artifactId, taskRun.id, taskMarkdown);
  projects.record(artifactId, "培养方案学时复核结果", "md");
  store.log(taskRun.id, "artifact.created", "Markdown 报告", artifactId, "call-1", "培养方案学时复核结果");
  await projects.publish(artifactId);
  store.finish(taskRun.id, "completed", taskMarkdown);

  const longSession = store.createSession(workspace, longTitle);
  const longRun = store.begin({
    workspace, session: longSession, prompt: "检查长内容换行与滚动。", requestId: randomUUID(), bases: [], mode: "ask",
    agentId: "", expertKind: "builtin",
  });
  store.finish(longRun.id, "completed", longMarkdown);
  store.db.close();

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    const resize = async (width: number, height: number) => {
      await app!.evaluate(({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height);
      }, { width, height });
      await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, height]);
    };
    const waitLayout = () => page.locator(".session.conversation").evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    const settleGrid = () => page.waitForTimeout(260);
    const openSession = async (title: string) => {
      await page.locator(".recent-list").getByRole("button", { name: title, exact: true }).click();
      await expect(page.locator(".session .session-bar b")).toHaveText(title);
      await waitLayout();
    };
    const readLayout = () => page.locator(".session.conversation").evaluate(root => {
      const area = root.getBoundingClientRect();
      const turns = [...root.querySelectorAll<HTMLElement>(".history > .turn")];
      const turn = turns.at(-1)!;
      const turnBox = turn.getBoundingClientRect();
      const composer = root.querySelector<HTMLElement>(".conversation-footer .task-composer")!;
      const composerCard = composer.querySelector<HTMLElement>(":is(.askbox, .docard)")!;
      const composerBox = composer.getBoundingClientRect();
      const composerStyle = getComputedStyle(composerCard);
      const token = composer.querySelector<HTMLElement>(".token-input")!;
      const tokenStyle = getComputedStyle(token);
      const placeholder = getComputedStyle(token, "::before");
      const send = composer.querySelector<HTMLElement>(".send")!;
      const sendStyle = getComputedStyle(send);
      const sendBox = send.getBoundingClientRect();
      const prompt = root.querySelector<HTMLElement>(".history > .turn:last-of-type .prompt-wrap, .history > .turn:last-of-type .prompt");
      const promptBox = prompt?.getBoundingClientRect();
      return {
        viewport: [innerWidth, innerHeight],
        area: [area.left, area.right, area.width],
        turn: [turnBox.left, turnBox.right, turnBox.width],
        composer: [composerBox.left, composerBox.top, composerBox.right, composerBox.bottom, composerBox.width, composerBox.height],
        promptRight: promptBox?.right ?? null,
        history: [root.querySelector(".history")!.scrollWidth, root.querySelector(".history")!.clientWidth],
        turnScroll: [turn.scrollWidth, turn.clientWidth],
        prose: [...root.querySelectorAll<HTMLElement>(".task-prose")].map(el => [el.scrollWidth, el.clientWidth]),
        composerStyle: {
          radius: composerStyle.borderRadius,
          border: composerStyle.borderTopColor,
          shadow: composerStyle.boxShadow,
          background: composerStyle.backgroundColor,
        },
        token: [tokenStyle.fontSize, tokenStyle.lineHeight, tokenStyle.color],
        placeholder: [placeholder.fontSize, placeholder.lineHeight, placeholder.color],
        send: [sendBox.width, sendBox.height, sendStyle.borderTopLeftRadius],
        ownership: [
          root.querySelector<HTMLElement>(".conversation-footer .ownership-readonly")?.textContent ?? null,
          root.querySelector<HTMLElement>(".conversation-footer .ownership-bar")?.getBoundingClientRect().height ?? null,
          root.querySelectorAll(".conversation-footer .ownership-trigger, .conversation-footer .ownership-clear").length,
        ],
      };
    });
    const expectedWidths: Record<number, number> = {
      1440: 1160, 1280: 1000, 1101: 821, 1100: 876, 1024: 800, 900: 676, 800: 576,
    };
    const viewports = [
      { width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 1101, height: 800 },
      { width: 1100, height: 800 }, { width: 1024, height: 800 }, { width: 900, height: 800 },
      { width: 800, height: 560 },
    ];
    const viewportRows: Array<Record<string, unknown>> = [];
    for (const viewport of viewports) {
      await resize(viewport.width, viewport.height);
      await settleGrid();
      for (const title of [askTitle, taskTitle]) {
        await openSession(title);
        const layout = await readLayout();
        const W = layout.area[2];
        const C = Math.min(778, W - 64);
        expect(Math.abs(W - expectedWidths[viewport.width])).toBeLessThanOrEqual(1);
        expect(Math.abs(layout.turn[2] - C)).toBeLessThanOrEqual(1);
        expect(Math.abs(layout.composer[4] - C)).toBeLessThanOrEqual(1);
        expect(Math.abs(layout.turn[0] - layout.composer[0])).toBeLessThanOrEqual(1);
        expect(Math.abs(layout.turn[1] - layout.composer[2])).toBeLessThanOrEqual(1);
        expect(layout.turn[0] - layout.area[0]).toBeGreaterThanOrEqual(31.5);
        expect(layout.area[1] - layout.turn[1]).toBeGreaterThanOrEqual(31.5);
        expect(Math.abs((layout.turn[0] - layout.area[0]) - (layout.area[1] - layout.turn[1]))).toBeLessThanOrEqual(1.5);
        expect(Math.abs(layout.composer[5] - (title === askTitle ? 60 : 145))).toBeLessThanOrEqual(1);
        const bottomGap = Math.min(40, Math.max(14, viewport.height * 0.1 - 50));
        expect(Math.abs((viewport.height - layout.composer[3]) - bottomGap)).toBeLessThanOrEqual(1);
        if (viewport.width === 1440) {
          expect(Math.abs(layout.composer[0] - 471)).toBeLessThanOrEqual(1);
          expect(Math.abs(layout.composer[1] - (title === askTitle ? 800 : 715))).toBeLessThanOrEqual(1);
          expect(Math.abs(layout.composer[3] - 860)).toBeLessThanOrEqual(1);
          expect(layout.composerStyle.radius).toBe("18px");
          expect(layout.composerStyle.border).toBe(title === askTitle ? "rgb(229, 229, 231)" : "rgb(221, 221, 221)");
          expect(layout.composerStyle.shadow).toBe("none");
          expect(layout.composerStyle.background).toBe("rgb(255, 255, 255)");
          expect(layout.token).toEqual(["14px", "22px", title === askTitle ? "rgb(51, 51, 51)" : "rgb(31, 33, 36)"]);
          expect(layout.placeholder).toEqual(["14px", "22px", "rgb(153, 153, 153)"]);
          expect(Math.abs(layout.send[0] - (title === askTitle ? 32 : 31.67))).toBeLessThanOrEqual(0.2);
          expect(Math.abs(layout.send[1] - (title === askTitle ? 32 : 31.67))).toBeLessThanOrEqual(0.2);
          expect(layout.send[2]).toBe(title === askTitle ? "8px" : "10px");
          expect(layout.ownership[0]).toBeNull();
          expect(layout.ownership[1]).toBeNull();
          expect(layout.ownership[2]).toBe(0);
          expect(layout.promptRight).not.toBeNull();
          expect(Math.abs(layout.promptRight! - layout.turn[1])).toBeLessThanOrEqual(1);
        }
        expect(layout.history[0]).toBeLessThanOrEqual(layout.history[1] + 1);
        expect(layout.turnScroll[0]).toBeLessThanOrEqual(layout.turnScroll[1] + 1);
        layout.prose.forEach(([scroll, client]) => expect(scroll).toBeLessThanOrEqual(client + 1));
        if (qaDir && [1440, 800].includes(viewport.width)) {
          await page.screenshot({ path: join(qaDir, (title === askTitle ? "ask" : "task") + "-" + viewport.width + ".png") });
        }
        if (viewport.width === 1440) {
          finalMetrics[title === askTitle ? "ask1440" : "task1440"] = layout;
        }
        if (title === askTitle) {
          viewportRows.push({
            viewport: [viewport.width, viewport.height],
            areaWidth: W,
            columnWidth: C,
            turnWidth: layout.turn[2],
            composerWidth: layout.composer[4],
            composerHeight: layout.composer[5],
            gutterLeft: layout.turn[0] - layout.area[0],
            gutterRight: layout.area[1] - layout.turn[1],
            bottomGap: viewport.height - layout.composer[3],
          });
        }
      }
    }
    finalMetrics.viewports = viewportRows;

    // 长内容、滚动条和页面级横向溢出。
    await resize(800, 560);
    await openSession(longTitle);
    const longLayout = await page.locator(".session.conversation").evaluate(root => {
      const area = root.getBoundingClientRect();
      const turn = root.querySelector<HTMLElement>(".history > .turn")!.getBoundingClientRect();
      const composer = root.querySelector<HTMLElement>(".conversation-footer .task-composer :is(.askbox, .docard)")!.getBoundingClientRect();
      const history = root.querySelector<HTMLElement>(".history")!;
      return {
        pageOverflow: document.documentElement.scrollWidth - innerWidth,
        turn: [turn.left, turn.right, turn.width],
        composer: [composer.left, composer.right, composer.width],
        area: [area.left, area.right, area.width],
        historyOverflow: history.scrollWidth - history.clientWidth,
        canScroll: history.scrollHeight > history.clientHeight,
        prose: [...root.querySelectorAll<HTMLElement>(".task-prose")].map(el => el.scrollWidth - el.clientWidth),
        table: root.querySelector<HTMLElement>(".task-table-scroll")?.scrollWidth ?? 0,
        code: root.querySelector<HTMLElement>("pre")?.scrollWidth ?? 0,
      };
    });
    expect(longLayout.pageOverflow).toBeLessThanOrEqual(1);
    expect(longLayout.historyOverflow).toBeLessThanOrEqual(1);
    expect(longLayout.canScroll).toBe(true);
    expect(longLayout.area[2]).toBeCloseTo(576, 1);
    expect(Math.abs(longLayout.turn[2] - 512)).toBeLessThanOrEqual(1);
    expect(Math.abs(longLayout.composer[2] - 512)).toBeLessThanOrEqual(1);
    expect(Math.abs(longLayout.turn[0] - longLayout.composer[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(longLayout.turn[1] - longLayout.composer[1])).toBeLessThanOrEqual(1);
    expect(longLayout.turn[0] - longLayout.area[0]).toBeGreaterThanOrEqual(31.5);
    finalMetrics.long = longLayout;
    longLayout.prose.forEach(overflow => expect(overflow).toBeLessThanOrEqual(1));
    expect(longLayout.table).toBeGreaterThan(0);
    expect(longLayout.code).toBeGreaterThan(0);

    // 侧栏收起后仍依据实际会话区重新计算列宽。
    await resize(1440, 900);
    await openSession(askTitle);
    await page.locator("button.sidebar-toggle").click();
    await expect(page.locator(".app-body")).toHaveClass(/sidebar-collapsed/);
    await expect.poll(() => page.locator(".session.conversation").evaluate(el => Math.round(el.getBoundingClientRect().width))).toBe(1376);
    await waitLayout();
    const collapsed = await readLayout();
    expect(Math.abs(collapsed.area[2] - 1376)).toBeLessThanOrEqual(1);
    expect(Math.abs(collapsed.turn[2] - 778)).toBeLessThanOrEqual(1);
    expect(Math.abs(collapsed.turn[0] - collapsed.composer[0])).toBeLessThanOrEqual(1);
    expect(collapsed.turn[0] - collapsed.area[0]).toBeGreaterThanOrEqual(31.5);
    await page.locator("button.sidebar-toggle").click();
    await expect(page.locator(".app-body")).not.toHaveClass(/sidebar-collapsed/);

    // 125% 缩放仍按实际 CSS 宽度保持列宽与对齐。
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(1440);
    await waitLayout();
    const zoomed = await readLayout();
    const zoomW = zoomed.area[2];
    expect(Math.abs(zoomed.turn[2] - Math.min(778, zoomW - 64))).toBeLessThanOrEqual(1);
    expect(Math.abs(zoomed.composer[4] - zoomed.turn[2])).toBeLessThanOrEqual(1);
    expect(Math.abs(zoomed.turn[0] - zoomed.composer[0])).toBeLessThanOrEqual(1);
    expect(zoomed.turn[0] - zoomed.area[0]).toBeGreaterThanOrEqual(31.5);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1);
    });
    await resize(1440, 900);
    await waitLayout();

    // 预览打开、拉宽后缩窗、再拉回和关闭。
    await openSession(taskTitle);
    await page.locator(".task-output .task-output-name").click();
    const preview = page.locator(".artifact-preview");
    await expect(preview).toBeVisible();
    await expect(preview.getByText("已核对 24 门课程", { exact: false })).toBeVisible();
    await waitLayout();
    const splitStart = await readLayout();
    expect(Math.abs(splitStart.area[2] - 555.2)).toBeLessThanOrEqual(1.5);
    expect(splitStart.area[2]).toBeGreaterThanOrEqual(360);
    expect(Math.abs(splitStart.turn[2] - Math.min(778, splitStart.area[2] - 64))).toBeLessThanOrEqual(1);
    expect(Math.abs(splitStart.composer[4] - splitStart.turn[2])).toBeLessThanOrEqual(1);
    expect(Math.abs(splitStart.turn[0] - splitStart.composer[0])).toBeLessThanOrEqual(1);
    const resizer = page.locator(".artifact-preview-resizer");
    const handle = await resizer.boundingBox();
    expect(handle).not.toBeNull();
    await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle!.x + handle!.width / 2 - 335, handle!.y + handle!.height / 2, { steps: 8 });
    await page.mouse.up();
    await settleGrid();
    await waitLayout();
    const dragged = await readLayout();
    expect(Math.abs(dragged.area[2] - 360)).toBeLessThanOrEqual(1.5);
    expect(dragged.area[2]).toBeGreaterThanOrEqual(359.5);
    expect(Math.abs(dragged.turn[2] - 296)).toBeLessThanOrEqual(1);
    expect(Math.abs(dragged.turn[2] - Math.min(778, dragged.area[2] - 64))).toBeLessThanOrEqual(1);
    expect(Math.abs(dragged.turn[0] - dragged.composer[0])).toBeLessThanOrEqual(1);
    for (const width of [1280, 1100, 1024, 921]) {
      await resize(width, 800);
      await settleGrid();
      await waitLayout();
      const layout = await readLayout();
      expect(layout.area[2]).toBeGreaterThanOrEqual(359.5);
      expect(Math.abs(layout.turn[2] - Math.min(778, layout.area[2] - 64))).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.composer[4] - layout.turn[2])).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.turn[0] - layout.composer[0])).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      await expect(preview).toBeVisible();
      await expect(preview.getByRole("button", { name: "关闭预览" })).toBeVisible();
      if (qaDir && width === 1024) {
        await page.screenshot({ path: join(qaDir, "split-dragged-1024.png") });
      }
    }
    for (const width of [920, 800]) {
      await resize(width, 720);
      await settleGrid();
      await waitLayout();
      const layout = await readLayout();
      expect(layout.area[2]).toBeGreaterThan(360);
      expect(Math.abs(layout.turn[2] - Math.min(778, layout.area[2] - 64))).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.composer[4] - layout.turn[2])).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.turn[0] - layout.composer[0])).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      await expect(preview.getByRole("button", { name: "关闭预览" })).toBeVisible();
    }
    await resize(1440, 900);
    await settleGrid();
    await waitLayout();
    const handleBack = await resizer.boundingBox();
    expect(handleBack).not.toBeNull();
    await page.mouse.move(handleBack!.x + handleBack!.width / 2, handleBack!.y + handleBack!.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBack!.x + handleBack!.width / 2 + 335, handleBack!.y + handleBack!.height / 2, { steps: 8 });
    await page.mouse.up();
    await settleGrid();
    await waitLayout();
    const draggedBack = await readLayout();
    expect(Math.abs(draggedBack.area[2] - 695)).toBeLessThanOrEqual(2);
    expect(draggedBack.area[2]).toBeGreaterThan(360);
    expect(Math.abs(draggedBack.turn[2] - draggedBack.composer[4])).toBeLessThanOrEqual(1);
    await preview.getByRole("button", { name: "关闭预览" }).click();
    await expect(preview).toHaveCount(0);
    await settleGrid();
    await waitLayout();
    const restored = await readLayout();
    expect(Math.abs(restored.area[2] - 1160)).toBeLessThanOrEqual(1);
    expect(Math.abs(restored.turn[2] - 778)).toBeLessThanOrEqual(1);
    expect(Math.abs(restored.composer[4] - 778)).toBeLessThanOrEqual(1);
    finalMetrics.dragged = dragged;
    finalMetrics.draggedBack = draggedBack;
    finalMetrics.restored = restored;
    if (qaDir) await writeFile(join(qaDir, "layout-metrics.json"), JSON.stringify(finalMetrics, null, 2));
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("Markdown 空白保真与同轮流式到终稿位置稳定", async () => {
  test.setTimeout(240_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-conversation-stability-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  const qaDir = process.env.STEPLUME_FINAL_QA_DIR;
  if (qaDir) await mkdir(qaDir, { recursive: true });
  const stabilityMetrics: Record<string, unknown> = {};
  await mkdir(ask, { recursive: true });
  const database = join(profile, "desktop.sqlite");
  const store = new Store(database);
  const workspace = store.workspace(ask, "ask");
  const mdAskSession = store.createSession(workspace, "Markdown聊天验收");
  const mdAskRun = store.begin({
    workspace, session: mdAskSession, prompt: "验证 Markdown 空白。", requestId: randomUUID(), bases: [], mode: "ask",
    agentId: "", expertKind: "builtin",
  });
  store.finish(mdAskRun.id, "completed", combinedMarkdown);
  const mdTaskSession = store.createSession(workspace, "Markdown任务验收");
  const mdTaskRun = store.begin({
    workspace, session: mdTaskSession, prompt: "验证任务 Markdown 空白。", requestId: randomUUID(), bases: [], mode: "do",
    agentId: "", expertKind: "builtin",
  });
  store.finish(mdTaskRun.id, "completed", combinedMarkdown);
  store.db.close();

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
    });
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1440, 900]);
    const openSession = async (title: string) => {
      await page.locator(".recent-list").getByRole("button", { name: title, exact: true }).click();
      await expect(page.locator(".session .session-bar b")).toHaveText(title);
    };
    const markdownMetrics = (selector: string) => page.locator(selector).evaluate(root => {
      const paragraphs = [...root.querySelectorAll(":scope > p")];
      return {
        hardBreaks: paragraphs[0]?.querySelectorAll("br").length ?? -1,
        softBreaks: paragraphs[1]?.querySelectorAll("br").length ?? -1,
        nested: root.querySelectorAll("ol > li > ul > li").length,
        code: root.querySelector("pre code")?.textContent ?? "",
        inline: root.querySelector("p code")?.textContent ?? "",
        links: root.querySelectorAll("a[href]").length,
      };
    });
    const verifyMarkdown = (metrics: Awaited<ReturnType<typeof markdownMetrics>>) => {
      expect(metrics.hardBreaks).toBe(1);
      expect(metrics.softBreaks).toBe(0);
      expect(metrics.nested).toBe(1);
      expect(metrics.code).toBe("    nested();\n");
      expect(metrics.inline).toBe("a  b");
      expect(metrics.links).toBe(0);
    };

    await openSession("Markdown聊天验收");
    verifyMarkdown(await markdownMetrics(".turn-result > .task-prose"));
    if (qaDir) await page.screenshot({ path: join(qaDir, "markdown-chat.png") });
    await page.locator(".turn .reply-wrap").hover();
    await page.locator(".reply-meta .prompt-copy").click();
    await expect.poll(() => app!.evaluate(({ clipboard }) => clipboard.readText())).toBe(combinedMarkdown);

    await openSession("Markdown任务验收");
    verifyMarkdown(await markdownMetrics(".turn-result > .task-prose"));
    if (qaDir) await page.screenshot({ path: join(qaDir, "markdown-task.png") });
    await page.locator(".turn .reply-wrap").hover();
    await page.locator(".reply-meta .prompt-copy").click();
    await expect.poll(() => app!.evaluate(({ clipboard }) => clipboard.readText())).toBe(combinedMarkdown);

    // 运行态在应用启动后写入，再触发同一轮的完成状态。
    const post = new Store(database);
    const owner = post.connectorOwner(mdAskSession) ?? "";
    const postWorkspace = post.workspace(ask, "ask");
    const createRunning = (title: string, mode: "ask" | "do", prompt: string, progress?: string) => {
      const session = post.createSession(postWorkspace, title, "", owner);
      const run = post.begin({
        workspace: postWorkspace, session, prompt, requestId: randomUUID(), bases: [], mode,
        agentId: "", expertKind: "builtin",
      }, owner);
      if (progress) post.emit(run.id, "message.progress", progress);
      return { session, run: run.id };
    };
    const markdownStream = createRunning("Markdown流式验收", "ask", "流式检查 Markdown。");
    const shortStable = createRunning("稳定短文", "ask", "检查短文稳定。");
    const longStable = createRunning("稳定长文", "ask", "检查长文稳定。");
    const taskStable = createRunning("稳定任务", "do", "检查任务稳定。", "正在核对课程学时。");
    const scrollStable = createRunning("稳定上滚", "ask", "检查上滚稳定。");
    post.db.close();

    await page.reload();
    await page.locator(".app-body").waitFor();
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1440, 900]);
    const sendLive = (runId: string, session: string, text: string) => app!.evaluate(({ BrowserWindow }, update) => {
      BrowserWindow.getAllWindows()[0].webContents.send("task:live-text", update);
    }, { runId, session, text });
    const finishRun = async (runId: string, result: string) => {
      const db = new DatabaseSync(database);
      try {
        const now = Date.now();
        db.prepare("UPDATE runs SET status='completed',result=?,unread=1 WHERE id=?").run(result, runId);
        db.prepare("INSERT INTO events(run,type,text,ref,at) VALUES (?,?,?,?,?)")
          .run(runId, "run.completed", result, "", now);
      } finally {
        db.close();
      }
      await app!.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.send("changed");
      });
    };
    const waitStable = () => page.locator(".session.conversation").evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    const anchorTops = (containerSelector: string) => page.locator(containerSelector).evaluate(root => {
      const history = root.closest(".session")!.querySelector<HTMLElement>(".history")!;
      const blocks = [...root.querySelectorAll(":scope > .task-prose > *")];
      return {
        scrollTop: history.scrollTop,
        heights: blocks.map(item => item.getBoundingClientRect().height),
        tops: blocks.map(item => item.getBoundingClientRect().top),
      };
    });
    const measureTransition = async (
      title: string, target: { session: string; run: string }, text: string,
      options: { scrollUp?: boolean; shot?: string } = {},
    ) => {
      await openSession(title);
      await sendLive(target.run, target.session, text);
      const liveSelector = ".turn[data-run-id='" + target.run + "'] > .reply-wrap > [data-live-answer]";
      await expect(page.locator(liveSelector)).toBeVisible();
      await waitStable();
      if (options.scrollUp) {
        await page.locator(".history").evaluate(history => {
          history.scrollTop = 0;
          history.dispatchEvent(new Event("scroll", { bubbles: true }));
        });
        await expect(page.locator(".task-jump")).toBeVisible();
        await waitStable();
      }
      const before = await anchorTops(liveSelector);
      if (qaDir && options.shot) await page.screenshot({ path: join(qaDir, options.shot + "-live.png") });
      await finishRun(target.run, text);
      const finalSelector = ".turn[data-run-id='" + target.run + "'] > .reply-wrap > .turn-result";
      await expect(page.locator(finalSelector)).toBeVisible();
      await waitStable();
      const after = await anchorTops(finalSelector);
      if (qaDir && options.shot) await page.screenshot({ path: join(qaDir, options.shot + "-final.png") });
      expect(after.heights).toEqual(before.heights);
      const maxDelta = Math.max(...after.tops.map((top, index) => Math.abs(top - before.tops[index])));
      expect(maxDelta).toBeLessThanOrEqual(1);
      if (options.scrollUp) expect(Math.abs(after.scrollTop - before.scrollTop)).toBeLessThanOrEqual(1);
      return { maxDelta, before: before.tops, after: after.tops, scrollBefore: before.scrollTop, scrollAfter: after.scrollTop };
    };

    const shortDelta = await measureTransition("稳定短文", shortStable, shortStability);
    const longDelta = await measureTransition("稳定长文", longStable, longStability, { shot: "long" });
    const taskDelta = await measureTransition("稳定任务", taskStable, longStability, { shot: "task" });
    const scrollDelta = await measureTransition("稳定上滚", scrollStable, longStability, { scrollUp: true });
    stabilityMetrics.short = shortDelta;
    stabilityMetrics.long = longDelta;
    stabilityMetrics.task = taskDelta;
    stabilityMetrics.scroll = scrollDelta;
    expect(shortDelta.maxDelta).toBeLessThanOrEqual(1);
    expect(longDelta.maxDelta).toBeLessThanOrEqual(1);
    expect(taskDelta.maxDelta).toBeLessThanOrEqual(1);
    expect(scrollDelta.maxDelta).toBeLessThanOrEqual(1);
    expect(Math.abs(scrollDelta.scrollAfter - scrollDelta.scrollBefore)).toBeLessThanOrEqual(1);

    // 同一轮 Markdown 从流式到终稿也保留原始空白，并只保留一份回答。
    await openSession("Markdown流式验收");
    await sendLive(markdownStream.run, markdownStream.session, combinedMarkdown);
    await expect(page.locator(".task-progress[data-live-answer] > .task-prose")).toBeVisible();
    verifyMarkdown(await markdownMetrics(".task-progress[data-live-answer] > .task-prose"));
    if (qaDir) await page.screenshot({ path: join(qaDir, "markdown-stream-live.png") });
    await finishRun(markdownStream.run, combinedMarkdown);
    await expect(page.locator(".turn-result > .task-prose")).toBeVisible();
    await expect(page.locator("[data-live-answer]")).toHaveCount(0);
    verifyMarkdown(await markdownMetrics(".turn-result > .task-prose"));
    if (qaDir) await page.screenshot({ path: join(qaDir, "markdown-stream-final.png") });
    await page.locator(".turn .reply-wrap").hover();
    await page.locator(".reply-meta .prompt-copy").click();
    await expect.poll(() => app!.evaluate(({ clipboard }) => clipboard.readText())).toBe(combinedMarkdown);
    if (qaDir) await writeFile(join(qaDir, "stability-metrics.json"), JSON.stringify(stabilityMetrics, null, 2));
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});