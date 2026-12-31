import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";
import { createExpertService } from "../packages/custom-experts";

type PromptBubbleMetrics = {
  family: string;
  size: string;
  lineHeight: string;
  weight: string;
  spacing: string;
  color: string;
  padding: string[];
  background: string;
  border: string[];
  radius: string;
  height: number;
  width: number;
  right: number;
  whiteSpace: string;
  text: string;
};

async function readPromptBubble(locator: Locator): Promise<PromptBubbleMetrics> {
  return locator.evaluate(el => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return {
      family: style.fontFamily,
      size: style.fontSize,
      lineHeight: style.lineHeight,
      weight: style.fontWeight,
      spacing: style.letterSpacing,
      color: style.color,
      padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
      background: style.backgroundColor,
      border: [style.borderTopWidth, style.borderTopStyle, style.borderTopColor],
      radius: style.borderTopLeftRadius,
      height: rect.height,
      width: rect.width,
      right: rect.right,
      whiteSpace: style.whiteSpace,
      text: el.textContent ?? "",
    };
  });
}

function expectPromptBubble(
  metrics: PromptBubbleMetrics,
  options: { replyFamily: string; height?: number; theme?: "light" | "dark"; text?: string },
) {
  const dark = options.theme === "dark";
  expect(metrics.family).toBe(options.replyFamily);
  expect(metrics.family.split(",")[0].trim()).toBe('"Microsoft YaHei"');
  expect(metrics.size).toBe("14px");
  expect(metrics.lineHeight).toBe("20px");
  expect(metrics.weight).toBe("400");
  expect(metrics.spacing).toMatch(/^(normal|0px)$/);
  expect(metrics.color).toBe(dark ? "rgb(219, 230, 245)" : "rgb(51, 51, 51)");
  expect(metrics.padding).toEqual(["14px", "16px", "14px", "16px"]);
  expect(metrics.background).toBe(dark ? "rgb(28, 43, 74)" : "rgb(232, 241, 251)");
  expect(metrics.border).toEqual(["1px", "solid", dark ? "rgb(43, 67, 115)" : "rgb(217, 231, 247)"]);
  expect(metrics.radius).toBe("14px");
  expect(metrics.whiteSpace).toBe("pre-wrap");
  if (options.height !== undefined) expect(Math.abs(metrics.height - options.height)).toBeLessThanOrEqual(1);
  if (options.text !== undefined) expect(metrics.text).toBe(options.text);
}

test("普通会话局部字体样式、专家身份与任务结果隔离", async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-conversation-typography-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  const output = join(root, "output");
  await mkdir(ask, { recursive: true });
  await mkdir(output, { recursive: true });
  const database = join(profile, "desktop.sqlite");
  const qaDir = process.env.STEPLUME_CONVERSATION_QA_DIR;
  if (qaDir) {
    await mkdir(join(qaDir, "after"), { recursive: true });
  }
  const askTitle = "形成性评价和总结性评价";
  const taskTitle = "培养方案学时复核";
  const expertAskTitle = "专家聊天验收";
  const expertTaskTitle = "专家任务验收";
  const expertHistoryTitle = "专家多轮历史";
  const streamTitle = "聊天生成中";
  const liveTitle = "正在核对学时";
  const waitTitle = "待补实习材料";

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
  const streamMarkdown = [
    "## 区别在于评价发生的时点和用途。",
    "",
    "形成性评价发生在学习过程中，用来发现困难、调整教学。  ",
    "比如，课中做一道小测，教师根据错题再讲一次关键概念。",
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
  const progressText = "已读取授权的修订稿和课程表，正在逐项核对学时。";
  const liveText = "正在整理 24 门课程的复核结果，已找到两处学时差异。";
  const expertName = "课程建设顾问";
  const expertAnswer = "## 专家建议\n\n先统一评价目标，再按课堂节奏安排形成性反馈。";

  const experts = createExpertService(join(profile, "experts"));
  const draft = experts.createDraft({
    patch: {
      name: expertName,
      description: "依据课程标准给出课程建设建议",
      instructions: "围绕课程目标、教学活动和评价方式给出可执行建议。",
    },
    resources: [],
  });
  const enabled = experts.enableDraft(draft.id, draft.revision);
  await writeFile(join(profile, "capabilities.json"), JSON.stringify({ hired: [draft.id] }));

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

  const expertAskSession = store.createSession(workspace, expertAskTitle, draft.id);
  const expertAskRun = store.begin({
    workspace, session: expertAskSession, prompt: "如何改进课堂评价？", requestId: randomUUID(), bases: [], mode: "ask",
    agentId: draft.id, expertVersion: enabled.version, expertKind: "custom",
  });
  store.finish(expertAskRun.id, "completed", expertAnswer);

  const expertTaskSession = store.createSession(workspace, expertTaskTitle, draft.id);
  const expertTaskRun = store.begin({
    workspace, session: expertTaskSession, prompt: "按专家方法整理课程评价建议", requestId: randomUUID(), bases: [], mode: "do",
    agentId: draft.id, expertVersion: enabled.version, expertKind: "custom",
  });
  store.finish(expertTaskRun.id, "completed", expertAnswer);

  const expertHistorySession = store.createSession(workspace, expertHistoryTitle, draft.id);
  const historyFirst = store.begin({
    workspace, session: expertHistorySession, prompt: "第一轮专家问题", requestId: randomUUID(), bases: [], mode: "ask",
    agentId: draft.id, expertVersion: enabled.version, expertKind: "custom",
  });
  store.finish(historyFirst.id, "completed", "第一轮专家回答。");
  const historySecond = store.begin({
    workspace, session: expertHistorySession, prompt: "第二轮继续问题", requestId: randomUUID(), bases: [], mode: "ask",
    agentId: draft.id, expertVersion: enabled.version, expertKind: "custom",
  });
  store.finish(historySecond.id, "completed", "第二轮专家回答。");
  const bubbleCases = [
    { label: "单行", text: "你好", height: 50 },
    { label: "两行", text: "第一行短句\n第二行短句", height: 70 },
    { label: "三行", text: "第一行短句\n第二行短句\n第三行短句", height: 90 },
  ];
  const bubbleSessions: Array<{ title: string; mode: "ask" | "do"; text: string; height: number }> = [];
  for (const mode of ["ask", "do"] as const) {
    for (const item of bubbleCases) {
      const title = `气泡${mode === "ask" ? "聊天" : "任务"}${item.label}`;
      const bubbleSession = store.createSession(workspace, title);
      const bubbleRun = store.begin({
        workspace, session: bubbleSession, prompt: item.text, requestId: randomUUID(), bases: [], mode,
        agentId: "", expertKind: "builtin",
      });
      store.finish(bubbleRun.id, "completed", "已收到。");
      bubbleSessions.push({ title, mode, text: item.text, height: item.height });
    }
  }
  const mixedPrompt = "你好，请检查 2026 年计划和 Word 文档。\n第二行  保留连续空格   和换行。";
  const mixedSession = store.createSession(workspace, "气泡混排");
  const mixedRun = store.begin({
    workspace, session: mixedSession, prompt: mixedPrompt, requestId: randomUUID(), bases: [], mode: "ask",
    agentId: "", expertKind: "builtin",
  });
  store.finish(mixedRun.id, "completed", "已收到。");
  store.db.close();

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    let page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
    });
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1440, 900]);

    const openSession = async (title: string) => {
      await page.locator(".recent-list").getByRole("button", { name: title, exact: true }).click();
      await expect(page.locator(".session .session-bar b")).toHaveText(title);
    };
    const shot = async (name: string) => {
      if (qaDir) await page.screenshot({ path: join(qaDir, "after", name) });
    };
    const afterMetrics: Record<string, unknown> = {};
    const fontInfo = (selector: string) => page.locator(selector).evaluate(el => {
      const style = getComputedStyle(el);
      return {
        family: style.fontFamily,
        size: style.fontSize,
        lineHeight: style.lineHeight,
        weight: style.fontWeight,
        spacing: style.letterSpacing,
        color: style.color,
        background: style.backgroundColor,
      };
    });
    const replyFamily = (selector: string) =>
      page.locator(selector).first().evaluate(el => getComputedStyle(el).fontFamily);

    await openSession(askTitle);
    await expect(page.locator(".session.conversation")).toHaveAttribute("data-session-text", "");
    await expect(page.locator(".turn[data-text-kind='ask']")).toHaveCount(1);
    await expect(page.locator(".reply-identity")).toHaveCount(0);
    await expect(page.locator(".turn-result .task-prose h2")).toBeVisible();
    const askMetrics = await page.locator(".session.conversation").evaluate(async root => {
      await document.fonts.ready;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const style = (el: Element | null) => {
        if (!el) throw Error("missing element");
        const s = getComputedStyle(el);
        return [s.fontSize, s.lineHeight, s.fontWeight, s.letterSpacing, s.color];
      };
      const rect = (el: Element | null) => {
        if (!el) throw Error("missing element");
        const r = el.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      };
      const title = root.querySelector(".session-bar > b");
      const h2 = root.querySelector(".turn[data-text-kind='ask'] > .reply-wrap > .turn-result > .task-prose > h2:first-child");
      const paragraphs = [...root.querySelectorAll(".turn[data-text-kind='ask'] > .reply-wrap > .turn-result > .task-prose > p")];
      const prompt = root.querySelector(".prompt");
      const replyWrap = root.querySelector(".turn[data-text-kind='ask'] > .reply-wrap");
      const meta = root.querySelector(".reply-meta");
      const promptMeta = root.querySelector(".prompt-meta");
      const replyCopy = meta?.querySelector(".prompt-copy");
      const promptCopy = promptMeta?.querySelector(".prompt-copy");
      const composer = root.querySelector(".conversation-footer .task-composer .askbox");
      const p0 = paragraphs[0], p1 = paragraphs[1];
      const promptStyle = prompt ? getComputedStyle(prompt) : undefined;
      const composerStyle = composer ? getComputedStyle(composer) : undefined;
      const promptRect = prompt?.getBoundingClientRect();
      const promptCopyRect = promptCopy?.getBoundingClientRect();
      const replyContent = root.querySelector(".turn[data-text-kind='ask'] > .reply-wrap > .turn-result");
      const replyCopyRect = replyCopy?.getBoundingClientRect();
      return {
        promptCopyGap: promptRect && promptCopyRect ? promptCopyRect.top - promptRect.bottom : null,
        replyCopyGap: replyContent && replyCopyRect
          ? replyCopyRect.top - replyContent.getBoundingClientRect().bottom : null,
        title: style(title),
        heading: style(h2),
        paragraph: style(p0),
        headingGap: p0 && h2 ? p0.getBoundingClientRect().top - h2.getBoundingClientRect().bottom : null,
        paragraphGap: p1 && p0 ? p1.getBoundingClientRect().top - p0.getBoundingClientRect().bottom : null,
        paragraphHeights: paragraphs.map(item => item.getBoundingClientRect().height),
        breaks: root.querySelectorAll(".turn[data-text-kind='ask'] .turn-result p > br").length,
        softBreakParagraphs: p0 ? p0.innerText.split("\n").length : 0,
        prompt: { font: style(prompt), background: promptStyle?.backgroundColor, box: rect(prompt), radius: promptStyle?.borderRadius },
        replyWrap: rect(replyWrap),
        metaOpacity: meta ? getComputedStyle(meta).opacity : null,
        metaSize: meta ? [
          getComputedStyle(meta).fontSize,
          replyCopy ? getComputedStyle(replyCopy).width : null,
          meta.querySelector(".prompt-copy-icon") ? getComputedStyle(meta.querySelector(".prompt-copy-icon")!).width : null,
        ] : null,
        promptMetaSize: promptMeta ? [
          getComputedStyle(promptMeta).fontSize,
          promptCopy ? getComputedStyle(promptCopy).width : null,
          promptMeta.querySelector(".prompt-copy-icon") ? getComputedStyle(promptMeta.querySelector(".prompt-copy-icon")!).width : null,
        ] : null,
        composer: {
          box: rect(composer),
          radius: composerStyle?.borderRadius,
          border: composerStyle?.borderTopColor,
          shadow: composerStyle?.boxShadow,
        },
      };
    });
    expect(askMetrics.title[0]).toBe("18px");
    expect(askMetrics.title[1]).toBe("20px");
    expect(askMetrics.title[2]).toBe("700");
    expect(askMetrics.title[4]).toBe("rgb(51, 51, 51)");
    expect(askMetrics.title[3]).toMatch(/^(normal|0px)$/);
    expect(askMetrics.heading.slice(0, 3)).toEqual(["18px", "23px", "700"]);
    expect(askMetrics.heading[4]).toBe("rgb(51, 51, 51)");
    expect(askMetrics.paragraph.slice(0, 3)).toEqual(["14px", "20px", "400"]);
    expect(askMetrics.paragraph[4]).toBe("rgb(51, 51, 51)");
    expect(askMetrics.paragraph[3]).toMatch(/^(normal|0px)$/);
    expect(Math.abs((askMetrics.headingGap ?? 0) - 20)).toBeLessThanOrEqual(1);
    expect(Math.abs((askMetrics.paragraphGap ?? 0) - 20)).toBeLessThanOrEqual(1);
    askMetrics.paragraphHeights.forEach(height => expect(Math.abs(height - 40)).toBeLessThanOrEqual(1));
    expect(askMetrics.paragraphHeights.reduce((sum, height) => sum + height, 0) + 20).toBe(100);
    expect(askMetrics.breaks).toBe(2);
    expect(askMetrics.softBreakParagraphs).toBe(2);
    expect(askMetrics.prompt.font[0]).toBe("14px");
    expect(askMetrics.prompt.font[1]).toBe("20px");
    expect(askMetrics.prompt.font[2]).toBe("400");
    expect(askMetrics.prompt.background).toBe("rgb(232, 241, 251)");
    expect(askMetrics.prompt.radius).toBe("14px");
    const askReplyFamily = await replyFamily(".turn[data-text-kind='ask'] .task-prose");
    expectPromptBubble(
      await readPromptBubble(page.locator(".turn[data-text-kind='ask'] > .prompt-wrap > .prompt")),
      { replyFamily: askReplyFamily, height: 50, text: askPrompt },
    );
    expect(Math.abs(askMetrics.replyWrap[2] - 778)).toBeLessThanOrEqual(1);
    expect(Math.abs(askMetrics.composer.box[2] - 778)).toBeLessThanOrEqual(1);
    expect(Math.abs(askMetrics.composer.box[3] - 60)).toBeLessThanOrEqual(1);
    expect(askMetrics.composer.radius).toBe("18px");
    expect(askMetrics.composer.border).toBe("rgb(229, 229, 231)");
    expect(askMetrics.composer.shadow).toBe("none");
    expect(askMetrics.metaOpacity).toBe("0");
    expect(askMetrics.metaSize).toEqual(["12px", "16px", "12px"]);
    expect(askMetrics.promptMetaSize).toEqual(["12px", "16px", "12px"]);
    expect(Math.abs(askMetrics.promptCopyGap - askMetrics.replyCopyGap)).toBeLessThanOrEqual(1);
    expect(askMetrics.promptCopyGap).toBeGreaterThanOrEqual(9);
    await page.locator(".turn[data-text-kind='ask'] > .reply-wrap").hover();
    await expect(page.locator(".reply-meta")).toHaveCSS("opacity", "1");
    afterMetrics.ask = { ...askMetrics, metaHoverOpacity: await page.locator(".reply-meta").evaluate(el => getComputedStyle(el).opacity) };
    await shot("session-ask.png");

    await openSession(taskTitle);
    await expect(page.locator(".session.conversation")).toHaveAttribute("data-session-text", "");
    await expect(page.locator(".turn[data-run-mode='do']")).toHaveCount(1);
    await expect(page.locator(".turn[data-text-kind]")).toHaveCount(0);
    await expect(page.locator(".reply-identity")).toHaveCount(0);
    const taskMetrics = await page.locator(".session.conversation").evaluate(async root => {
      await document.fonts.ready;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const style = (el: Element | null) => {
        if (!el) throw Error("missing element");
        const s = getComputedStyle(el);
        return [s.fontSize, s.lineHeight, s.fontWeight, s.letterSpacing, s.color];
      };
      const h2 = root.querySelector(".turn-result .task-prose > h2:first-child");
      const lead = root.querySelector(".turn-result .task-prose > h2:first-child + p");
      const list = root.querySelector(".turn-result .task-prose > ol");
      const result = root.querySelector(".turn-result");
      const output = root.querySelector(".task-output");
      const prompt = root.querySelector(".turn[data-run-mode='do'] > .prompt-wrap > .prompt");
      const promptCopy = root.querySelector(".prompt-meta .prompt-copy");
      const replyMeta = root.querySelector(".reply-meta");
      const replyTail = replyMeta?.previousElementSibling;
      const replyCopy = replyMeta?.querySelector(".prompt-copy");
      return {
        promptCopyGap: prompt && promptCopy ? promptCopy.getBoundingClientRect().top - prompt.getBoundingClientRect().bottom : null,
        replyTail: replyTail?.className ?? null,
        replyCopyGap: replyTail && replyCopy
          ? replyCopy.getBoundingClientRect().top - replyTail.getBoundingClientRect().bottom : null,
        title: style(root.querySelector(".session-bar > b")),
        heading: style(h2),
        lead: style(lead),
        list: style(list),
        items: [...(list?.children ?? [])].map(item => item.getBoundingClientRect().height),
        listBlock: list?.getBoundingClientRect().height,
        headingLead: h2 && lead ? lead.getBoundingClientRect().top - h2.getBoundingClientRect().bottom : null,
        leadList: lead && list ? list.getBoundingClientRect().top - lead.getBoundingClientRect().bottom : null,
        resultOutput: result && output ? output.getBoundingClientRect().top - result.getBoundingClientRect().bottom : null,
      };
    });
    expect(taskMetrics.title.slice(0, 3)).toEqual(["18px", "20px", "700"]);
    expect(taskMetrics.heading.slice(0, 3)).toEqual(["18px", "23px", "700"]);
    expect(taskMetrics.heading[4]).toBe("rgb(51, 51, 51)");
    expect(taskMetrics.lead.slice(0, 3)).toEqual(["14px", "17px", "400"]);
    expect(taskMetrics.lead[4]).toBe("rgb(51, 51, 51)");
    expect(taskMetrics.list.slice(0, 3)).toEqual(["14px", "24px", "400"]);
    expect(taskMetrics.list[4]).toBe("rgb(102, 102, 102)");
    expect(Math.abs((taskMetrics.headingLead ?? 0) - 20)).toBeLessThanOrEqual(1);
    expect(Math.abs((taskMetrics.leadList ?? 0) - 10)).toBeLessThanOrEqual(1);
    expect(taskMetrics.items.map(height => Math.round(height))).toEqual([24, 24, 24]);
    expect(Math.abs((taskMetrics.listBlock ?? 0) - 72)).toBeLessThanOrEqual(1);
    expect(Math.abs((taskMetrics.resultOutput ?? 0) - 20)).toBeLessThanOrEqual(1);
    expect(Math.abs((taskMetrics.promptCopyGap ?? 0) - (askMetrics.promptCopyGap ?? 0))).toBeLessThanOrEqual(1);
    expect(taskMetrics.promptCopyGap ?? 0).toBeGreaterThanOrEqual(9);
    if (taskMetrics.replyTail === "turn-result") {
      expect(Math.abs((taskMetrics.promptCopyGap ?? 0) - (taskMetrics.replyCopyGap ?? 0))).toBeLessThanOrEqual(1);
    }
    const taskReplyFamily = await replyFamily(".turn-result .task-prose");
    expectPromptBubble(
      await readPromptBubble(page.locator(".turn[data-run-mode='do'] > .prompt-wrap > .prompt")),
      { replyFamily: taskReplyFamily, height: 50, text: taskPrompt },
    );
    afterMetrics.task = taskMetrics;
    await expect(page.locator(".task-output")).toHaveCount(1);
    await shot("session-task.png");
    await page.locator(".task-output .task-output-name").click();
    const preview = page.locator(".artifact-preview");
    await expect(preview).toBeVisible();
    await expect(preview.getByText("已核对 24 门课程", { exact: false })).toBeVisible();
    await expect(page.locator(".session .session-bar b")).toHaveCSS("font-size", "18px");
    await shot("session-split.png");
    await preview.getByRole("button", { name: "关闭预览" }).click();
    await expect(preview).toHaveCount(0);

    await openSession(expertAskTitle);
    await expect(page.locator(".reply-identity")).toHaveCount(1);
    await expect(page.locator(".reply-identity-name")).toHaveText(expertName);
    const identity = await page.locator(".reply-identity").evaluate(el => {
      const avatar = el.querySelector(".reply-identity-avatar")!.getBoundingClientRect();
      const name = el.querySelector(".reply-identity-name")!;
      const nameRect = name.getBoundingClientRect();
      const next = el.nextElementSibling?.getBoundingClientRect();
      const nameStyle = getComputedStyle(name);
      const wrapperStyle = getComputedStyle(el);
      return {
        avatar: [avatar.width, avatar.height],
        gap: nameRect.left - avatar.right,
        below: next ? next.top - el.getBoundingClientRect().bottom : null,
        nameFont: [nameStyle.fontSize, nameStyle.lineHeight, nameStyle.fontWeight],
        color: wrapperStyle.color,
        avatarText: el.querySelector(".reply-identity-avatar")!.textContent,
      };
    });
    expect(identity.avatar).toEqual([20, 20]);
    expect(Math.abs(identity.gap - 8)).toBeLessThanOrEqual(1);
    expect(Math.abs((identity.below ?? 0) - 12)).toBeLessThanOrEqual(1);
    expect(identity.nameFont).toEqual(["14px", "17px", "700"]);
    expect(identity.avatarText).toBe("课");
    const expertBody = await fontInfo(".turn-result .task-prose");
    expect(expertBody.size).toBe("14px");
    expect(expertBody.lineHeight).toBe("20px");
    expect(expertBody.color).toBe("rgb(51, 51, 51)");
    expectPromptBubble(
      await readPromptBubble(page.locator(".turn[data-text-kind='ask'] > .prompt-wrap > .prompt")),
      { replyFamily: await replyFamily(".turn-result .task-prose"), height: 50, text: "如何改进课堂评价？" },
    );
    afterMetrics.expert = { identity, body: expertBody };
    await shot("session-expert.png");

    await openSession(expertTaskTitle);
    await expect(page.locator(".reply-identity")).toHaveCount(1);
    await expect(page.locator(".reply-identity-name")).toHaveText(expertName);
    const expertTaskBody = await fontInfo(".turn-result .task-prose");
    expect(expertTaskBody.size).toBe("14px");
    expect(expertTaskBody.lineHeight).toBe("20px");
    expect(expertTaskBody.color).toBe("rgb(51, 51, 51)");
    expectPromptBubble(
      await readPromptBubble(page.locator(".turn[data-run-mode='do'] > .prompt-wrap > .prompt")),
      { replyFamily: await replyFamily(".turn-result .task-prose"), height: 50, text: "按专家方法整理课程评价建议" },
    );

    await openSession(expertHistoryTitle);
    await expect(page.locator(".turn[data-text-kind='ask']")).toHaveCount(2);
    await expect(page.locator(".reply-identity")).toHaveCount(0);
    const historyPromptFamily = await replyFamily(".turn-result .task-prose");
    expectPromptBubble(
      await readPromptBubble(page.locator(".turn[data-text-kind='ask'] > .prompt-wrap > .prompt").first()),
      { replyFamily: historyPromptFamily, height: 50, text: "第一轮专家问题" },
    );
    expectPromptBubble(
      await readPromptBubble(page.locator(".turn[data-text-kind='ask'] > .prompt-wrap > .prompt").last()),
      { replyFamily: historyPromptFamily, height: 50, text: "第二轮继续问题" },
    );

    // 聊天与任务共用同一套用户气泡排版，单行/两行/三行按 50/70/90px 自然增长。
    const bubbleHeights: Record<string, unknown> = {};
    for (const item of bubbleSessions) {
      await openSession(item.title);
      await page.locator(".session.conversation").evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      });
      const metrics = await readPromptBubble(
        page.locator(`.turn[data-run-mode='${item.mode}'] > .prompt-wrap > .prompt`),
      );
      expectPromptBubble(metrics, {
        replyFamily: await replyFamily(".turn-result .task-prose"),
        height: item.height,
        text: item.text,
      });
      bubbleHeights[item.title] = { height: metrics.height, width: metrics.width };
    }
    afterMetrics.bubbleHeights = bubbleHeights;

    await openSession("气泡混排");
    const mixedMetrics = await readPromptBubble(page.locator(".turn[data-text-kind='ask'] > .prompt-wrap > .prompt"));
    expectPromptBubble(mixedMetrics, {
      replyFamily: await replyFamily(".turn-result .task-prose"),
      height: 70,
      text: mixedPrompt,
    });
    await page.locator(".turn > .prompt-wrap").hover();
    await page.locator(".prompt-meta .prompt-copy").click();
    await expect.poll(() => app!.evaluate(({ clipboard }) => clipboard.readText())).toBe(mixedPrompt);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(800, 560);
    });
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([800, 560]);
    await page.locator(".session.conversation").evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    const narrowMixed = await page.locator(".session.conversation").evaluate(root => {
      const prompt = root.querySelector<HTMLElement>(".turn > .prompt-wrap > .prompt")!;
      const wrap = prompt.parentElement!;
      const rect = prompt.getBoundingClientRect();
      const wrapRect = wrap.getBoundingClientRect();
      const history = root.querySelector<HTMLElement>(".history")!;
      return {
        text: prompt.textContent,
        rightGap: wrapRect.right - rect.right,
        overflow: history.scrollWidth - history.clientWidth,
        pageOverflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(narrowMixed.text).toBe(mixedPrompt);
    expect(Math.abs(narrowMixed.rightGap)).toBeLessThanOrEqual(1);
    expect(narrowMixed.overflow).toBeLessThanOrEqual(1);
    expect(narrowMixed.pageOverflow).toBeLessThanOrEqual(1);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
    });
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1440, 900]);

    // 启动后写入运行态、等待态，保留真实状态行与任务草稿的样式边界。
    const post = new Store(database);
    const postWorkspace = post.workspace(ask, "ask");
    const owner = post.connectorOwner(askSession) ?? "";
    const streamSession = post.createSession(postWorkspace, streamTitle, "", owner);
    const streamRun = post.begin({
      workspace: postWorkspace, session: streamSession, prompt: askPrompt, requestId: randomUUID(), bases: [], mode: "ask",
      agentId: "", expertKind: "builtin",
    }, owner);
    post.emit(streamRun.id, "message.delta", streamMarkdown);

    const liveSession = post.createSession(postWorkspace, liveTitle, "", owner);
    const liveRun = post.begin({
      workspace: postWorkspace, session: liveSession, prompt: "请核对课程表与培养方案中的学时，说明不一致的地方。",
      requestId: randomUUID(), bases: [], mode: "do", agentId: "", expertKind: "builtin",
    }, owner);
    post.emit(liveRun.id, "message.delta", progressText);

    const waitSession = post.createSession(postWorkspace, waitTitle, "", owner);
    const waitRun = post.begin({
      workspace: postWorkspace, session: waitSession, prompt: taskPrompt, requestId: randomUUID(), bases: [], mode: "do",
      agentId: "", expertKind: "builtin",
    }, owner);
    post.status(waitRun.id, "waiting");
    post.emit(waitRun.id, "interaction.question", "发现一项资料缺失\n补充实习周数和折算标准后，可以继续复核剩余学时。", "sample-question");

    const approvalSession = post.createSession(postWorkspace, "审批状态验收", "", owner);
    const approvalRun = post.begin({
      workspace: postWorkspace, session: approvalSession, prompt: "读取本地课程表核对学时。",
      requestId: randomUUID(), bases: [], mode: "do", agentId: "", expertKind: "builtin",
    }, owner);
    post.status(approvalRun.id, "waiting");
    post.emit(approvalRun.id, "interaction.approval", "允许读取本地文件？\n读取课程表与培养方案，用于核对学生学时。", "sample-approval");
    post.db.close();

    await page.reload();
    await page.locator(".app-body").waitFor();
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1440, 900]);

    await openSession(streamTitle);
    await expect(page.locator(".turn[data-text-kind='ask']")).toHaveCount(1);
    const streamInfo = await page.locator(".turn[data-text-kind='ask']").evaluate(root => {
      const prose = root.querySelector(".task-progress > .task-prose");
      const h2 = root.querySelector(".task-progress > .task-prose > h2:first-child");
      const status = root.querySelector(".task-execution-status");
      const style = (el: Element | null) => {
        if (!el) throw Error("missing element");
        const s = getComputedStyle(el);
        return [s.fontSize, s.lineHeight, s.fontWeight, s.letterSpacing, s.color];
      };
      return { prose: style(prose), heading: style(h2), status: style(status) };
    });
    expect(streamInfo.prose.slice(0, 3)).toEqual(["14px", "20px", "400"]);
    expect(streamInfo.prose[3]).toMatch(/^(normal|0px)$/);
    expect(streamInfo.prose[4]).toBe("rgb(51, 51, 51)");
    expect(streamInfo.heading.slice(0, 3)).toEqual(["18px", "23px", "700"]);
    expect(streamInfo.status[0]).toBe("13px");
    expect(streamInfo.status[1]).toBe("16px");
    expect(streamInfo.status[2]).toBe("400");
    expect(streamInfo.status[4]).toBe("rgb(102, 102, 102)");
    expectPromptBubble(
      await readPromptBubble(page.locator(".turn[data-text-kind='ask'] > .prompt-wrap > .prompt")),
      { replyFamily: askReplyFamily, height: 50, text: askPrompt },
    );
    afterMetrics.stream = streamInfo;
    await expect(page.locator(".reply-identity")).toHaveCount(0);
    await shot("session-stream.png");

    await openSession(liveTitle);
    await expect(page.locator(".turn[data-text-kind='running-do']")).toHaveCount(1);
    const liveProgress = await page.locator(".turn[data-text-kind='running-do']").evaluate(root => {
      const progress = root.querySelector(".task-progress > .task-prose");
      const status = root.querySelector(".task-execution-status");
      const read = (el: Element | null) => {
        if (!el) throw Error("missing element");
        const s = getComputedStyle(el);
        return [s.fontSize, s.lineHeight, s.fontWeight, s.color];
      };
      return { progress: read(progress), status: read(status) };
    });
    expect(liveProgress.progress).toEqual(["14px", "20px", "400", "rgb(51, 51, 51)"]);
    expect(liveProgress.status.slice(0, 3)).toEqual(["13px", "16px", "400"]);
    expect(liveProgress.status[3]).toBe("rgb(102, 102, 102)");
    expectPromptBubble(
      await readPromptBubble(page.locator(".turn[data-text-kind='running-do'] > .prompt-wrap > .prompt")),
      { replyFamily: taskReplyFamily, height: 50, text: "请核对课程表与培养方案中的学时，说明不一致的地方。" },
    );
    await app.evaluate(({ BrowserWindow }, update) => {
      BrowserWindow.getAllWindows()[0].webContents.send("task:live-text", update);
    }, { runId: liveRun.id, session: liveSession, text: liveText });
    const liveAnswer = page.locator(".task-progress[data-live-answer] > .task-prose");
    await expect(liveAnswer).toContainText("正在整理 24 门课程");
    const liveAnswerFont = await fontInfo(".task-progress[data-live-answer] > .task-prose");
    expect(liveAnswerFont.size).toBe("14px");
    expect(liveAnswerFont.lineHeight).toBe("20px");
    expect(liveAnswerFont.color).toBe("rgb(51, 51, 51)");
    afterMetrics.live = { progress: liveProgress, answer: liveAnswerFont };
    await expect(page.locator(".reply-identity")).toHaveCount(0);
    await shot("session-live.png");

    await openSession(waitTitle);
    await expect(page.locator(".session.conversation")).toHaveAttribute("data-session-text", "");
    await expect(page.locator(".turn[data-text-kind]")).toHaveCount(0);
    await expect(page.locator(".task-card")).toHaveCount(0);
    const dockPanel = page.locator(".interaction-dock .interaction-panel");
    await expect(dockPanel).toBeVisible();
    const waitCard = await dockPanel.evaluate(el => {
      const s = getComputedStyle(el);
      const heading = el.querySelector("h3");
      const hs = heading ? getComputedStyle(heading) : undefined;
      return {
        radius: s.borderRadius,
        background: s.backgroundColor,
        border: s.borderTopColor,
        padding: [s.paddingLeft, s.paddingRight],
        heading: hs ? [hs.fontSize, hs.lineHeight, hs.fontWeight, hs.color] : null,
      };
    });
    expect(waitCard.radius).toBe("16px");
    expect(waitCard.background).toBe("rgb(246, 246, 248)");
    expect(waitCard.border).toBe("rgb(230, 230, 232)");
    expect(waitCard.padding).toEqual(["20px", "20px"]);
    expect(waitCard.heading).toEqual(["16px", "22px", "700", "rgb(51, 51, 51)"]);
    const waitTitleFont = await fontInfo(".session .session-bar b");
    expect([waitTitleFont.size, waitTitleFont.lineHeight, waitTitleFont.weight]).toEqual(["18px", "20px", "700"]);
    expectPromptBubble(
      await readPromptBubble(page.locator(".turn[data-run-mode='do'] > .prompt-wrap > .prompt")),
      { replyFamily: taskReplyFamily, height: 50, text: taskPrompt },
    );
    afterMetrics.wait = { panel: waitCard, title: waitTitleFont };
    await expect(page.locator(".reply-identity")).toHaveCount(0);
    await shot("session-wait.png");

    await openSession("审批状态验收");
    const approvalCard = page.getByRole("region", { name: "操作审批" });
    await expect(approvalCard).toBeVisible();
    await expect(approvalCard).toHaveClass(/interaction-panel/);
    await expect(approvalCard).toHaveAttribute("data-awaiting", "true");
    await expect(approvalCard.locator(".interaction-actions button")).toHaveCount(2);
    await expect(approvalCard.locator(".interaction-actions button")).toHaveText(["拒绝", "允许本次操作"]);
    await expect(page.locator(".task-card")).toHaveCount(0);
    await expect(page.locator(".turn[data-text-kind]")).toHaveCount(0);
    expect((await fontInfo(".session .session-bar b")).size).toBe("18px");
    expectPromptBubble(
      await readPromptBubble(page.locator(".turn[data-run-mode='do'] > .prompt-wrap > .prompt")),
      { replyFamily: taskReplyFamily, height: 50, text: "读取本地课程表核对学时。" },
    );
    await shot("session-approval.png");

    // 深色主题沿用现有正文与次要文字变量。
    await page.evaluate(() => localStorage.setItem("steplume-theme", "dark"));
    await page.reload();
    await page.locator(".app-body").waitFor();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await openSession(askTitle);
    const darkTitle = await fontInfo(".session .session-bar b");
    expect(darkTitle.size).toBe("18px");
    expect(darkTitle.lineHeight).toBe("20px");
    expect(darkTitle.color).toBe("rgb(230, 231, 233)");
    const darkBody = await fontInfo(".turn-result .task-prose");
    expect(darkBody.size).toBe("14px");
    expect(darkBody.lineHeight).toBe("20px");
    expect(darkBody.color).toBe("rgb(230, 231, 233)");
    expectPromptBubble(
      await readPromptBubble(page.locator(".turn[data-text-kind='ask'] > .prompt-wrap > .prompt")),
      { replyFamily: await replyFamily(".turn-result .task-prose"), height: 50, theme: "dark", text: askPrompt },
    );
    await shot("session-ask-dark.png");

    // 不同窗口尺寸下不改变会话列宽、输入区与滚动能力。
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1024, 768);
    });
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1024, 768]);
    const narrow = await page.locator(".session.conversation").evaluate(root => {
      const history = root.querySelector(".history")!;
      const footer = root.querySelector(".conversation-footer")!;
      return {
        overflowX: history.scrollWidth - history.clientWidth,
        footerWidth: footer.getBoundingClientRect().width,
        contentWidth: root.getBoundingClientRect().width,
      };
    });
    expect(narrow.overflowX).toBeLessThanOrEqual(1);
    expect(narrow.footerWidth).toBeLessThanOrEqual(narrow.contentWidth + 1);
    afterMetrics.narrow = narrow;
    if (qaDir) await writeFile(join(qaDir, "after", "metrics.json"), JSON.stringify(afterMetrics, null, 2));
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("用户消息气泡首发占位、追问占位与正式记录排版一致", async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-bubble-handoff-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  await mkdir(ask, { recursive: true });
  const database = join(profile, "desktop.sqlite");
  const store = new Store(database);
  const workspace = store.workspace(ask, "ask");
  const seededSession = store.createSession(workspace, "已有会话");
  const seededRun = store.begin({
    workspace, session: seededSession, prompt: "已有消息", requestId: randomUUID(), bases: [], mode: "ask",
    agentId: "", expertKind: "builtin",
  });
  store.finish(seededRun.id, "completed", "已有回答。");
  store.db.close();

  const streamGates: Array<() => void> = [];
  const streamReady: Array<() => void> = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (!raw) return res.writeHead(404).end();
    const input = JSON.parse(raw);
    if (!input.stream) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ action: "normal", confidence: 1 }) } }] }));
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const head = { id: randomUUID(), object: "chat.completion.chunk", created: 1, model: input.model };
    const send = (delta: object, finishReason: string | null = null) =>
      res.write("data: " + JSON.stringify({ ...head, choices: [{ index: 0, delta, finish_reason: finishReason }] }) + "\n\n");
    send({ role: "assistant", content: "正在处理" });
    for (const ready of streamReady.splice(0)) ready();
    await new Promise<void>(resolve => streamGates.push(resolve));
    send({ content: "，已完成。" });
    send({}, "stop");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("测试模型服务未启动");
  const releaseStreams = () => {
    for (const release of streamGates.splice(0)) release();
  };
  const waitStreamReady = () => new Promise<void>(resolve => streamReady.push(resolve));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const launch = async () => {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
    });
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1440, 900]);
    return page;
  };
  const settle = (page: Page) =>
    page.locator(".session.conversation").evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
  const expectSamePrompt = (expected: PromptBubbleMetrics, actual: PromptBubbleMetrics) => {
    for (const key of [
      "family", "size", "lineHeight", "weight", "spacing", "color", "padding",
      "background", "border", "radius", "height", "width", "text",
    ] as const) {
      expect(actual[key], key).toEqual(expected[key]);
    }
  };
  try {
    let page = await launch();
    await page.evaluate(port => window.desk.configure({
      provider: "custom", model: "fixture-bubble", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1:" + port + "/v1" } },
    }), address.port);
    await page.locator(".recent-list").getByRole("button", { name: "已有会话", exact: true }).click();
    await expect(page.locator(".session .session-bar b")).toHaveText("已有会话");
    const replyFace = await page.locator(".turn-result .task-prose").first().evaluate(el => getComputedStyle(el).fontFamily);

    // 测试桩延迟会话快照：首发时页面没有 data-session-text，只能依赖临时轮次标记。
    await app.evaluate(({ ipcMain }) => {
      const handlers = Reflect.get(ipcMain, "_invokeHandlers") as
        Map<string, (event: unknown, ...args: unknown[]) => unknown> | undefined;
      const original = handlers?.get("state");
      const originalSubmit = handlers?.get("submitTask");
      if (!original || !originalSubmit) throw Error("未找到 state 或 submitTask 处理函数");
      Reflect.set(globalThis, "__bubbleOriginalState", original);
      Reflect.set(globalThis, "__bubbleHoldState", false);
      Reflect.set(globalThis, "__bubbleSubmitCount", 0);
      ipcMain.removeHandler("state");
      ipcMain.handle("state", (event, ...args) => {
        if (Reflect.get(globalThis, "__bubbleHoldState")) return Reflect.get(globalThis, "__staleState");
        return original(event, ...args);
      });
      ipcMain.removeHandler("submitTask");
      ipcMain.handle("submitTask", async (event, ...args) => {
        const result = await originalSubmit(event, ...args);
        Reflect.set(globalThis, "__bubbleSubmitCount", Number(Reflect.get(globalThis, "__bubbleSubmitCount") ?? 0) + 1);
        return result;
      });
    });
    const submitCount = () => app!.evaluate(() => Number(Reflect.get(globalThis, "__bubbleSubmitCount") ?? 0));
    const waitSubmit = (before: number) => expect.poll(submitCount).toBeGreaterThan(before);
    const delaySnapshot = async () => {
      const snapshot = await page.evaluate(() => window.desk.state());
      await app!.evaluate(state => {
        Reflect.set(globalThis, "__staleState", state);
        Reflect.set(globalThis, "__bubbleHoldState", true);
      }, snapshot);
    };
    const releaseSnapshot = () => app!.evaluate(() => {
      Reflect.set(globalThis, "__bubbleHoldState", false);
    });
    const openSessionById = (id: string) => app!.evaluate(({ BrowserWindow }, sessionId) => {
      BrowserWindow.getAllWindows()[0].webContents.send("open-session", sessionId);
    }, id);

    const promptText = "你好，请检查 2026 年计划和 Word 文档。";

    // 追问占位：已有 data-session-text 时没有 data-starting-prompt，但排版必须一致。
    await delaySnapshot();
    const followStreamReady = waitStreamReady();
    const beforeFollow = await submitCount();
    const followComposer = page.locator(".session.conversation .conversation-footer .task-composer");
    await followComposer.getByRole("textbox", { name: "继续任务" }).fill(promptText);
    await followComposer.getByRole("button", { name: "提问", exact: true }).click();
    const pendingTurn = page.locator(".session.conversation .turn[data-pending-turn]");
    const pendingPrompt = pendingTurn.locator(".prompt-wrap > .prompt");
    await expect(pendingPrompt).toBeVisible();
    expect(await pendingTurn.getAttribute("data-starting-prompt")).toBeNull();
    await settle(page);
    const followPendingMetrics = await readPromptBubble(pendingPrompt);
    expectPromptBubble(followPendingMetrics, { replyFamily: replyFace, height: 50, text: promptText });
    await waitSubmit(beforeFollow);

    await releaseSnapshot();
    await openSessionById(seededSession);
    const followPrompts = page.locator(".session.conversation .turn[data-run-mode='ask'] > .prompt-wrap > .prompt");
    await expect(followPrompts).toHaveCount(2);
    await expect(page.locator(".turn[data-pending-turn]")).toHaveCount(0);
    await settle(page);
    const followFormalMetrics = await readPromptBubble(followPrompts.last());
    expectPromptBubble(followFormalMetrics, { replyFamily: replyFace, height: 50, text: promptText });
    expectSamePrompt(followPendingMetrics, followFormalMetrics);
    await followStreamReady;
    await page.waitForTimeout(150);
    await openSessionById(seededSession);
    await expect(page.locator(".turn[data-run-mode='ask'] [data-live-answer]").last()).toContainText("正在处理", { timeout: 15_000 });
    releaseStreams();
    await expect.poll(async () => {
      const state = await page.evaluate(() => window.desk.state());
      return state.runs.filter(run => run.prompt === promptText && run.status === "completed").length;
    }, { timeout: 15_000 }).toBe(1);
    await openSessionById(seededSession);
    await expect(page.locator(".turn[data-run-mode='ask'] .turn-result .task-prose").last())
      .toContainText("已完成", { timeout: 15_000 });
    expectSamePrompt(followPendingMetrics, await readPromptBubble(followPrompts.last()));

    // 刷新回空闲界面，再验证首发快照未返回时的临时气泡。
    await page.reload();
    await page.locator(".app-body").waitFor();
    const firstStreamReady = waitStreamReady();
    const beforeFirst = await submitCount();
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    const newComposer = page.locator('.entry[data-entry="new-chat"] .task-composer');
    await newComposer.getByRole("textbox").fill(promptText);
    await delaySnapshot();
    await newComposer.getByRole("button", { name: "提问", exact: true }).click();
    const startingPrompt = page.locator(".session.conversation .turn[data-pending-turn][data-starting-prompt] > .prompt-wrap > .prompt");
    await expect(startingPrompt).toBeVisible();
    await expect(page.locator(".session.conversation[data-session-text]")).toHaveCount(0);
    await settle(page);
    const startingMetrics = await readPromptBubble(startingPrompt);
    expectPromptBubble(startingMetrics, { replyFamily: replyFace, height: 50, text: promptText });
    expectSamePrompt(followFormalMetrics, startingMetrics);
    await waitSubmit(beforeFirst);

    await releaseSnapshot();
    const freshState = await page.evaluate(() => window.desk.state());
    const created = freshState.sessions.find(item => item.id !== seededSession);
    if (!created) throw Error("未找到新会话");
    await openSessionById(created.id);
    const formalPrompt = page.locator(".session.conversation .turn[data-run-mode='ask'] > .prompt-wrap > .prompt");
    await expect(page.locator(".session.conversation")).toHaveAttribute("data-session-text", "");
    await expect(formalPrompt).toHaveCount(1);
    await expect(page.locator(".turn[data-pending-turn]")).toHaveCount(0);
    await settle(page);
    const formalMetrics = await readPromptBubble(formalPrompt);
    expectPromptBubble(formalMetrics, { replyFamily: replyFace, height: 50, text: promptText });
    expectSamePrompt(startingMetrics, formalMetrics);

    await firstStreamReady;
    await page.waitForTimeout(150);
    await openSessionById(created.id);
    await expect(page.locator(".turn[data-run-mode='ask'] [data-live-answer]")).toContainText("正在处理", { timeout: 15_000 });
    const generatingMetrics = await readPromptBubble(formalPrompt);
    expectPromptBubble(generatingMetrics, { replyFamily: replyFace, height: 50, text: promptText });
    expectSamePrompt(startingMetrics, generatingMetrics);

    releaseStreams();
    await expect.poll(async () => {
      const state = await page.evaluate(() => window.desk.state());
      return state.runs.filter(run => run.prompt === promptText && run.status === "completed").length;
    }, { timeout: 15_000 }).toBe(2);
    await openSessionById(created.id);
    await expect(page.locator(".turn[data-run-mode='ask'] .turn-result .task-prose"))
      .toContainText("已完成", { timeout: 15_000 });
    const completedMetrics = await readPromptBubble(formalPrompt);
    expectPromptBubble(completedMetrics, { replyFamily: replyFace, height: 50, text: promptText });
    expectSamePrompt(startingMetrics, completedMetrics);

    await app.close();
    app = undefined;
    page = await launch();
    await page.locator(".recent-list").getByRole("button", { name: created.title, exact: true }).click();
    await expect(page.locator(".session .session-bar b")).toHaveText(created.title);
    await expect(page.locator(".session.conversation")).toHaveAttribute("data-session-text", "");
    const reopenedPrompt = page.locator(".session.conversation .turn[data-run-mode='ask'] > .prompt-wrap > .prompt");
    await expect(reopenedPrompt).toHaveCount(1);
    await settle(page);
    expectSamePrompt(startingMetrics, await readPromptBubble(reopenedPrompt.first()));
  } finally {
    releaseStreams();
    server.close();
    server.closeAllConnections();
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }).catch(() => undefined);
  }
});