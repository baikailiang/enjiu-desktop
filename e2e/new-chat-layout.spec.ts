import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { Store } from "../packages/agent-engine/store";
import { createExpertService } from "../packages/custom-experts";

const near = (value: number, target: number, tolerance = 2) =>
  expect(Math.abs(value - target), `expected ${value} near ${target}`).toBeLessThanOrEqual(tolerance);

async function resize(app: Awaited<ReturnType<typeof electron.launch>>, page: Awaited<ReturnType<Awaited<ReturnType<typeof electron.launch>>["firstWindow"]>>, width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height);
  }, { width, height });
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, height]);
}

async function waitForLayout(page: Awaited<ReturnType<Awaited<ReturnType<typeof electron.launch>>["firstWindow"]>>) {
  await page.locator(".app-body").evaluate(async body => {
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await Promise.all(body.getAnimations().map(animation => animation.finished));
  });
}

test("新建聊天首页对齐蓝湖布局，支持响应式、深色、侧栏与输入两态", async () => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-new-chat-layout-"));
  const profile = join(root, "profile");
  await mkdir(profile, { recursive: true });
  const store = new Store(join(profile, "desktop.sqlite"));
  const workspace = store.workspace(join(profile, "ask-space"), "ask");
  const group = store.createGroup("教研活动");
  const recentTitles = ["最近聊天一", "最近聊天二", "最近聊天三"];
  for (const title of recentTitles) {
    const run = store.begin({ workspace, prompt: title, requestId: randomUUID(), bases: [], mode: "ask",
      groupId: title === recentTitles[0] ? group.id : undefined });
    store.finish(run.id, "completed", "已完成");
  }
  store.db.close();
  const qaDir = process.env.STEPLUME_NEW_CHAT_QA_DIR;
  if (qaDir) await mkdir(qaDir, { recursive: true });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    const shot = async (name: string) => {
      if (!qaDir) return;
      await page.bringToFront();
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await page.screenshot({ path: join(qaDir, name) });
    };
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator(".app-body").waitFor();
    await resize(app, page, 1440, 900);
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    const entry = page.locator('.entry[data-entry="new-chat"]');
    const composer = entry.locator(".task-composer");
    const editor = composer.getByRole("textbox");
    await expect(entry).toBeVisible();
    await waitForLayout(page);
    await page.waitForTimeout(150);
    await expect(composer.locator(".askbox")).toHaveClass(/compact/);

    await expect(entry.locator(".entry-q")).toHaveText("今天想聊什么？");
    await expect(entry.locator(".ask-hero-sub")).toHaveText("问个问题、解读资料，或一起理清思路。");
    await expect(editor).toHaveAttribute("data-placeholder", "问个问题，或聊聊你的想法");
    await expect(composer.locator(".askbox")).toHaveClass(/compact/);
    await expect(composer.locator(".askbox")).toHaveAttribute("data-compact", "");

    const metrics = await entry.evaluate(root => {
      const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
      const style = (selector: string) => getComputedStyle(root.querySelector(selector)!);
      const pseudo = (selector: string) => getComputedStyle(root.querySelector(selector)!, "::before");
      const area = root.getBoundingClientRect();
      const core = rect(".entry-core");
      const icon = rect(".ask-hero-mark");
      const title = rect(".entry-q");
      const sub = rect(".ask-hero-sub");
      const box = rect(".askbox");
      const label = rect(".ask-sample-head .entry-label");
      const cards = Array.from(root.querySelectorAll(".ask-card")).map(el => el.getBoundingClientRect());
      const titleStyle = style(".entry-q");
      const subStyle = style(".ask-hero-sub");
      const boxStyle = style(".askbox");
      const placeholder = pseudo(".token-input");
      const cardStyle = style(".ask-card");
      const labelStyle = style(".ask-sample-head .entry-label");
      const send = rect(".send");
      const sendStyle = style(".send");
      const mic = rect(".dictation-mic");
      const micStyle = style(".dictation-mic");
      const plus = rect(".plusbtn");
      const plusStyle = style(".plusbtn");
      const sendIcon = root.querySelector(".send .send-icon") as HTMLElement | null;
      return {
        viewport: [innerWidth, innerHeight],
        area: [area.left, area.top, area.width, area.height],
        core: [core.left, core.right, core.width],
        coreTop: core.top,
        topGap: core.top - area.top,
        bottomGap: area.bottom - core.bottom,
        icon: [icon.top, icon.width, icon.height, parseFloat(getComputedStyle(root.querySelector(".ask-hero-mark")!).borderTopLeftRadius)],
        iconBackground: style(".ask-hero-mark").backgroundImage,
        title: [title.top, titleStyle.fontFamily, titleStyle.fontSize, titleStyle.lineHeight, titleStyle.fontWeight,
          titleStyle.letterSpacing, titleStyle.color],
        sub: [sub.top, subStyle.fontSize, subStyle.lineHeight, subStyle.color],
        box: [box.top, box.left, box.width, box.height, boxStyle.borderTopLeftRadius, boxStyle.borderTopColor,
          boxStyle.backgroundColor, boxStyle.boxShadow],
        placeholder: [placeholder.fontSize, placeholder.lineHeight, placeholder.color],
        label: [label.top, labelStyle.fontSize, labelStyle.lineHeight, labelStyle.fontWeight, labelStyle.color,
          getComputedStyle(root.querySelector(".ask-sample-head .entry-label")!, "::before").display],
        cards: cards.map(card => [card.top, card.left, card.width, card.height]),
        cardStyle: [cardStyle.borderTopLeftRadius, cardStyle.borderTopColor, cardStyle.backgroundColor, cardStyle.boxShadow],
        cardTitles: Array.from(root.querySelectorAll(".ask-card b")).map(el => el.textContent),
        cardDescriptions: Array.from(root.querySelectorAll(".ask-card small")).map(el => el.textContent),
        cardStars: root.querySelectorAll(".ask-card-star svg").length,
        send: [send.width, send.height, sendStyle.borderTopLeftRadius, sendStyle.backgroundColor, sendStyle.color],
        sendPlane: Boolean(sendIcon),
        mic: [mic.width, mic.height, micStyle.backgroundColor, micStyle.borderTopLeftRadius],
        plus: [plus.width, plus.height, plusStyle.backgroundColor],
        overflow: [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight],
      };
    });
    near(metrics.core[0], 465);
    near(metrics.core[1], 1255);
    near(metrics.core[2], 790);
    near(metrics.topGap, metrics.bottomGap, 1);
    near(metrics.icon[0], metrics.coreTop);
    near(metrics.icon[1], 40);
    near(metrics.icon[2], 40);
    near(metrics.icon[3], 12, 1);
    expect(metrics.iconBackground).toContain("linear-gradient");
    near(metrics.title[0], metrics.coreTop + 55);
    expect(metrics.title[1]).toContain("Microsoft YaHei");
    expect(metrics.title.slice(2, 5)).toEqual(["30px", "36px", "700"]);
    expect(["0px", "normal"]).toContain(metrics.title[5]);
    expect(metrics.title[6]).toBe("rgb(51, 51, 51)");
    near(metrics.sub[0], metrics.coreTop + 106);
    expect(metrics.sub.slice(1)).toEqual(["14px", "17px", "rgb(102, 102, 102)"]);
    near(metrics.box[0], metrics.coreTop + 163);
    near(metrics.box[2], 790);
    near(metrics.box[3], 60);
    expect(metrics.box[4]).toBe("18px");
    expect(metrics.box[5]).toBe("rgb(229, 229, 231)");
    expect(metrics.box[6]).toBe("rgb(255, 255, 255)");
    expect(metrics.box[7]).toBe("none");
    expect(metrics.placeholder).toEqual(["14px", "22px", "rgb(153, 153, 153)"]);
    near(metrics.label[0], metrics.coreTop + 253);
    expect(metrics.label.slice(1)).toEqual(["14px", "17px", "400", "rgb(102, 102, 102)", "none"]);
    expect(metrics.cards).toHaveLength(3);
    metrics.cards.forEach((card, index) => {
      near(card[0], metrics.coreTop + 290);
      near(card[1], index === 0 ? 465 : index === 1 ? 736 : 1007);
      near(card[2], 248);
      near(card[3], 104);
    });
    expect(metrics.cardStyle).toEqual(["16px", "rgb(230, 230, 232)", "rgb(255, 255, 255)", "none"]);
    expect(metrics.cardTitles).toEqual(["解释一个概念", "解读资料", "梳理思路"]);
    expect(metrics.cardDescriptions).toEqual([
      "形成性评价和总结性评价有什么区别？",
      "帮我概括这份课程标准中的考核要求。",
      "下周教研会可以从哪些问题聊起？",
    ]);
    expect(metrics.cardStars).toBe(3);
    expect(metrics.send.slice(0, 2)).toEqual([32, 32]);
    expect(metrics.send[2]).toBe("8px");
    expect(metrics.send[3]).toBe("rgb(231, 231, 233)");
    expect(metrics.sendPlane).toBe(true);
    expect(metrics.mic.slice(0, 2)).toEqual([32, 32]);
    expect(metrics.mic[2]).toBe("rgba(0, 0, 0, 0)");
    expect(metrics.plus.slice(0, 2)).toEqual([32, 32]);
    expect(metrics.overflow[0]).toBeLessThanOrEqual(1);
    await shot("after-chat-1440.png");
    await expect(composer.locator(".askbox")).toHaveClass(/compact/);
    const recentRow = page.locator(".recent-list").getByRole("button", { name: "最近聊天三", exact: true });
    await recentRow.hover();
    const hoverCard = page.locator(".recent-task-hover");
    await expect(hoverCard).toBeVisible();
    expect(await hoverCard.locator(".recent-task-hover-row").last().locator(".recent-task-hover-icon")
      .evaluate(el => getComputedStyle(el).maskImage)).toContain("sidebar/update-date.svg");
    await page.mouse.move(4, 4);
    await expect(hoverCard).toHaveCount(0);
    await page.locator(".groups-list .group-label").filter({ hasText: "教研活动" }).first().click();
    const groupTask = page.locator(".group-children .sidebar-task").filter({ hasText: "最近聊天一" }).first();
    await groupTask.hover();
    await expect(hoverCard).toBeVisible();
    await expect(hoverCard.locator(".recent-task-hover-title")).toHaveText("最近聊天一");
    await expect(hoverCard.locator(".recent-task-hover-row").last()).toContainText("更新于");
    await page.mouse.move(4, 4);
    await expect(hoverCard).toHaveCount(0);

    // 示例只回填问题，不自动发送；输入框上沿保持稳定。
    await entry.locator(".ask-card").filter({ hasText: "解读资料" }).click();
    expect(await editor.evaluate(el => {
      const clone = el.cloneNode(true) as HTMLElement;
      clone.querySelectorAll(".inline-chip").forEach(node => node.remove());
      return (clone.innerText || "").replace(/\u200b/g, "");
    })).toBe("帮我概括这份课程标准中的考核要求。");
    await waitForLayout(page);
    near(await entry.locator(".askbox").evaluate(el => el.getBoundingClientRect().top), metrics.box[0]);
    expect(await page.evaluate(async () => (await window.desk.state()).runs.length)).toBe(3);
    await expect(composer.locator(".askbox")).toHaveClass(/compact/);
    expect(await composer.locator(".send").evaluate(el => getComputedStyle(el).backgroundColor)).toBe("rgb(26, 29, 26)");

    // 最近问过：收为同一行右侧按钮，浮层不推移主列，可跳转原会话。
    const recentTrigger = entry.getByRole("button", { name: "最近问过", exact: true });
    await expect(recentTrigger).toBeVisible();
    const cardTopBefore = await entry.locator(".ask-card").first().evaluate(el => el.getBoundingClientRect().top);
    await recentTrigger.click();
    const recentPopover = page.getByRole("dialog", { name: "最近问过" });
    await expect(recentPopover).toBeVisible();
    await expect(recentPopover.locator(".recentrow")).toHaveCount(3);
    for (const title of recentTitles) await expect(recentPopover).toContainText(title);
    near(await entry.locator(".ask-card").first().evaluate(el => el.getBoundingClientRect().top), cardTopBefore, 1);
    await recentPopover.locator(".recentrow").filter({ hasText: recentTitles[0] }).click();
    await expect(page.locator(".session-bar b")).toHaveText(recentTitles[0]);
    // 会话页聊天输入框完整复用新建聊天的紧凑/展开样式，并保留只读分组栏。
    const sessionComposer = page.locator(".session.conversation .conversation-footer .task-composer");
    await expect(sessionComposer).toHaveAttribute("data-entry-layout", "new-chat");
    const sessionAskbox = sessionComposer.locator(".askbox");
    await expect(sessionAskbox).toHaveClass(/compact/);
    near(await sessionAskbox.evaluate(el => el.getBoundingClientRect().height), 60, 1);
    await expect(sessionComposer.locator(".ownership-readonly")).toContainText(group.name);
    await expect(sessionComposer.locator(".ownership-trigger")).toHaveCount(0);
    near(await sessionComposer.locator(".ownership-bar").evaluate(el => el.getBoundingClientRect().height), 39, 1);
    // 会话输入框加号弹层复用新建页的五项目录菜单。
    await sessionComposer.locator(".plusbtn").click();
    const sessionPicker = page.locator('.pickwrap[data-entry="session"]');
    await expect(sessionPicker).toBeVisible();
    await expect(sessionPicker.locator(".pkrootname")).toHaveText(["添加附件", "引用资料", "专家", "技能", "连接器"]);
    await expect(sessionPicker.locator(".picksub .pkname")).toHaveText("本地文件");
    await page.locator(".picker-backdrop").click();
    await expect(sessionPicker).toHaveCount(0);
    const sessionInput = sessionComposer.locator(".token-input");
    await sessionInput.fill("请分析这份课程标准中的考核要求与课程目标之间的对应关系，并给出可执行的课堂评价建议，同时补充课前、课中、课后的评价工具、评分标准和改进建议。");
    await expect(sessionAskbox).toHaveClass(/expanded/);
    near(await sessionAskbox.evaluate(el => el.getBoundingClientRect().height), 144, 1);
    await sessionInput.fill("");
    await expect(sessionAskbox).toHaveClass(/compact/);
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    await expect(entry).toBeVisible();

    // 新建聊天输入框不再提供分组选择入口。
    await expect(composer.locator(".ownership")).toHaveCount(0);
    await expect(composer.getByRole("button", { name: "选择分组" })).toHaveCount(0);

    // 紧凑态：加号、正文、语音、发送同一行且顺序正确。
    const compactOrder = await entry.evaluate(root => {
      const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
      const plus = rect(".plusbtn"), text = rect(".token-input");
      const voice = rect(".dictation-mic"), send = rect(".send");
      const centers = [plus, text, voice, send].map(item => item.top + item.height / 2);
      return [plus.left, text.left, voice.left, send.left,
        Math.max(...centers) - Math.min(...centers)];
    });
    expect(compactOrder[0]).toBeLessThan(compactOrder[1]);
    expect(compactOrder[1]).toBeLessThan(compactOrder[2]);
    expect(compactOrder[2]).toBeLessThan(compactOrder[3]);
    expect(compactOrder[4]).toBeLessThanOrEqual(2);

    // 单行自然折行扩展到展开态，再删回单行恢复紧凑态；同一编辑节点不丢焦点。
    await editor.fill("");
    const inputTopBefore = await composer.locator(".askbox").evaluate(el => el.getBoundingClientRect().top);
    near(inputTopBefore, metrics.box[0]);
    const longText = "请分析这份课程标准中的考核要求与课程目标之间的对应关系，并给出可执行的课堂评价建议，同时补充课前、课中、课后的评价工具、评分标准和改进建议，确保每一项建议都能直接用于下一次课堂教学。";
    await editor.fill(longText);
    await expect(composer.locator(".askbox")).toHaveClass(/expanded/);
    await expect(composer.locator(".askbox")).toHaveAttribute("data-expanded", "");
    const expandedTop = await composer.locator(".askbox").evaluate(el => el.getBoundingClientRect().top);
    expect(expandedTop).toBeLessThan(inputTopBefore);
    const expandedGaps = await entry.evaluate(root => {
      const area = root.getBoundingClientRect();
      const core = root.querySelector(".entry-core")!.getBoundingClientRect();
      return [core.top - area.top, area.bottom - core.bottom];
    });
    near(expandedGaps[0], expandedGaps[1], 1);
    expect(await entry.locator(".ask-card").first().evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThan(450);
    expect(await entry.evaluate(() => document.activeElement?.classList.contains("token-input"))).toBe(true);
    await editor.press("Control+A");
    await editor.press("Backspace");
    await editor.fill("请分析，给出建议。");
    await expect(composer.locator(".askbox")).toHaveClass(/compact/);
    await editor.press("Alt+Enter");
    await editor.type("第二行说明");
    await expect(composer.locator(".askbox")).toHaveClass(/expanded/);
    near(await composer.locator(".askbox").evaluate(el => el.getBoundingClientRect().height), 144, 6);
    near(await composer.locator(".askbox").evaluate(el => el.getBoundingClientRect().top), expandedTop, 1);
    await shot("after-chat-expanded.png");
    await editor.press("Control+A");
    await editor.press("Backspace");
    await editor.type("恢复单行");
    await expect(composer.locator(".askbox")).toHaveClass(/compact/);
    await expect(editor).toHaveText("恢复单行");

    // 多尺寸响应式、侧栏收起与深色模式。
    await editor.fill("");
    await expect(composer.locator(".askbox")).toHaveClass(/compact/);
    const sizes = [
      { width: 1440, height: 900, name: "1440", columns: 3 },
      { width: 1024, height: 768, name: "1024", columns: 3 },
      { width: 900, height: 670, name: "900", columns: 2 },
      { width: 800, height: 560, name: "800", columns: 2 },
    ];
    for (const item of sizes) {
      await resize(app, page, item.width, item.height);
      await waitForLayout(page);
      const layout = await entry.evaluate(root => {
        const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
        const area = root.getBoundingClientRect();
        const core = rect(".entry-core");
        const cards = Array.from(root.querySelectorAll(".ask-card")).map(el => el.getBoundingClientRect());
        const rows = new Set(cards.map(card => Math.round(card.top))).size;
        const columns = cards.filter(card => Math.round(card.top) === Math.round(cards[0].top)).length;
        const box = rect(".askbox");
        const send = rect(".send");
        const voice = rect(".dictation-mic");
        return {
          viewport: [innerWidth, innerHeight],
          offset: (core.left - area.left) - (area.right - core.right),
          coreWidth: core.width,
          rows,
          columns,
          cardWidths: cards.map(card => card.width),
          overflowX: Math.max(root.scrollWidth - root.clientWidth, core.right > area.right + 1 ? core.right - area.right : 0),
          box: [box.top, box.left, box.width, box.height],
          buttons: [send.right <= box.right + 1, voice.right <= box.right + 1],
          scrollable: root.scrollHeight >= root.clientHeight,
        };
      });
      expect(layout.viewport).toEqual([item.width, item.height]);
      expect(Math.abs(layout.offset)).toBeLessThanOrEqual(1.5);
      expect(layout.coreWidth).toBeLessThanOrEqual(790);
      expect(layout.columns).toBe(item.columns);
      expect(layout.rows).toBe(item.columns === 3 ? 1 : 2);
      near(layout.box[3], 60, 1);
      expect(Math.max(...layout.cardWidths)).toBeLessThanOrEqual(layout.coreWidth);
      expect(layout.overflowX).toBeLessThanOrEqual(1);
      expect(layout.buttons).toEqual([true, true]);
      await shot(`after-chat-${item.name}.png`);
    }
    const sidebarToggle = page.locator("button.sidebar-toggle");
    expect(await sidebarToggle.locator(".sidebar-toggle-icon").evaluate(el => getComputedStyle(el).maskImage))
      .toContain("sidebar/panel-left.svg");
    await sidebarToggle.click();
    await expect(page.locator(".app-body")).toHaveClass(/sidebar-collapsed/);
    expect(await sidebarToggle.locator(".sidebar-toggle-icon").evaluate(el => getComputedStyle(el).maskImage))
      .toContain("sidebar/panel-right.svg");
    await waitForLayout(page);
    const collapsed = await entry.evaluate(root => {
      const area = root.getBoundingClientRect();
      const core = root.querySelector(".entry-core")!.getBoundingClientRect();
      return { offset: (core.left - area.left) - (area.right - core.right), width: core.width,
        overflow: root.scrollWidth - root.clientWidth };
    });
    expect(Math.abs(collapsed.offset)).toBeLessThanOrEqual(1.5);
    expect(collapsed.width).toBeLessThanOrEqual(790);
    expect(collapsed.overflow).toBeLessThanOrEqual(1);
    await shot("after-chat-800-collapsed.png");

    await page.locator(".account-card").click();
    const accountMenu = page.getByRole("menu", { name: "用户菜单" });
    await expect(accountMenu).toBeVisible();
    await expect(accountMenu.getByRole("menuitemcheckbox", { name: /深色模式|浅色模式/ })).toHaveCount(0);
    await expect(accountMenu.getByText(/深色模式|浅色模式/)).toHaveCount(0);
    await expect(accountMenu.getByRole("menuitem", { name: /设置/ })).toBeVisible();
    await expect(accountMenu.getByRole("menuitem", { name: "切换账号" })).toHaveCount(0);
    await expect(accountMenu.getByRole("menuitem", { name: "退出登录" })).toBeVisible();
    await page.locator(".account-backdrop").click();
    // 开关隐藏后，已持久化的主题状态仍可生效，验证现有深色样式未被破坏。
    await page.evaluate(() => localStorage.setItem("steplume-theme", "dark"));
    await page.reload();
    await page.locator(".app-body").waitFor();
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    const darkEntry = page.locator('.entry[data-entry="new-chat"]');
    await expect(darkEntry).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await waitForLayout(page);
    await expect.poll(() => darkEntry.locator(".ask-card").first().evaluate(el => getComputedStyle(el).backgroundColor))
      .toBe("rgb(34, 35, 39)");
    const dark = await darkEntry.evaluate(root => ({
      box: getComputedStyle(root.querySelector(".askbox")!).backgroundColor,
      card: getComputedStyle(root.querySelector(".ask-card")!).backgroundColor,
      title: getComputedStyle(root.querySelector(".entry-q")!).color,
      sub: getComputedStyle(root.querySelector(".ask-hero-sub")!).color,
    }));
    expect(dark).toEqual({
      box: "rgb(30, 31, 35)",
      card: "rgb(34, 35, 39)",
      title: "rgb(230, 231, 233)",
      sub: "rgb(159, 163, 169)",
    });
    await shot("after-chat-dark-800.png");
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }).catch(() => undefined);
  }
});

test("新建聊天和新建任务共用五项目录菜单、二级面板与专家连接器标签", async () => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-entry-menu-"));
  const profile = join(root, "profile");
  await mkdir(profile, { recursive: true });
  await mkdir(join(profile, "ask-space"), { recursive: true });
  const experts = createExpertService(join(profile, "experts"));
  const expert = experts.createDraft({
    patch: {
      name: "课程设计顾问",
      description: "依据课程标准给出课程建设建议",
      instructions: "围绕课程目标、教学活动和评价方式给出可执行建议。",
      skills: [{ id: "rubric", name: "评价量规生成", instructions: "根据课程目标生成评价量规。" }],
      samples: [],
    },
    resources: [],
  });
  experts.enableDraft(expert.id, expert.revision);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(join(profile, "capabilities.json"), JSON.stringify({ hired: [expert.id] }));
  const connector = {
    source: "local", slug: "campus-kb", name: "campus-kb", version: "1.0.0", enabled: true,
    installedAt: 1, displayName: "校内知识库", description: "校内制度与培养方案资料", category: "知识库",
    authType: "none", mcpUrl: "http://127.0.0.1:1/mcp", status: "已连接",
  };
  const offline = {
    source: "local", slug: "offline-system", name: "offline-system", version: "1.0.0", enabled: true,
    installedAt: 1, displayName: "离线系统", description: "尚未连接", category: "业务系统",
    authType: "none", mcpUrl: "http://127.0.0.1:1/mcp", status: "未连接",
  };
  const qaDir = process.env.STEPLUME_NEW_CHAT_QA_DIR;
  if (qaDir) await mkdir(qaDir, { recursive: true });
  const store = new Store(join(profile, "desktop.sqlite"));
  const workspace = store.workspace(join(profile, "ask-space"), "ask");
  const sessionTitle = "会话输入验收";
  const session = store.createSession(workspace, sessionTitle);
  const seedRun = store.begin({
    requestId: randomUUID(), workspace, session, prompt: "上一条消息", bases: [], mode: "ask",
  });
  store.finish(seedRun.id, "completed", "已处理。");
  const taskSessionTitle = "任务会话输入验收";
  const taskSession = store.createSession(workspace, taskSessionTitle);
  const seedTaskRun = store.begin({
    requestId: randomUUID(), workspace, session: taskSession, prompt: "上一条任务", bases: [], mode: "do",
  });
  store.finish(seedTaskRun.id, "completed", "任务已处理。");
  store.db.close();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    await app.evaluate(({ ipcMain }, payload) => {
      ipcMain.removeHandler("connectorPlugins");
      ipcMain.handle("connectorPlugins", () => payload);
    }, [connector, offline]);
    const page = await app.firstWindow();
    await page.reload();
    await page.locator(".app-body").waitFor();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await resize(app, page, 1440, 900);
    await waitForLayout(page);
    const shot = async (name: string) => {
      if (!qaDir) return;
      await page.bringToFront();
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await page.screenshot({ path: join(qaDir, name) });
    };

    const checkMenuAndTags = async (mode: "new-chat" | "new-task") => {
      await page.getByRole("button", { name: mode === "new-chat" ? "新建聊天" : "新建任务", exact: true }).click();
      const entry = page.locator(`.entry[data-entry="${mode}"]`);
      await expect(entry).toBeVisible();
      const composer = entry.locator(".task-composer");
      const plus = composer.getByRole("button", { name: /^添加文件、/ });
      await plus.click();
      const picker = page.locator(`.pickwrap[data-entry="${mode}"]`);
      const dialog = page.getByRole("dialog", { name: "添加任务内容" });
      await expect(dialog).toBeVisible();
      await expect(plus).toHaveAttribute("aria-expanded", "true");
      await expect(plus.locator(".plus-close")).toBeVisible();
      expect(await plus.evaluate(el => getComputedStyle(el).backgroundColor)).toBe("rgb(242, 242, 243)");
      const rootLabels = await picker.locator(".pickmain .pkrootname").allTextContents();
      expect(rootLabels).toEqual(["添加附件", "引用资料", "专家", "技能", "连接器"]);
      const rootLayout = await picker.evaluate(el => {
        const root = el.querySelector<HTMLElement>(".pickmain")!;
        const row = el.querySelector<HTMLElement>(".pkroot")!;
        const sub = el.querySelector<HTMLElement>(".picksub")!;
        const style = getComputedStyle(row);
        const rect = root.getBoundingClientRect();
        const subRect = sub?.getBoundingClientRect();
        return {
          width: rect.width,
          rowHeight: row.getBoundingClientRect().height,
          fontSize: style.fontSize,
          lineHeight: style.lineHeight,
          subWidth: subRect?.width ?? 0,
          viewport: [innerWidth, innerHeight],
          pickerRect: el.getBoundingClientRect().toJSON(),
          pageOverflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
      near(rootLayout.width, 182);
      near(rootLayout.rowHeight, 30, 1);
      expect(rootLayout.fontSize).toBe("13px");
      expect(rootLayout.lineHeight).toBe("30px");
      near(rootLayout.subWidth, 253, 1);
      expect(rootLayout.pickerRect.left).toBeGreaterThanOrEqual(12);
      expect(rootLayout.pickerRect.right).toBeLessThanOrEqual(rootLayout.viewport[0] - 12 + 1);
      expect(rootLayout.pickerRect.top).toBeGreaterThanOrEqual(0);
      expect(rootLayout.pickerRect.bottom).toBeLessThanOrEqual(rootLayout.viewport[1] - 12 + 1);
      expect(rootLayout.pageOverflow).toBeLessThanOrEqual(1);
      await expect(picker.locator(".picksub [aria-label='本地文件']")).toBeVisible();
      await shot(`menu-${mode}.png`);
      // 再次点击加号关闭并恢复焦点。
      await plus.click();
      await expect(dialog).toHaveCount(0);
      await expect(plus).toBeFocused();
      await plus.click();
      await expect(dialog).toBeVisible();
      // Esc 关闭并恢复焦点。
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(plus).toBeFocused();

      await plus.click();
      await picker.getByRole("button", { name: "引用资料", exact: true }).click();
      await expect(picker.locator(".picksub")).toContainText("资料库");
      await expect(picker.locator(".picksub")).toContainText("历史任务或产物");
      await picker.getByRole("button", { name: "专家", exact: true }).click();
      await expect(picker.locator(".pkfind")).toHaveJSProperty("tagName", "LABEL");
      near(await picker.locator(".pkfind").evaluate(el => el.getBoundingClientRect().height), 32);
      const expertRow = picker.locator(".pkrow").filter({ hasText: "课程设计顾问" });
      await expect(expertRow).toContainText("课程设计顾问");
      await expect(expertRow.locator("small")).toHaveCount(0);
      await expect(expertRow).not.toContainText("依据课程标准给出课程建设建议");
      const expertPickerColor = await expertRow.locator(".pk-avatar").evaluate(el => {
        const s = getComputedStyle(el);
        return [s.backgroundColor, s.color];
      });
      await expertRow.click();
      await expect(dialog).toHaveCount(0);
      const expertTag = composer.locator(".connector-pill[data-kind='expert']");
      await expect(expertTag).toBeVisible();
      await expect(expertTag).toContainText("专家");
      await expect(expertTag).toContainText("课程设计顾问");
      const expertRemove = expertTag.locator("button:not(.connector-pill-label)");
      const expertStyle = await expertTag.evaluate(el => {
        const s = getComputedStyle(el);
        const remove = el.querySelector<HTMLElement>("button:not(.connector-pill-label)")!;
        const icon = el.querySelector<HTMLElement>(".connector-pill-icon")!;
        const glyph = icon.querySelector<HTMLElement>(".pkico-svg")!;
        const iconStyle = getComputedStyle(icon);
        return {
          height: el.getBoundingClientRect().height,
          radius: s.borderTopLeftRadius,
          background: s.backgroundColor,
          color: s.color,
          fontSize: s.fontSize,
          gap: s.columnGap,
          removeWidth: remove.getBoundingClientRect().width,
          removeOpacity: getComputedStyle(remove).opacity,
          iconStyle: [iconStyle.backgroundColor, iconStyle.color],
          iconBox: [icon.getBoundingClientRect().width, icon.getBoundingClientRect().height],
          iconGlyph: [glyph.getBoundingClientRect().width, glyph.getBoundingClientRect().height],
        };
      });
      expect(expertStyle).toEqual({
        height: 32, radius: "8px", background: "rgb(238, 238, 238)", color: "rgb(51, 51, 51)",
        fontSize: "13px", gap: "6px", removeWidth: 0, removeOpacity: "0",
        iconBox: [22, 22], iconGlyph: [13, 13], iconStyle: expertPickerColor,
      });
      await expertTag.hover();
      await expect.poll(() => expertRemove.evaluate(el => [
        el.getBoundingClientRect().width, getComputedStyle(el).opacity,
      ])).toEqual([18, "1"]);
      // 专家随包技能自动进入正文末尾行内标签。
      const inlineSkill = composer.locator(".inline-chip").filter({ hasText: "评价量规生成" });
      await expect(inlineSkill).toBeVisible();
      await expect(composer.locator(".connector-pill[data-kind='skill']")).toHaveCount(0);
      await expect(inlineSkill.locator(".inline-chip-remove")).toHaveText("×");
      await shot(`expert-skill-${mode}.png`);
      // 点击专家名称重新打开选择器，移除专家时技能联动清除。
      await expertTag.locator(".connector-pill-label").click();
      await expect(dialog).toBeVisible();
      await keyEscape(page, dialog);
      await plus.click();
      await picker.getByRole("button", { name: "连接器", exact: true }).click();
      const offlineRow = picker.locator(".pkrow").filter({ hasText: "离线系统" });
      await expect(offlineRow).toBeDisabled();
      await expect(offlineRow).toContainText("未连接");
      const onlineRow = picker.locator(".pkrow").filter({ hasText: "校内知识库" });
      await expect(onlineRow).toContainText("已连接");
      const connectorPickerColor = await onlineRow.locator(".pk-square").evaluate(el => {
        const s = getComputedStyle(el);
        return [s.backgroundColor, s.color];
      });
      await onlineRow.click();
      await expect(dialog).toHaveCount(0);
      const connectorTag = composer.locator(".connector-pill[data-kind='connector']");
      await expect(connectorTag).toContainText("连接器");
      await expect(connectorTag).toContainText("校内知识库");
      const connectorRemove = connectorTag.locator("button:not(.connector-pill-label)");
      await shot(`tags-${mode}.png`);
      expect(await connectorTag.evaluate(el => {
        const s = getComputedStyle(el);
        const icon = el.querySelector<HTMLElement>(".connector-pill-icon")!;
        const iconStyle = getComputedStyle(icon);
        const remove = el.querySelector<HTMLElement>("button:not(.connector-pill-label)")!;
        return {
          box: [el.getBoundingClientRect().height, s.backgroundColor, s.color, s.fontSize],
          remove: [remove.getBoundingClientRect().width, getComputedStyle(remove).opacity],
          iconStyle: [iconStyle.backgroundColor, iconStyle.color],
          iconType: icon.dataset.kind,
        };
      })).toEqual({
        box: [32, "rgb(238, 238, 238)", "rgb(51, 51, 51)", "13px"],
        remove: [0, "0"],
        iconStyle: connectorPickerColor,
        iconType: "connector",
      });
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await connectorTag.hover();
      await expect.poll(() => connectorRemove.evaluate(el => [
        el.getBoundingClientRect().width, getComputedStyle(el).opacity,
      ])).toEqual([18, "1"]);
      // 点击连接器名称重新打开选择器。
      await connectorTag.locator(".connector-pill-label").click();
      await expect(dialog).toBeVisible();
      await keyEscape(page, dialog);
      // 移除按钮悬浮时显示，点击后状态同步。
      await connectorTag.hover();
      await connectorTag.getByRole("button", { name: "移出 校内知识库" }).click();
      await expect(connectorTag).toHaveCount(0);
      await expertTag.hover();
      await expertTag.getByRole("button", { name: "移出 课程设计顾问" }).click();
      await expect(expertTag).toHaveCount(0);
      await expect(inlineSkill).toHaveCount(0);
      await expect(editorFor(page)).toHaveCount(1);

      // 窄窗下面板仍在窗口内且可完整操作。
      await resize(app!, page, 800, 560);
      await waitForLayout(page);
      await plus.click();
      await expect(dialog).toBeVisible();
      const narrow = await picker.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
          viewport: [innerWidth, innerHeight], overflow: document.documentElement.scrollWidth - innerWidth };
      });
      expect(narrow.left).toBeGreaterThanOrEqual(12);
      expect(narrow.right).toBeLessThanOrEqual(narrow.viewport[0] - 12 + 1);
      expect(narrow.top).toBeGreaterThanOrEqual(0);
      expect(narrow.bottom).toBeLessThanOrEqual(narrow.viewport[1] - 12 + 1);
      expect(narrow.overflow).toBeLessThanOrEqual(1);
      await shot(`menu-${mode}-800.png`);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await resize(app!, page, 1440, 900);
      await waitForLayout(page);
    };
    await checkMenuAndTags("new-chat");
    await checkMenuAndTags("new-task");

    // 会话输入框：技能进入正文行内标签；专家/连接器胶囊图标与列表同色，取消按钮悬浮显示。
    await page.locator(".recent-list").getByRole("button", { name: sessionTitle, exact: true }).click();
    await expect(page.locator(".session .session-bar b")).toHaveText(sessionTitle);
    const sessionComposer = page.locator(".session.conversation .conversation-footer .task-composer");
    const sessionPicker = page.locator('.pickwrap[data-entry="session"]');
    await sessionComposer.locator(".plusbtn").click();
    await expect(sessionPicker).toBeVisible();
    expect(await sessionPicker.locator(".pickmain .pkrootname").allTextContents())
      .toEqual(["添加附件", "引用资料", "专家", "技能", "连接器"]);
    const sessionPickerAlign = await sessionPicker.evaluate(el => {
      const main = el.querySelector<HTMLElement>(".pickmain")!.getBoundingClientRect();
      const sub = el.querySelector<HTMLElement>(".picksub")!.getBoundingClientRect();
      return { mainTop: main.top, subTop: sub.top, gap: Math.abs(main.top - sub.top) };
    });
    near(sessionPickerAlign.gap, 0, 1);
    await sessionPicker.getByRole("button", { name: "技能", exact: true }).click();
    const sessionSkillRow = sessionPicker.locator(".pkrow").filter({ hasText: "评价量规生成" });
    const sessionSkillColor = await sessionSkillRow.locator(".pk-square").evaluate(el => {
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.color];
    });
    await sessionSkillRow.click();
    await expect(sessionPicker).toHaveCount(0);
    await expect(sessionComposer.locator(".connector-pill[data-kind='skill']")).toHaveCount(0);
    const sessionSkillChip = sessionComposer.locator(".token-input .inline-chip").filter({ hasText: "评价量规生成" });
    await expect(sessionSkillChip).toBeVisible();
    await expect(sessionSkillChip.locator(".inline-chip-glyph")).toHaveCount(1);
    expect(await sessionSkillChip.locator(".inline-chip-icon").evaluate(el => {
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.color];
    })).toEqual(sessionSkillColor);
    await sessionComposer.locator(".plusbtn").click();
    await sessionPicker.getByRole("button", { name: "专家", exact: true }).click();
    const sessionExpertRow = sessionPicker.locator(".pkrow").filter({ hasText: "课程设计顾问" });
    const sessionExpertColor = await sessionExpertRow.locator(".pk-avatar").evaluate(el => {
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.color];
    });
    await sessionExpertRow.click();
    const sessionExpert = sessionComposer.locator(".connector-pill[data-kind='expert']");
    await expect(sessionExpert).toBeVisible();
    expect(await sessionExpert.locator(".connector-pill-icon").evaluate(el => {
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.color];
    })).toEqual(sessionExpertColor);
    await expect(sessionComposer.locator(".connector-pill[data-kind='skill']")).toHaveCount(0);

    // 任务会话页加号弹层也保持顶部对齐。
    await page.locator(".recent-list").getByRole("button", { name: taskSessionTitle, exact: true }).click();
    await expect(page.locator(".session .session-bar b")).toHaveText(taskSessionTitle);
    const taskSessionComposer = page.locator(".session.conversation .conversation-footer .task-composer");
    await expect(taskSessionComposer).toHaveAttribute("data-session-layout", "");
    await taskSessionComposer.locator(".plusbtn").click();
    await expect(sessionPicker).toBeVisible();
    expect(await sessionPicker.locator(".pickmain .pkrootname").allTextContents())
      .toEqual(["添加附件", "引用资料", "专家", "技能", "连接器"]);
    near(await sessionPicker.evaluate(el => {
      const main = el.querySelector<HTMLElement>(".pickmain")!.getBoundingClientRect();
      const sub = el.querySelector<HTMLElement>(".picksub")!.getBoundingClientRect();
      return Math.abs(main.top - sub.top);
    }), 0, 1);
    await page.locator(".picker-backdrop").click();
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }).catch(() => undefined);
  }
});

function editorFor(page: Awaited<ReturnType<Awaited<ReturnType<typeof electron.launch>>["firstWindow"]>>) {
  return page.locator(".entry .task-composer").getByRole("textbox");
}

async function keyEscape(page: Awaited<ReturnType<Awaited<ReturnType<typeof electron.launch>>["firstWindow"]>>, dialog: ReturnType<Awaited<ReturnType<Awaited<ReturnType<typeof electron.launch>>["firstWindow"]>>["getByRole"]>) {
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}
