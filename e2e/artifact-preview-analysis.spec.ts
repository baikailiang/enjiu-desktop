import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";

test("会话 Markdown 预览排版与留白诊断", async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-artifact-analysis-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  const output = join(root, "output");
  await mkdir(ask, { recursive: true });
  await mkdir(output);
  const store = new Store(join(profile, "desktop.sqlite"));
  const projects = new ProjectStorage(store.db, root, profile);
  projects.setDefault(output);
  const workspace = store.workspace(ask, "ask");
  const run = store.begin({ workspace, prompt: "预览分析", requestId: randomUUID(), bases: [], mode: "ask" },
    undefined, undefined, undefined, id => projects.bind(id));
  const artifactId = randomUUID();
  const markdown = [
    "# 预览标题",
    "",
    "## 一级小标题",
    "",
    "这是一个用于检查预览字体和留白的正文段落。包含 **加粗** 和 `inline-code`。",
    "",
    "- 列表项一",
    "- 列表项二",
    "",
    "| 项目 | 内容 |",
    "| --- | --- |",
    "| 示例 | 数据 |",
    "",
    "```js",
    "const a = 1;",
    "```",
  ].join("\n");
  store.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES (?,?,?,'md')").run(artifactId, run.id, markdown);
  projects.record(artifactId, "预览分析文档", "md");
  store.log(run.id, "artifact.created", "Markdown 报告", artifactId, "call-1", "预览分析文档");
  await projects.publish(artifactId);
  store.finish(run.id, "completed", "已生成。");
  store.db.close();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    await page.locator(".recent-list").getByRole("button", { name: "预览分析", exact: true }).click();
    await page.locator(".task-output-name").click();
    const panel = page.locator(".artifact-preview");
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("data-preview-scope", "conversation");
    await expect(panel).toHaveAttribute("data-preview-format", "md");
    await expect.poll(async () => panel.evaluate(el => {
      const host = el.querySelector<HTMLElement>(".artifact-preview-viewer");
      return Boolean(host?.shadowRoot?.querySelector(".markdown-body"));
    }), { timeout: 20_000 }).toBe(true);
    await page.waitForTimeout(200);
    const metrics = await panel.evaluate(el => {
      const body = el.querySelector<HTMLElement>(".artifact-preview-body")!;
      const root = el.querySelector<HTMLElement>(".artifact-preview-viewer")!.shadowRoot!;
      const article = root.querySelector<HTMLElement>(".markdown-body")!;
      const h1 = root.querySelector<HTMLElement>(".markdown-body h1")!;
      const h2 = root.querySelector<HTMLElement>(".markdown-body h2")!;
      const paragraph = root.querySelector<HTMLElement>(".markdown-body p")!;
      const pre = root.querySelector<HTMLElement>(".markdown-body pre")!;
      const table = root.querySelector<HTMLElement>(".markdown-body table")!;
      const style = (node: Element) => getComputedStyle(node);
      const bodyRect = body.getBoundingClientRect();
      const h1Rect = h1.getBoundingClientRect();
      return {
        articlePadding: style(article).padding,
        articleMargin: style(article).margin,
        articleBorder: style(article).borderTopWidth,
        articleRadius: style(article).borderTopLeftRadius,
        articleShadow: style(article).boxShadow,
        articleBackground: style(article).backgroundColor,
        articleColor: style(article).color,
        articleFont: [style(article).fontFamily, style(article).fontSize, style(article).lineHeight],
        h1: [style(h1).fontSize, style(h1).lineHeight, style(h1).fontWeight, style(h1).borderBottomWidth, style(h1).paddingBottom],
        h2: [style(h2).fontSize, style(h2).fontWeight],
        paragraph: [style(paragraph).lineHeight, style(paragraph).marginBottom],
        pre: [style(pre).fontSize, style(pre).lineHeight, style(pre).overflowX],
        table: [style(table).fontSize, style(table).lineHeight],
        leftGap: h1Rect.left - bodyRect.left,
        topGap: h1Rect.top - bodyRect.top,
        bodyLeft: bodyRect.left,
        headerLeft: el.querySelector<HTMLElement>("header > strong")!.getBoundingClientRect().left,
        shadowSheets: root.adoptedStyleSheets.length,
      };
    });
    expect(metrics.articlePadding).toBe("16px");
    expect(metrics.articleMargin).toBe("0px");
    expect(metrics.articleBorder).toBe("0px");
    expect(metrics.articleRadius).toBe("0px");
    expect(metrics.articleShadow).toBe("none");
    expect(metrics.articleBackground).toBe("rgb(255, 255, 255)");
    expect(metrics.articleColor).toBe("rgb(51, 51, 51)");
    expect(metrics.articleFont[0]).toContain("Microsoft YaHei");
    expect(metrics.articleFont[1]).toBe("14px");
    expect(metrics.articleFont[2]).toBe("20px");
    expect(metrics.h1).toEqual(["18px", "23px", "700", "0px", "0px"]);
    expect(metrics.h2).toEqual(["18px", "600"]);
    expect(metrics.paragraph).toEqual(["20px", "20px"]);
    expect(metrics.pre).toEqual(["13px", "22px", "auto"]);
    expect(metrics.table).toEqual(["14px", "22px"]);
    expect(Math.abs(metrics.leftGap - 16)).toBeLessThanOrEqual(1);
    expect(Math.abs(metrics.topGap - 16)).toBeLessThanOrEqual(1);
    expect(Math.abs(metrics.headerLeft - (metrics.bodyLeft + 16))).toBeLessThanOrEqual(1);
    expect(metrics.shadowSheets).toBeGreaterThanOrEqual(2);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
