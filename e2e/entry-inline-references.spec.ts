import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { createExpertService } from "../packages/custom-experts";

async function resize(app: Awaited<ReturnType<typeof electron.launch>>, page: Page, width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height);
  }, { width, height });
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, height]);
}

async function placeCaret(editor: Locator, offset: number) {
  await editor.focus();
  await editor.evaluate((el, targetOffset) => {
    const host = el as HTMLElement;
    host.focus();
    const selection = window.getSelection()!;
    const range = document.createRange();
    let remaining = targetOffset;
    let placed = false;
    const walk = (node: Node) => {
      if (placed) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const parent = node.parentElement;
        if (parent?.closest(".inline-chip")) return;
        const raw = node.nodeValue ?? "";
        if (remaining === 0) {
          range.setStart(node, 0);
          placed = true;
          return;
        }
        let visible = 0;
        for (let index = 0; index < raw.length; index++) {
          if (raw[index] === "\u200b") continue;
          visible++;
          if (remaining === visible) {
            range.setStart(node, index + 1);
            placed = true;
            return;
          }
        }
        remaining -= visible;
        return;
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as Element;
        if (element.classList.contains("inline-chip")) return;
        if (element.tagName === "BR") {
          if (remaining === 0) {
            range.setStartAfter(element);
            placed = true;
          } else remaining -= 1;
          return;
        }
        for (const child of Array.from(element.childNodes)) walk(child);
      }
    };
    for (const child of Array.from(host.childNodes)) walk(child);
    if (!placed) {
      range.selectNodeContents(host);
      range.collapse(false);
    } else range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }, offset);
  await hostFocus(editor);
}

async function hostFocus(editor: Locator) {
  await editor.evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
}

async function displayText(editor: Locator) {
  return editor.evaluate(el => {
    const parts: string[] = [];
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        parts.push((node.nodeValue ?? "").replace(/\u200b/g, ""));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const element = node as Element;
      if (element.classList.contains("inline-chip")) {
        parts.push("[" + (element.querySelector(".inline-chip-label")?.textContent ?? "") + "]");
        return;
      }
      if (element.tagName === "BR") {
        parts.push("\n");
        return;
      }
      for (const child of Array.from(element.childNodes)) walk(child);
    };
    for (const child of Array.from(el.childNodes)) walk(child);
    return parts.join("");
  });
}

async function plainText(editor: Locator) {
  return editor.evaluate(el => {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".inline-chip, .tchip").forEach(node => node.remove());
    return (clone.innerText || "").replace(/\u200b/g, "").replace(/\n+$/, "");
  });
}

async function setupProfile(name: string) {
  const root = await mkdtemp(join(tmpdir(), name));
  const profile = join(root, "profile");
  await mkdir(profile, { recursive: true });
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
  await writeFile(join(profile, "capabilities.json"), JSON.stringify({ hired: [expert.id] }));
  return { root, profile, expert };
}

test("新建聊天与新建任务在正文光标处插入技能和普通文件引用，提交参数保持纯文本", async () => {
  test.setTimeout(150_000);
  const { root, profile, expert } = await setupProfile("steplume-inline-refs-");
  const qaDir = process.env.STEPLUME_NEW_CHAT_QA_DIR;
  if (qaDir) await mkdir(qaDir, { recursive: true });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    await app.evaluate(({ ipcMain }, fixture) => {
      const submissions: Array<Record<string, unknown>> = [];
      const intents: Array<Record<string, unknown>> = [];
      Reflect.set(globalThis, "inlineSubmissions", submissions);
      Reflect.set(globalThis, "inlineIntents", intents);
      Reflect.set(globalThis, "inlinePicks", [fixture.pdf]);
      for (const channel of ["attachments:pick", "classifyCapabilityIntent", "submitTask"])
        ipcMain.removeHandler(channel);
      ipcMain.handle("attachments:pick", () => Reflect.get(globalThis, "inlinePicks"));
      ipcMain.handle("classifyCapabilityIntent", (_event, input: Record<string, unknown>) => {
        intents.push({ message: input.message ?? null });
        return { action: "normal", confidence: 1 };
      });
      ipcMain.handle("submitTask", (_event, input: Record<string, unknown>) => {
        const payload: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(input)) {
          if (key === "requestId" || key === "clickedAt") continue;
          payload[key] = value;
        }
        submissions.push(payload);
        throw Error("测试已拦截发送");
      });
    }, { pdf: { index: 0, name: "课程标准.pdf", ok: true,
      attachment: { id: "fixture-pdf", name: "课程标准.pdf", size: 2048, readable: true } } });
    const page = await app.firstWindow();
    await page.reload();
    await page.locator(".app-body").waitFor();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await resize(app, page, 1440, 900);
    const shot = async (name: string) => {
      if (!qaDir) return;
      await page.bringToFront();
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await page.screenshot({ path: join(qaDir, name) });
    };
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    const entry = page.locator('.entry[data-entry="new-chat"]');
    const composer = entry.locator(".task-composer");
    const editor = composer.getByRole("textbox");
    const picker = page.getByRole("dialog", { name: "添加任务内容" });
    const pickSkill = async (name: string, host: Locator = composer) => {
      await host.getByRole("button", { name: /^添加文件、/ }).click();
      await picker.getByRole("button", { name: "技能", exact: true }).click();
      await picker.locator(".pkrow").filter({ hasText: name }).click();
      await expect(picker).toHaveCount(0);
    };
    const pickLocal = async (host: Locator = composer) => {
      await host.getByRole("button", { name: /^添加文件、/ }).click();
      await picker.getByRole("button", { name: "本地文件", exact: true }).click();
      await expect(picker).toHaveCount(0);
    };
    const submit = async (host: Locator = composer) => {
      const before = await app!.evaluate(() => (Reflect.get(globalThis, "inlineSubmissions") as unknown[]).length);
      await host.getByRole("button", { name: /^(提问|开始工作)$/ }).click();
      await expect.poll(() => app!.evaluate(() => (Reflect.get(globalThis, "inlineSubmissions") as unknown[]).length)).toBe(before + 1);
      await expect(page.getByText(/测试已拦截发送/)).toBeVisible();
    };
    const skillChip = composer.locator(".inline-chip").filter({ hasText: "评价量规生成" });
    const fileChip = composer.locator(".inline-chip").filter({ hasText: "课程标准.pdf" });

    // 可复现核对例：在“请”后插入技能，在“分析”后插入 PDF。
    await editor.fill("请分析，给出建议。");
    await placeCaret(editor, 1);
    await pickSkill("评价量规生成");
    await expect(skillChip).toBeVisible();
    await expect(skillChip.locator(".inline-chip-glyph")).toHaveCount(1);
    await expect(skillChip.locator(".inline-chip-remove")).toHaveText("×");
    await expect(composer.locator(".connector-pill[data-kind='skill']")).toHaveCount(0);
    expect(await displayText(editor)).toBe("请[评价量规生成]分析，给出建议。");
    expect(await plainText(editor)).toBe("请分析，给出建议。");
    const chipStyle = await skillChip.evaluate(el => {
      const s = getComputedStyle(el);
      const icon = el.querySelector<HTMLElement>(".inline-chip-icon")!;
      const glyph = el.querySelector<HTMLElement>(".inline-chip-glyph")!;
      const remove = el.querySelector<HTMLElement>(".inline-chip-remove")!;
      const removeStyle = getComputedStyle(remove);
      return {
        height: el.getBoundingClientRect().height,
        background: s.backgroundColor,
        color: s.color,
        fontSize: s.fontSize,
        icon: [icon.getBoundingClientRect().width, icon.getBoundingClientRect().height],
        glyph: [glyph.getBoundingClientRect().width, glyph.getBoundingClientRect().height],
        remove: [remove.getBoundingClientRect().width, removeStyle.opacity, removeStyle.pointerEvents],
      };
    });
    expect(chipStyle).toEqual({
      height: 26, background: "rgb(238, 238, 238)", color: "rgb(51, 51, 51)",
      fontSize: "13px", icon: [16, 16], glyph: [12, 12], remove: [0, "0", "none"],
    });
    await skillChip.hover();
    await expect.poll(() => skillChip.locator(".inline-chip-remove").evaluate(el => {
      const style = getComputedStyle(el);
      return [el.getBoundingClientRect().width, style.opacity, style.pointerEvents];
    })).toEqual([16, "1", "auto"]);

    await placeCaret(editor, 3);
    await pickLocal();
    await expect(fileChip).toBeVisible();
    expect(await displayText(editor)).toBe("请[评价量规生成]分析[课程标准.pdf]，给出建议。");
    expect(await plainText(editor)).toBe("请分析，给出建议。");
    await expect(composer.locator(".attachment-card")).toHaveCount(0);
    await expect(composer.locator(".entry-selection")).toHaveCount(0);
    await expect(composer.locator(".connector-pill")).toHaveCount(0);
    await shot("inline-chat.png");
    // 提交正文不带标签名称或 ID。
    await submit();
    const firstSubmissions = await app.evaluate(() => Reflect.get(globalThis, "inlineSubmissions"));
    const first = firstSubmissions[0];
    expect(first).toMatchObject({
      prompt: "请分析，给出建议。",
      mode: "ask",
      skills: ["rubric"],
      attachments: ["fixture-pdf"],
    });
    expect(first.expertId).toBeUndefined();
    expect(String(first.prompt)).not.toContain("评价量规");
    expect(String(first.prompt)).not.toContain("课程标准");
    // 移除 PDF 只影响对应附件，正文与技能不变。
    await fileChip.hover();
    await fileChip.getByRole("button", { name: "移除 课程标准.pdf" }).click();
    await expect(fileChip).toHaveCount(0);
    expect(await displayText(editor)).toBe("请[评价量规生成]分析，给出建议。");
    expect(await plainText(editor)).toBe("请分析，给出建议。");
    await submit();
    const afterRemove = await app.evaluate(() => Reflect.get(globalThis, "inlineSubmissions"));
    expect(afterRemove[1]).toMatchObject({
      prompt: "请分析，给出建议。",
      skills: ["rubric"],
    });
    expect(afterRemove[1].attachments).toBeUndefined();
    await skillChip.hover();
    await skillChip.getByRole("button", { name: "移除 评价量规生成" }).click();
    await expect(composer.locator(".inline-chip")).toHaveCount(0);
    expect(await plainText(editor)).toBe("请分析，给出建议。");

    // 新建任务共用同一套引用能力，且保留任务自己的模式与布局。
    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    const taskEntry = page.locator('.entry[data-entry="new-task"]');
    const taskComposer = taskEntry.locator(".task-composer");
    const taskEditor = taskComposer.getByRole("textbox");
    await expect(taskEntry.locator(".task-hero-art")).toBeVisible();
    await taskEditor.fill("请分析，给出建议。");
    await placeCaret(taskEditor, 1);
    await pickSkill("评价量规生成", taskComposer);
    await expect(taskComposer.locator(".inline-chip").filter({ hasText: "评价量规生成" })).toBeVisible();
    await placeCaret(taskEditor, 3);
    await pickLocal(taskComposer);
    await expect(taskComposer.locator(".inline-chip").filter({ hasText: "课程标准.pdf" })).toBeVisible();
    expect(await displayText(taskEditor)).toBe("请[评价量规生成]分析[课程标准.pdf]，给出建议。");
    expect(await plainText(taskEditor)).toBe("请分析，给出建议。");
    await expect(taskComposer.locator(".attachment-card")).toHaveCount(0);
    await shot("inline-task.png");
    await submit(taskComposer);
    const taskSubmissions = await app.evaluate(() => Reflect.get(globalThis, "inlineSubmissions"));
    const taskRequest = taskSubmissions[2];
    expect(taskRequest).toMatchObject({
      prompt: "请分析，给出建议。",
      mode: "do",
      skills: ["rubric"],
      attachments: ["fixture-pdf"],
    });
    expect(taskRequest.expertId).toBeUndefined();
    const intents = await app.evaluate(() => Reflect.get(globalThis, "inlineIntents"));
    expect(intents).toEqual([
      { message: "请分析，给出建议。" },
      { message: "请分析，给出建议。" },
      { message: "请分析，给出建议。" },
    ]);
    void expert;
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }).catch(() => undefined);
  }
});

test("行内引用支持键盘删除、多文件顺序和异步上传完成后的位置校正", async () => {
  test.setTimeout(150_000);
  const { root, profile } = await setupProfile("steplume-inline-edit-");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    await app.evaluate(({ ipcMain }) => {
      Reflect.set(globalThis, "inlinePicks", []);
      Reflect.set(globalThis, "inlineUploadStarted", false);
      for (const channel of ["attachments:pick", "attachments:uploadBegin", "attachments:uploadChunk",
        "attachments:uploadFinish", "attachments:uploadAbort", "attachments:remove"])
        ipcMain.removeHandler(channel);
      ipcMain.handle("attachments:pick", () => Reflect.get(globalThis, "inlinePicks"));
      ipcMain.handle("attachments:uploadBegin", () => new Promise(resolve => {
        Reflect.set(globalThis, "inlineUploadStarted", true);
        Reflect.set(globalThis, "inlineReleaseUpload", () => resolve({ id: "upload-1" }));
      }));
      ipcMain.handle("attachments:uploadChunk", () => undefined);
      ipcMain.handle("attachments:uploadFinish", () => ({
        id: "fixture-async", name: "异步.pdf", size: 7, readable: true,
      }));
      ipcMain.handle("attachments:uploadAbort", () => undefined);
      ipcMain.handle("attachments:remove", () => undefined);
    });
    const page = await app.firstWindow();
    await page.reload();
    await page.locator(".app-body").waitFor();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await resize(app, page, 1440, 900);
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    const composer = page.locator('.entry[data-entry="new-chat"] .task-composer');
    const editor = composer.getByRole("textbox");
    const picker = page.getByRole("dialog", { name: "添加任务内容" });
    const pickSkill = async () => {
      await composer.getByRole("button", { name: /^添加文件、/ }).click();
      await picker.getByRole("button", { name: "技能", exact: true }).click();
      await picker.locator(".pkrow").filter({ hasText: "评价量规生成" }).click();
    };

    // 键盘退格删除行内标签，一次移除对应资源。
    await editor.fill("请分析，给出建议。");
    await placeCaret(editor, 1);
    await pickSkill();
    await expect(composer.locator(".inline-chip")).toHaveCount(1);
    await editor.press("Backspace");
    await expect(composer.locator(".inline-chip")).toHaveCount(0);
    expect(await plainText(editor)).toBe("请分析，给出建议。");
    // Delete 同样可删除紧邻标签。
    await placeCaret(editor, 1);
    await pickSkill();
    await placeCaret(editor, 1);
    await editor.press("Delete");
    await expect(composer.locator(".inline-chip")).toHaveCount(0);
    expect(await plainText(editor)).toBe("请分析，给出建议。");

    // 多文件保留选择顺序，移除其中一个不影响另一个和正文。
    await app.evaluate(() => Reflect.set(globalThis, "inlinePicks", [
      { index: 0, name: "甲.pdf", ok: true, attachment: { id: "fixture-a", name: "甲.pdf", size: 100, readable: true } },
      { index: 1, name: "乙.pdf", ok: true, attachment: { id: "fixture-b", name: "乙.pdf", size: 200, readable: true } },
    ]));
    await placeCaret(editor, 3);
    await composer.getByRole("button", { name: /^添加文件、/ }).click();
    await picker.getByRole("button", { name: "本地文件", exact: true }).click();
    await expect(composer.locator(".inline-chip")).toHaveCount(2);
    expect(await displayText(editor)).toBe("请分析[甲.pdf][乙.pdf]，给出建议。");
    expect(await plainText(editor)).toBe("请分析，给出建议。");
    const chips = composer.locator(".inline-chip");
    await expect(chips.nth(0)).toContainText("甲.pdf");
    await expect(chips.nth(1)).toContainText("乙.pdf");
    await chips.nth(0).hover();
    await chips.nth(0).getByRole("button", { name: "移除 甲.pdf" }).click();
    await expect(composer.locator(".inline-chip")).toHaveCount(1);
    expect(await displayText(editor)).toBe("请分析[乙.pdf]，给出建议。");
    await composer.locator(".inline-chip").hover();
    await composer.locator(".inline-chip").getByRole("button", { name: "移除 乙.pdf" }).click();
    await expect(composer.locator(".inline-chip")).toHaveCount(0);

    // 异步上传期间继续输入，完成后仍按保存的插入点落位，不丢正文。
    await placeCaret(editor, 1);
    await editor.evaluate(el => {
      const data = new DataTransfer();
      data.items.add(new File(["异步文件"], "异步.pdf", { type: "application/pdf" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect.poll(() => app!.evaluate(() => Reflect.get(globalThis, "inlineUploadStarted"))).toBe(true);
    await expect(composer.locator(".attachment-card")).toHaveCount(1);
    await editor.focus();
    await page.keyboard.type("补");
    await app.evaluate(() => {
      const release = Reflect.get(globalThis, "inlineReleaseUpload") as (() => void) | undefined;
      release?.();
    });
    const asyncChip = composer.locator(".inline-chip").filter({ hasText: "异步.pdf" });
    await expect(asyncChip).toBeVisible();
    await expect(composer.locator(".attachment-card")).toHaveCount(0);
    expect(await displayText(editor)).toBe("请补[异步.pdf]分析，给出建议。");
    expect(await plainText(editor)).toBe("请补分析，给出建议。");

    // 纯文本粘贴即使与标签同名也不会生成新的资源标签。
    await placeCaret(editor, 99);
    await editor.evaluate(el => {
      const data = new DataTransfer();
      data.setData("text/plain", " 评价量规生成");
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    expect(await displayText(editor)).toBe("请补[异步.pdf]分析，给出建议。 评价量规生成");
    await expect(composer.locator(".inline-chip")).toHaveCount(1);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }).catch(() => undefined);
  }
});

test("普通资料库文件在光标处进入正文引用，保留原提交字段", async () => {
  test.setTimeout(120_000);
  const { root, profile } = await setupProfile("steplume-inline-library-");
  const source = join(root, "资料库参考.txt");
  await writeFile(source, "资料库参考资料内容。");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    await app.evaluate(({ ipcMain, dialog }, filePath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
      Reflect.set(globalThis, "inlineSubmissions", []);
      for (const channel of ["classifyCapabilityIntent", "submitTask"]) ipcMain.removeHandler(channel);
      ipcMain.handle("classifyCapabilityIntent", () => ({ action: "normal", confidence: 1 }));
      ipcMain.handle("submitTask", (_event, input: Record<string, unknown>) => {
        const payload: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(input)) {
          if (key === "requestId" || key === "clickedAt") continue;
          payload[key] = value;
        }
        (Reflect.get(globalThis, "inlineSubmissions") as unknown[]).push(payload);
        throw Error("测试已拦截发送");
      });
    }, source);
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    const imported = await page.evaluate(() => window.desk.library.import()) as { imported: unknown[] };
    expect(imported.imported).toHaveLength(1);
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    const composer = page.locator('.entry[data-entry="new-chat"] .task-composer');
    const editor = composer.getByRole("textbox");
    await editor.fill("请分析，给出建议。");
    await placeCaret(editor, 1);
    await composer.getByRole("button", { name: /^添加文件、/ }).click();
    const picker = page.getByRole("dialog", { name: "添加任务内容" });
    await picker.getByRole("button", { name: "引用资料", exact: true }).click();
    await picker.locator(".picksub").getByRole("button", { name: "资料库", exact: true }).click();
    const library = page.getByRole("dialog", { name: "从资料库选择" });
    await expect(library).toBeVisible();
    await library.getByRole("tab", { name: "我的文档" }).click();
    await library.getByRole("checkbox", { name: "选择 资料库参考.txt" }).check();
    await library.getByRole("button", { name: "确定", exact: true }).click();
    const materialChip = composer.locator(".inline-chip").filter({ hasText: "资料库参考.txt" });
    await expect(materialChip).toBeVisible();
    expect(await displayText(editor)).toBe("请[资料库参考.txt]分析，给出建议。");
    expect(await plainText(editor)).toBe("请分析，给出建议。");
    await expect(composer.locator(".entry-selection")).toHaveCount(0);
    await composer.getByRole("button", { name: "提问" }).click();
    await expect(page.getByText(/测试已拦截发送/)).toBeVisible();
    const submissions = await app.evaluate(() => Reflect.get(globalThis, "inlineSubmissions")) as Array<Record<string, unknown>>;
    expect(submissions[0]).toMatchObject({ prompt: "请分析，给出建议。", mode: "ask" });
    expect(submissions[0].fileRefs).toHaveLength(1);
    expect(String(submissions[0].prompt)).not.toContain("资料库参考");
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }).catch(() => undefined);
  }
});
