import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import JSZip from "jszip";
import { electron } from "./desktop-auth-fixture";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";
import { readPdfPages } from "../packages/agent-engine/materials";

test("Markdown 产物卡片与预览导出 Word/PDF，不新增产物且不消耗模型用量", async () => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-markdown-export-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  const output = join(root, "output");
  await mkdir(ask, { recursive: true });
  await mkdir(output);
  const database = join(profile, "desktop.sqlite");
  const phrase = "学校智慧校园建设方案导出验收";
  const markdown = [
    "# 学校智慧校园建设方案",
    "",
    "## 一、建设背景",
    "",
    phrase + "，包含 **重点建设内容** 与 `inline-code`。",
    "",
    "| 项目 | 预算 |",
    "| --- | ---: |",
    "| 智慧平台 | 120 |",
    "",
    "```javascript",
    "const budget = 120;",
    "```",
  ].join("\n");
  const store = new Store(database);
  const projects = new ProjectStorage(store.db, root, profile);
  projects.setDefault(output);
  const workspace = store.workspace(ask, "ask");
  const run = store.begin({ workspace, prompt: "Markdown 导出验收", requestId: randomUUID(), bases: [], mode: "ask" },
    undefined, undefined, undefined, id => projects.bind(id));
  const artifactId = randomUUID();
  store.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES (?,?,?,'md')").run(artifactId, run.id, markdown);
  projects.record(artifactId, "学校智慧校园建设方案", "md");
  store.log(run.id, "artifact.created", "Markdown 报告", artifactId, "call-1", "学校智慧校园建设方案");
  const markdownPath = await projects.publish(artifactId);
  store.finish(run.id, "completed", "方案已生成。");
  store.db.close();
  const originalMarkdown = await readFile(markdownPath);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    let page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    const openSession = () => page.locator(".recent-list").getByRole("button", { name: "Markdown 导出验收", exact: true }).click();
    await openSession();
    const card = page.locator(".task-output");
    await expect(card).toHaveCount(1);
    await expect(card.getByText("Markdown 文档", { exact: true })).toHaveCount(0);
    const markIcon = card.locator(".task-mark .task-mark-icon");
    await expect(markIcon).toHaveCount(1);
    expect(await markIcon.evaluate(el => getComputedStyle(el).maskImage)).toContain("picker-local-file.svg");
    expect(await card.locator(".task-mark").evaluate(el => {
      const style = getComputedStyle(el);
      return [style.backgroundColor, style.color];
    })).toEqual(["rgb(241, 242, 244)", "rgb(86, 88, 93)"]);
    const moreIcon = card.locator(".task-output-more-btn .task-output-more-icon");
    await expect(moreIcon).toHaveCount(1);
    expect(await moreIcon.evaluate(el => getComputedStyle(el).maskImage)).toContain("sidebar/more.svg");
    await card.hover();
    await expect(card).toHaveCSS("background-color", "rgb(242, 242, 243)");
    const beforeUsage = await page.evaluate(async () => (await window.desk.usageSummary()).totals.totalTokens);
    await card.getByRole("button", { name: "学校智慧校园建设方案", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "预览 学校智慧校园建设方案" });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("button", { name: "导出Word", exact: true })).toBeVisible();
    await expect(panel.getByRole("button", { name: "导出PDF", exact: true })).toBeVisible();

    const wordPath = join(root, "学校智慧校园建设方案.docx");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async (_window, options) => {
        if (options?.defaultPath !== "学校智慧校园建设方案.docx")
          throw Error("Markdown 导出 Word 的默认文件名不正确：" + String(options?.defaultPath));
        return { canceled: false, filePath };
      };
    }, wordPath);
    await panel.getByRole("button", { name: "导出Word", exact: true }).click();
    await expect(page.locator(".feedback-toast")).toContainText("已导出「学校智慧校园建设方案.docx」");
    const wordXml = await (await JSZip.loadAsync(await readFile(wordPath))).file("word/document.xml")!.async("string");
    expect(wordXml).toContain("学校智慧校园建设方案");
    expect(wordXml).toContain(phrase);
    expect(wordXml).toContain("<w:tbl>");
    expect(wordXml).toContain("智慧平台");
    expect(wordXml).not.toContain("**重点建设内容**");
    expect(wordXml).not.toContain("```javascript");

    await panel.getByRole("button", { name: "关闭预览" }).click();
    const pdfPath = join(root, "学校智慧校园建设方案.pdf");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async (_window, options) => {
        if (options?.defaultPath !== "学校智慧校园建设方案.pdf")
          throw Error("Markdown 导出 PDF 的默认文件名不正确：" + String(options?.defaultPath));
        return { canceled: false, filePath };
      };
    }, pdfPath);
    await card.getByRole("button", { name: "更多操作" }).click();
    const menu = page.getByRole("menu", { name: "产物操作" });
    await expect(menu.getByRole("menuitem", { name: "导出为 Word" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "导出为 PDF" })).toBeVisible();
    const box = await menu.boundingBox();
    const viewportHeight = await page.evaluate(() => window.innerHeight);
    expect(box && box.y >= 0 && box.y + box.height <= viewportHeight).toBe(true);
    await menu.getByRole("menuitem", { name: "导出为 PDF" }).click();
    await expect(page.locator(".feedback-toast")).toContainText("已导出「学校智慧校园建设方案.pdf」");
    const pdf = await readFile(pdfPath);
    expect(String(pdf.subarray(0, 5))).toBe("%PDF-");
    const pages = await readPdfPages(root, basename(pdfPath));
    const pdfText = pages.pages.map(item => item.text).join(" ");
    expect(pdfText).toContain(phrase);
    expect(pdfText).toContain("智慧平台");
    expect(pdfText).toContain("const budget = 120;");
    if (process.env.STEPLUME_MARKDOWN_QA_DIR) {
      const folder = process.env.STEPLUME_MARKDOWN_QA_DIR;
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "学校智慧校园建设方案.md"), markdown, "utf8");
      await writeFile(join(folder, "学校智慧校园建设方案.docx"), await readFile(wordPath));
      await writeFile(join(folder, "学校智慧校园建设方案.pdf"), pdf);
    }

    const duplicate = await app.evaluate(async ({ dialog }, args) => {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let dialogs = 0;
      dialog.showSaveDialog = async () => {
        dialogs++;
        await gate;
        return { canceled: false, filePath: args.filePath };
      };
      (globalThis as Record<string, unknown>).__releaseMarkdownExportDialog = release;
      (globalThis as Record<string, unknown>).__markdownExportDialogs = () => dialogs;
      return true;
    }, { filePath: join(root, "duplicate.docx") });
    expect(duplicate).toBe(true);
    const first = page.evaluate(async artifact => {
      return await window.desk.exportMarkdownArtifact(artifact, "docx");
    }, artifactId);
    await expect.poll(() => app!.evaluate(() => (Reflect.get(globalThis, "__markdownExportDialogs") as () => number)()))
      .toBe(1);
    const second = await page.evaluate(async artifact => {
      return await window.desk.exportMarkdownArtifact(artifact, "docx");
    }, artifactId);
    expect(second.status).toBe("failed");
    expect(second.message).toContain("正在导出");
    expect(await app.evaluate(() => (Reflect.get(globalThis, "__markdownExportDialogs") as () => number)())).toBe(1);
    await app.evaluate(() => (Reflect.get(globalThis, "__releaseMarkdownExportDialog") as () => void)());
    const firstResult = await first;
    expect(firstResult.status).toBe("success");

    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = async () => ({ canceled: true, filePath: "" });
    });
    await page.locator(".recent-list").getByRole("button", { name: "Markdown 导出验收", exact: true }).click();
    await card.getByRole("button", { name: "学校智慧校园建设方案", exact: true }).click();
    await panel.getByRole("button", { name: "导出PDF", exact: true }).click();
    await expect(page.locator(".feedback-toast")).toHaveCount(0);

    const afterState = await page.evaluate(async () => await window.desk.state());
    expect(afterState.runs.find(item => item.id === run.id)?.status).toBe("completed");
    expect(afterState.events.filter(item => item.run === run.id && item.type === "artifact.created")).toHaveLength(1);
    const afterUsage = await page.evaluate(async () => (await window.desk.usageSummary()).totals.totalTokens);
    expect(afterUsage).toBe(beforeUsage);
    expect((await readFile(markdownPath)).equals(originalMarkdown)).toBe(true);

    await app.close();
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await page.locator(".recent-list").getByRole("button", { name: "Markdown 导出验收", exact: true }).click();
    const reopenedCard = page.locator(".task-output");
    await expect(reopenedCard.getByText("Markdown 文档", { exact: true })).toHaveCount(0);
    await reopenedCard.getByRole("button", { name: "学校智慧校园建设方案", exact: true }).click();
    const reopenedPanel = page.getByRole("complementary", { name: "预览 学校智慧校园建设方案" });
    await expect(reopenedPanel.getByRole("button", { name: "导出Word", exact: true })).toBeVisible();
    await expect(reopenedPanel.getByRole("button", { name: "导出PDF", exact: true })).toBeVisible();
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
