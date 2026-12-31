import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import sharp from "sharp";
import { electron } from "./desktop-auth-fixture";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";
import { wordReport } from "../packages/agent-engine/office";
import { buildPptxReport } from "../packages/agent-engine/pptx";

type FormatKey = "md" | "docx" | "pdf" | "pptx" | "xlsx" | "csv" | "png" | "jpeg" | "webp";
type Fixture = { key: FormatKey; label: string; format: string; content: string; binary: number };

const formatLabels: Record<FormatKey, string> = {
  md: "Markdown",
  docx: "Word",
  pdf: "PDF",
  pptx: "PowerPoint",
  xlsx: "Excel",
  csv: "CSV",
  png: "PNG",
  jpeg: "JPEG",
  webp: "WebP",
};
const formatOrder: FormatKey[] = ["md", "docx", "pdf", "pptx", "xlsx", "csv", "png", "jpeg", "webp"];
const readySelector: Record<FormatKey, string> = {
  md: ".markdown-body",
  docx: ".docx-fit-viewer .docx-wrapper > *",
  pdf: ".pdf-state[hidden]",
  pptx: ".pptx-viewer-shell .slide",
  xlsx: ".excel-wrapper .table-wrapper",
  csv: ".excel-wrapper .table-wrapper",
  png: ".image-stage img",
  jpeg: ".image-stage img",
  webp: ".image-stage img",
};

async function buildFixtures() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 1; index <= 2; index++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Preview PDF page ${index}`, { x: 48, y: 780, size: 20, font, color: rgb(0.1, 0.15, 0.12) });
    page.drawRectangle({ x: 48, y: 520, width: 499, height: 180, borderColor: rgb(0.5, 0.62, 0.56), borderWidth: 1 });
  }
  const pdfBytes = await pdf.save();

  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("数据");
  sheet.addRow(["项目", "金额", "备注"]);
  for (let index = 1; index <= 30; index++) sheet.addRow([`项目 ${index}`, index * 10, `备注 ${index}`]);
  sheet.columns = [{ width: 18 }, { width: 12 }, { width: 32 }];
  const second = book.addWorksheet("汇总");
  second.addRow(["合计", 4650]);
  const xlsxBytes = await book.xlsx.writeBuffer();

  const pngBytes = await sharp({
    create: { width: 1600, height: 900, channels: 4, background: { r: 60, g: 140, b: 200, alpha: 0.85 } },
  }).png().toBuffer();
  const jpegBytes = await sharp({
    create: { width: 700, height: 1400, channels: 3, background: { r: 190, g: 120, b: 80 } },
  }).jpeg().toBuffer();
  const webpBytes = await sharp({
    create: { width: 600, height: 600, channels: 4, background: { r: 80, g: 180, b: 140, alpha: 0.7 } },
  }).webp().toBuffer();
  const pptxBytes = await buildPptxReport({
    title: "预览验收演示文稿",
    slides: [
      { layout: "cover", title: "预览验收演示文稿", subtitle: "2026 年样例" },
      { layout: "bullets", title: "重点内容", bullets: ["第一条要点需要核对", "第二条要点需要归档", "第三条要点需要确认"] },
      { layout: "summary", title: "总结", bullets: ["结束"] },
    ],
  });

  const markdown = [
    "# 预览验收 Markdown",
    "",
    "## 第一节",
    "",
    "这是第一段正文，用来检查字体、字号、行高与首标题顶部间距。",
    "",
    "这是第二段正文，与上一段保持 20px 间距。",
    "",
    "- 列表项一",
    "- 列表项二",
    "  - 嵌套列表项",
    "",
    "| 项目 | 说明 | 数值 | 备注 | 扩展列一 | 扩展列二 | 扩展列三 | 扩展列四 | 扩展列五 | 扩展列六 | 扩展列七 | 扩展列八 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    "| 智慧平台 | " + "LONG_TABLE_VALUE_".repeat(16) + " | 120 | 已完成 | 数据一 | 数据二 | 数据三 | 数据四 | 数据五 | 数据六 | 数据七 | 数据八 |",
    "",
    "```javascript",
    "const preview = {",
    "  title: '代码块缩进验收',",
    "  values: [1, 2, 3],",
    "  longLine: '这是一段很长很长的代码行内容，用于验证代码块在预览区域内横向滚动而不是把整页撑宽，同时保留缩进和换行。',",
    "};",
    "```",
    "",
    "### 第三节",
    "",
    "末尾段落用于检查滚动到底部时没有额外尾垫。",
    "",
  ].join("\n");

  const byKey: Record<FormatKey, Omit<Fixture, "label">> = {
    md: { key: "md", format: "md", content: markdown, binary: 0 },
    docx: {
      key: "docx", format: "docx", binary: 0,
      content: "# 预览验收 Word 文档\n\n## 第一章\n\n这是 Word 文档的正文段落，用于检查纸张页边距和适宽。\n\n- 列表一\n- 列表二\n\n" +
        Array.from({ length: 18 }, (_, index) => `第 ${index + 1} 段正文用于验证长文档滚动、页面宽度和文字排版。`).join("\n\n"),
    },
    pdf: { key: "pdf", format: "pdf", content: Buffer.from(pdfBytes).toString("base64"), binary: 1 },
    pptx: { key: "pptx", format: "pptx", content: pptxBytes.toString("base64"), binary: 1 },
    xlsx: { key: "xlsx", format: "xlsx", content: Buffer.from(xlsxBytes as ArrayBuffer).toString("base64"), binary: 1 },
    csv: {
      key: "csv", format: "csv", binary: 0,
      content: "项目,金额,备注\n智慧平台,120,\"含,逗号\"\n课程建设,80,\"含\"\"引号\"\"\"\n" +
        Array.from({ length: 20 }, (_, index) => `宽列 ${index + 1},${index * 10},用于验证宽表滚动`).join("\n") + "\n",
    },
    png: { key: "png", format: "png", content: pngBytes.toString("base64"), binary: 1 },
    jpeg: { key: "jpeg", format: "jpeg", content: jpegBytes.toString("base64"), binary: 1 },
    webp: { key: "webp", format: "webp", content: webpBytes.toString("base64"), binary: 1 },
  };
  return formatOrder.map(format => ({ ...byKey[format], label: formatLabels[format] }));
}

function fixtureList(prefix: string, fixtures: Array<Omit<Fixture, "label">>) {
  return fixtures.map(item => ({ ...item, label: `${prefix}-${formatLabels[item.key]}` }));
}

async function addArtifact(store: Store, projects: ProjectStorage, run: string, item: Fixture) {
  const id = randomUUID();
  store.db.prepare("INSERT INTO artifacts(id,run,content,format,binary) VALUES (?,?,?,?,?)")
    .run(id, run, item.content, item.format, item.binary);
  projects.record(id, item.label, item.format);
  store.log(run, "artifact.created", item.label, id, "call-" + item.key);
  await projects.publish(id);
  return id;
}

async function waitPreviewReady(panel: ReturnType<Page["locator"]>, key: FormatKey) {
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-preview-scope", "conversation");
  await expect(panel).toHaveAttribute("data-preview-format", key);
  await expect.poll(async () => panel.evaluate((el, selector) => {
    const host = el.querySelector<HTMLElement>(".artifact-preview-viewer");
    return Boolean(host?.shadowRoot?.querySelector(selector));
  }, readySelector[key]), { timeout: 30_000 }).toBe(true);
  if (key === "docx") {
    await expect.poll(async () => panel.evaluate(el => {
      const root = el.querySelector<HTMLElement>(".artifact-preview-viewer")?.shadowRoot;
      const fit = root?.querySelector<HTMLElement>(".docx-fit-viewer");
      const page = root?.querySelector<HTMLElement>(".docx-flow-frame > section.docx, .docx-page-frame > section.docx");
      if (!fit || !page) return false;
      return fit.scrollWidth <= fit.clientWidth + 1 && Math.abs(page.getBoundingClientRect().width - fit.clientWidth) <= 1.5;
    }), { timeout: 15_000 }).toBe(true);
  }
  if (key === "pdf") {
    await expect.poll(async () => panel.evaluate(el => {
      const root = el.querySelector<HTMLElement>(".artifact-preview-viewer")?.shadowRoot;
      return Boolean(root?.querySelector(".pdfViewer .page"));
    }), { timeout: 15_000 }).toBe(true);
  }
  if (key === "png" || key === "jpeg" || key === "webp") {
    await expect.poll(async () => panel.evaluate(el => {
      const root = el.querySelector<HTMLElement>(".artifact-preview-viewer")?.shadowRoot;
      const img = root?.querySelector<HTMLImageElement>(".image-stage img");
      return Boolean(img?.complete && img.naturalWidth > 0);
    }), { timeout: 15_000 }).toBe(true);
  }
  await panel.page().waitForTimeout(180);
}

async function readMetrics(panel: ReturnType<Page["locator"]>, key: FormatKey) {
  return panel.evaluate((el, format) => {
    const body = el.querySelector<HTMLElement>(".artifact-preview-body")!;
    const host = body.querySelector<HTMLElement>(".artifact-preview-viewer");
    const root = host?.shadowRoot ?? null;
    const rect = (node: Element | null | undefined) => {
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return [r.left, r.top, r.width, r.height] as [number, number, number, number];
    };
    const info = (selector: string) => {
      const node = root?.querySelector<HTMLElement>(selector);
      if (!node) return null;
      const s = getComputedStyle(node);
      return {
        rect: rect(node),
        padding: s.padding,
        paddingLeft: s.paddingLeft,
        paddingRight: s.paddingRight,
        paddingTop: s.paddingTop,
        paddingBottom: s.paddingBottom,
        margin: s.margin,
        border: s.borderTopWidth,
        radius: s.borderTopLeftRadius,
        shadow: s.boxShadow,
        background: s.backgroundColor,
        color: s.color,
        fontFamily: s.fontFamily,
        fontSize: s.fontSize,
        lineHeight: s.lineHeight,
        fontWeight: s.fontWeight,
        boxSizing: s.boxSizing,
      };
    };
    const content = root?.querySelector<HTMLElement>(".file-viewer-web-content");
    const bodyRect = rect(body)!;
    const panelRect = rect(el)!;
    const headerBox = el.querySelector<HTMLElement>("header > strong");
    let formatData: unknown;
    if (format === "md") {
      const article = info(".markdown-body");
      const h1 = info(".markdown-body h1");
      const h2 = info(".markdown-body h2");
      const p = info(".markdown-body p");
      const list = info(".markdown-body ul");
      const table = info(".markdown-body table");
      const pre = info(".markdown-body pre");
      const first = root?.querySelector<HTMLElement>(".markdown-body > :first-child");
      const last = root?.querySelector<HTMLElement>(".markdown-body > :last-child");
      formatData = {
        article, h1, h2, p, list, table, pre,
        firstTop: first?.getBoundingClientRect().top ?? null,
        lastBottom: last?.getBoundingClientRect().bottom ?? null,
        headerLeft: rect(headerBox)?.[0] ?? null,
        tableScroll: table ? [root!.querySelector<HTMLElement>(".markdown-body table")!.scrollWidth, root!.querySelector<HTMLElement>(".markdown-body table")!.clientWidth] : null,
        preScroll: pre ? [root!.querySelector<HTMLElement>(".markdown-body pre")!.scrollWidth, root!.querySelector<HTMLElement>(".markdown-body pre")!.clientWidth] : null,
      };
    } else if (format === "docx") {
      const fit = root?.querySelector<HTMLElement>(".docx-fit-viewer");
      const page = root?.querySelector<HTMLElement>(".docx-flow-frame > section.docx, .docx-page-frame > section.docx");
      formatData = {
        fit: fit ? [fit.scrollWidth, fit.clientWidth, fit.scrollHeight, fit.clientHeight] : null,
        wrapper: info(".docx-wrapper"),
        flow: info(".docx-flow-frame") ?? info(".docx-page-frame"),
        page: info(".docx-flow-frame > section.docx") ?? info(".docx-page-frame > section.docx"),
        pageInnerPadding: page ? getComputedStyle(page).paddingLeft : null,
      };
    } else if (format === "pdf") {
      const pageEl = root?.querySelector<HTMLElement>(".pdfViewer .page");
      const wrapper = root?.querySelector<HTMLElement>(".pdf-wrapper");
      const canvas = pageEl?.querySelector<HTMLElement>("canvas");
      const textLayer = pageEl?.querySelector<HTMLElement>(".textLayer");
      formatData = {
        shell: info(".pdf-shell"),
        wrapper: info(".pdf-wrapper"),
        wrapperClientWidth: wrapper?.clientWidth ?? null,
        viewer: info(".pdfViewer"),
        pageCount: root?.querySelectorAll(".pdfViewer .page").length ?? 0,
        page: info(".pdfViewer .page"),
        canvas: rect(canvas),
        textLayer: rect(textLayer),
        pageClientWidth: pageEl?.clientWidth ?? null,
      };
    } else if (format === "pptx") {
      const shell = root?.querySelector<HTMLElement>(".pptx-viewer-shell");
      const slide = root?.querySelector<HTMLElement>(".flyfish-pptx-content .slide");
      formatData = {
        shell: info(".pptx-viewer-shell"),
        shellClientWidth: shell?.clientWidth ?? null,
        slides: root?.querySelectorAll(".flyfish-pptx-content .slide").length ?? 0,
        slide: info(".flyfish-pptx-content .slide"),
        slideRatio: slide ? slide.getBoundingClientRect().width / slide.getBoundingClientRect().height : null,
      };
    } else if (format === "xlsx" || format === "csv") {
      formatData = {
        wrapper: info(".excel-wrapper"),
        table: info(".table-wrapper"),
        toolbar: info(".excel-wrapper .toolbar"),
        sheetTabs: root?.querySelectorAll(".sheet-tab").length ?? 0,
      };
    } else {
      const image = root?.querySelector<HTMLImageElement>(".image-stage img");
      const imageRect = image?.getBoundingClientRect();
      formatData = {
        viewer: info(".image-viewer"),
        stage: info(".image-stage"),
        img: info(".image-stage img"),
        natural: image ? [image.naturalWidth, image.naturalHeight] : null,
        imageRatio: imageRect && imageRect.height ? imageRect.width / imageRect.height : null,
      };
    }
    return {
      panelRect,
      bodyRect,
      bodyPadding: getComputedStyle(body).padding,
      bodyBackground: getComputedStyle(body).backgroundColor,
      headerStrongRect: rect(headerBox),
      headerStrongFont: headerBox ? [getComputedStyle(headerBox).fontFamily, getComputedStyle(headerBox).fontSize, getComputedStyle(headerBox).lineHeight, getComputedStyle(headerBox).fontWeight] : null,
      sheets: root?.adoptedStyleSheets.length ?? 0,
      shadowMarkers: root?.querySelectorAll("style[data-artifact-preview-conversation]").length ?? 0,
      contentScroll: content ? [content.scrollWidth, content.clientWidth, content.scrollHeight, content.clientHeight] : null,
      shellBackground: root?.querySelector<HTMLElement>(".file-viewer-web-shell") ? getComputedStyle(root!.querySelector<HTMLElement>(".file-viewer-web-shell")!).backgroundColor : null,
      pageOverflow: document.documentElement.scrollWidth - innerWidth,
      formatData,
    };
  }, key);
}

async function assertMetrics(panel: ReturnType<Page["locator"]>, key: FormatKey, metrics: Awaited<ReturnType<typeof readMetrics>>) {
  const body = metrics.bodyRect;
  expect(metrics.bodyPadding).toBe("0px");
  expect(metrics.pageOverflow).toBeLessThanOrEqual(1);
  expect(metrics.contentScroll).not.toBeNull();
  expect(metrics.contentScroll![0]).toBeLessThanOrEqual(metrics.contentScroll![1] + 1);
  expect(metrics.sheets).toBeGreaterThanOrEqual(2);
  expect(metrics.shadowMarkers).toBeLessThanOrEqual(1);
  expect(metrics.headerStrongFont?.[1]).toBe("14px");
  expect(metrics.headerStrongFont?.[2]).toBe("20px");
  expect(metrics.headerStrongFont?.[3]).toBe("600");
  expect(metrics.headerStrongFont?.[0]).toContain("Microsoft YaHei");

  const data = metrics.formatData as Record<string, any>;
  if (key === "md") {
    expect(data.article.paddingLeft).toBe("16px");
    expect(data.article.paddingRight).toBe("16px");
    expect(data.article.paddingTop).toBe("16px");
    expect(data.article.paddingBottom).toBe("16px");
    expect(data.article.border).toBe("0px");
    expect(data.article.radius).toBe("0px");
    expect(data.article.shadow).toBe("none");
    expect(data.article.background).toBe("rgb(255, 255, 255)");
    expect(data.article.color).toBe("rgb(51, 51, 51)");
    expect(data.article.fontFamily).toContain("Microsoft YaHei");
    expect(data.article.fontSize).toBe("14px");
    expect(data.article.lineHeight).toBe("20px");
    expect(data.h1.fontSize).toBe("18px");
    expect(data.h1.lineHeight).toBe("23px");
    expect(data.h1.fontWeight).toBe("700");
    expect(data.h1.border).toBe("0px");
    expect(data.h1.paddingBottom).toBe("0px");
    expect(data.h2.fontSize).toBe("18px");
    expect(data.h2.fontWeight).toBe("600");
    expect(data.p.lineHeight).toBe("20px");
    expect(data.list.fontSize).toBe("14px");
    expect(data.list.lineHeight).toBe("24px");
    expect(data.list.color).toBe("rgb(102, 102, 102)");
    expect(data.table.fontSize).toBe("14px");
    expect(data.table.lineHeight).toBe("22px");
    expect(data.pre.fontSize).toBe("13px");
    expect(data.pre.lineHeight).toBe("22px");
    expect(data.pre.fontFamily).toContain("Consolas");
    expect(Math.abs(data.h1.rect[0] - (body[0] + 16))).toBeLessThanOrEqual(1);
    expect(Math.abs(data.firstTop - (body[1] + 16))).toBeLessThanOrEqual(1);
    expect(Math.abs(data.headerLeft - data.h1.rect[0])).toBeLessThanOrEqual(1);
    expect(data.tableScroll[0]).toBeGreaterThan(data.tableScroll[1]);
    expect(data.preScroll[0]).toBeGreaterThan(data.preScroll[1]);
  } else if (key === "docx") {
    expect(data.wrapper.padding).toBe("0px");
    expect(data.wrapper.background).toBe("rgb(255, 255, 255)");
    expect(data.wrapper.shadow).toBe("none");
    expect(data.page.shadow).toBe("none");
    expect(parseFloat(data.pageInnerPadding)).toBeGreaterThan(0);
    expect(data.fit[0]).toBeLessThanOrEqual(data.fit[1] + 1);
    expect(Math.abs(data.page.rect[2] - data.fit[1])).toBeLessThanOrEqual(1.5);
    expect(Math.abs(data.page.rect[0] - body[0])).toBeLessThanOrEqual(1.5);
    expect(Math.abs(data.page.rect[1] - body[1])).toBeLessThanOrEqual(1.5);
  } else if (key === "pdf") {
    expect(data.viewer.padding).toBe("0px");
    expect(data.page.boxSizing).toBe("content-box");
    expect(data.pageCount).toBeGreaterThanOrEqual(2);
    expect(data.page.rect[2]).toBeLessThanOrEqual(data.wrapperClientWidth + 1);
    expect(data.wrapperClientWidth - data.page.rect[2]).toBeLessThanOrEqual(6);
    expect(Math.abs(data.canvas[2] - data.textLayer[2])).toBeLessThanOrEqual(1.5);
    expect(Math.abs(data.canvas[3] - data.textLayer[3])).toBeLessThanOrEqual(1.5);
    expect(Math.abs(data.canvas[0] - data.textLayer[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(data.canvas[1] - data.textLayer[1])).toBeLessThanOrEqual(1);
    expect(data.shell.background).toBe("rgb(255, 255, 255)");
    expect(data.wrapper.background).toBe("rgb(255, 255, 255)");
  } else if (key === "pptx") {
    expect(data.shell.padding).toBe("0px");
    expect(data.shell.background).toBe("rgb(255, 255, 255)");
    expect(data.slides).toBeGreaterThanOrEqual(3);
    expect(data.slide.shadow).toBe("none");
    expect(data.slideRatio).toBeGreaterThan(1.7);
    expect(data.slideRatio).toBeLessThan(1.85);
    expect(Math.abs(data.slide.rect[2] - data.shellClientWidth)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(data.slide.rect[0] - body[0])).toBeLessThanOrEqual(1.5);
    expect(Math.abs(data.slide.rect[1] - body[1])).toBeLessThanOrEqual(1.5);
  } else if (key === "xlsx" || key === "csv") {
    expect(data.wrapper.padding).toBe("0px");
    expect(Math.abs(data.wrapper.rect[0] - body[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(data.wrapper.rect[1] - body[1])).toBeLessThanOrEqual(1);
    expect(Math.abs(data.wrapper.rect[2] - body[2])).toBeLessThanOrEqual(1);
    expect(Math.abs(data.table.rect[0] - body[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(data.table.rect[1] - body[1])).toBeLessThanOrEqual(1);
    expect(Math.abs(data.table.rect[2] - body[2])).toBeLessThanOrEqual(1);
    expect(data.toolbar.fontFamily).toContain("Microsoft YaHei");
    if (key === "xlsx") expect(data.sheetTabs).toBeGreaterThanOrEqual(2);
  } else {
    expect(data.stage.padding).toBe("0px");
    expect(data.img.shadow).toBe("none");
    const [naturalWidth, naturalHeight] = data.natural;
    const [left, top, width, height] = data.img.rect;
    expect(data.imageRatio).toBeCloseTo(naturalWidth / naturalHeight, 2);
    expect(left).toBeGreaterThanOrEqual(body[0] - 1);
    expect(top).toBeGreaterThanOrEqual(body[1] - 1);
    expect(left + width).toBeLessThanOrEqual(body[0] + body[2] + 1);
    expect(top + height).toBeLessThanOrEqual(body[1] + body[3] + 1);
    if (key === "png") expect(Math.abs(width - body[2])).toBeLessThanOrEqual(1.5);
    if (key === "jpeg") expect(Math.abs(height - body[3])).toBeLessThanOrEqual(1.5);
    if (key === "webp") {
      expect(Math.abs(width - Math.min(600, body[2], body[3]))).toBeLessThanOrEqual(1.5);
    }
  }
}

test("会话页右侧产物预览 P0/P1 九种格式与入口验收", async () => {
  test.setTimeout(300_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-preview-e2e-"));
  const profile = join(root, "profile");
  const ask = join(profile, "ask-space");
  const output = join(root, "output");
  const qaDir = process.env.STEPLUME_ARTIFACT_PREVIEW_QA_DIR;
  if (qaDir) await mkdir(qaDir, { recursive: true });
  await mkdir(ask, { recursive: true });
  await mkdir(output);
  const store = new Store(join(profile, "desktop.sqlite"));
  const projects = new ProjectStorage(store.db, root, profile);
  projects.setDefault(output);
  const workspace = store.workspace(ask, "ask");
  const baseFixtures = await buildFixtures();
  const askTitle = "产物预览聊天验收";
  const doTitle = "产物预览任务验收";
  const askItems = fixtureList("聊天", baseFixtures);
  const doItems = fixtureList("任务", baseFixtures);

  const askSession = store.createSession(workspace, askTitle);
  const askRun = store.begin({
    requestId: randomUUID(), workspace, session: askSession, prompt: "生成九种格式产物",
    bases: [], mode: "ask",
  }, undefined, undefined, undefined, id => projects.bind(id));
  const askIds: string[] = [];
  for (const item of askItems) askIds.push(await addArtifact(store, projects, askRun.id, item));
  store.finish(askRun.id, "completed", askItems.map((item, index) =>
    `[${item.label}](artifact:${askIds[index]})`).join("\n\n"));
  const followRun = store.begin({
    requestId: randomUUID(), workspace, session: askSession, prompt: "后续轮次生成文档",
    bases: [], mode: "ask",
  }, undefined, undefined, undefined, id => projects.bind(id));
  const followItem = {
    ...askItems[0],
    label: "聊天-后续文档",
    content: askItems[0].content.replace("# 预览验收 Markdown", "# 后续轮次文档"),
  };
  const followId = await addArtifact(store, projects, followRun.id, followItem);
  store.finish(followRun.id, "completed", `[聊天-后续文档](artifact:${followId})`);

  const doSession = store.createSession(workspace, doTitle);
  const doRun = store.begin({
    requestId: randomUUID(), workspace, session: doSession, prompt: "生成九种格式产物",
    bases: [], mode: "do",
  }, undefined, undefined, undefined, id => projects.bind(id));
  const doIds: string[] = [];
  for (const item of doItems) doIds.push(await addArtifact(store, projects, doRun.id, item));
  store.finish(doRun.id, "completed", doItems.map((item, index) =>
    `[${item.label}](artifact:${doIds[index]})`).join("\n\n"));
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
      await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
    };
    await resize(1440, 900);
    const openRecent = async (title: string) => {
      await page.locator(".recent-list").getByRole("button", { name: title, exact: true }).click();
      await expect(page.locator(".session .session-bar b")).toHaveText(title);
    };
    const panel = page.locator(".artifact-preview");
    const shot = async (name: string) => {
      if (!qaDir) return;
      await page.bringToFront();
      await page.screenshot({ path: join(qaDir, name) });
    };
    const closePanel = async () => {
      await expect(panel).toBeVisible();
      await panel.getByRole("button", { name: "关闭预览" }).click();
      await expect(panel).toHaveCount(0);
    };

    // 聊天会话：九种格式全部从正文链接打开，并验证后续轮次。
    await openRecent(askTitle);
    for (const item of askItems) {
      const link = page.locator(".turn-result .reply-artifact-link", { hasText: item.label }).first();
      await link.click();
      await waitPreviewReady(panel, item.key);
      const metrics = await readMetrics(panel, item.key);
      await assertMetrics(panel, item.key, metrics);
      await shot(`after-${item.key}-1440.png`);
      await closePanel();
    }
    // 同一会话后续轮次的产物链接。
    await page.locator(".turn-result .reply-artifact-link", { hasText: "聊天-后续文档" }).click();
    await waitPreviewReady(panel, "md");
    await assertMetrics(panel, "md", await readMetrics(panel, "md"));
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);

    // 聊天会话也验证一次产物卡片入口。
    await page.locator(".task-output").first().locator(".task-output-name").click();
    await waitPreviewReady(panel, "md");
    await closePanel();

    // 任务会话：九种格式全部从产物卡片打开。
    await openRecent(doTitle);
    for (const [index, item] of doItems.entries()) {
      await page.locator(".task-output").nth(index).locator(".task-output-name").click();
      await waitPreviewReady(panel, item.key);
      const metrics = await readMetrics(panel, item.key);
      await assertMetrics(panel, item.key, metrics);
      await closePanel();
    }
    // 任务会话也验证一次正文链接入口。
    await page.locator(".turn-result .reply-artifact-link", { hasText: doItems[0].label }).first().click();
    await waitPreviewReady(panel, "md");
    await closePanel();

    // Markdown 左侧响应式留白：439 → 12px，440/441 → 16px；文件名、标题、正文左缘一致。
    await page.locator(".turn-result .reply-artifact-link", { hasText: doItems[0].label }).first().click();
    await waitPreviewReady(panel, "md");
    async function dragToBodyWidth(target: number) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const current = await page.evaluate(() => {
          const p = document.querySelector<HTMLElement>(".artifact-preview")!;
          const b = document.querySelector<HTMLElement>(".artifact-preview-body")!;
          const r = p.querySelector<HTMLElement>(".artifact-preview-resizer")!.getBoundingClientRect();
          return { aside: p.getBoundingClientRect().width, body: b.getBoundingClientRect().width, x: r.left + r.width / 2, y: r.top + 120 };
        });
        if (Math.abs(current.body - target) <= 0.6) break;
        const delta = current.aside - (target + 1);
        await page.mouse.move(current.x, current.y);
        await page.mouse.down();
        await page.mouse.move(current.x + delta, current.y, { steps: 4 });
        await page.mouse.up();
        await page.waitForTimeout(60);
      }
    }
    for (const [target, expectedPadding] of [[439, 12], [440, 16], [441, 16]] as const) {
      await dragToBodyWidth(target);
      await expect.poll(() => page.evaluate(() => document.querySelector<HTMLElement>(".artifact-preview-body")!.getBoundingClientRect().width))
        .toBeCloseTo(target, 1);
      const info = await panel.evaluate(el => {
        const body = el.querySelector<HTMLElement>(".artifact-preview-body")!;
        const host = el.querySelector<HTMLElement>(".artifact-preview-viewer");
        const root = host?.shadowRoot;
        const article = root?.querySelector<HTMLElement>(".markdown-body")!;
        const h1 = root?.querySelector<HTMLElement>(".markdown-body h1")!;
        const strong = el.querySelector<HTMLElement>("header > strong")!;
        const bodyRect = body.getBoundingClientRect();
        const articleStyle = getComputedStyle(article);
        return {
          bodyLeft: bodyRect.left,
          bodyWidth: bodyRect.width,
          articleLeft: article.getBoundingClientRect().left,
          h1Left: h1.getBoundingClientRect().left,
          strongLeft: strong.getBoundingClientRect().left,
          paddingLeft: articleStyle.paddingLeft,
          paddingTop: articleStyle.paddingTop,
          paddingRight: articleStyle.paddingRight,
          paddingBottom: articleStyle.paddingBottom,
          articleTop: article.getBoundingClientRect().top,
          h1Top: h1.getBoundingClientRect().top,
          bodyTop: bodyRect.top,
        };
      });
      expect(info.bodyWidth).toBeCloseTo(target, 0);
      expect(info.paddingLeft).toBe(`${expectedPadding}px`);
      expect(info.paddingTop).toBe(`${expectedPadding}px`);
      expect(info.paddingRight).toBe(`${expectedPadding}px`);
      expect(info.paddingBottom).toBe(`${expectedPadding}px`);
      expect(Math.abs(info.h1Left - info.bodyLeft - expectedPadding)).toBeLessThanOrEqual(1);
      expect(Math.abs(info.strongLeft - info.h1Left)).toBeLessThanOrEqual(1);
      expect(Math.abs(info.h1Top - info.bodyTop - expectedPadding)).toBeLessThanOrEqual(1);
      await shot(`after-md-${target}.png`);
    }
    // 连续切换文件：不关闭预览直接切到 Word，样式只挂一份，再关闭。
    await page.locator(".turn-result .reply-artifact-link", { hasText: doItems[1].label }).first().click();
    await waitPreviewReady(panel, "docx");
    const switched = await readMetrics(panel, "docx");
    await assertMetrics(panel, "docx", switched);
    await closePanel();

    // 拖窄后 PDF / PPTX / 三种图片仍需按实际可用宽度重新适宽。
    for (const index of [2, 3, 6, 7, 8]) {
      const item = doItems[index];
      await page.locator(".turn-result .reply-artifact-link", { hasText: item.label }).first().click();
      await waitPreviewReady(panel, item.key);
      const narrowMetrics = await readMetrics(panel, item.key);
      await assertMetrics(panel, item.key, narrowMetrics);
      await closePanel();
    }

    // PDF 手动放大后拖宽预览不覆盖用户缩放；点击查看器适宽按钮后重新精确贴合。
    await page.locator(".turn-result .reply-artifact-link", { hasText: doItems[2].label }).first().click();
    await waitPreviewReady(panel, "pdf");
    const pdfScale = () => panel.evaluate(el => {
      const root = el.querySelector<HTMLElement>(".artifact-preview-viewer")?.shadowRoot;
      return Number(getComputedStyle(root!.querySelector<HTMLElement>(".pdfViewer")!).getPropertyValue("--scale-factor"));
    });
    const baseScale = await pdfScale();
    expect(await panel.evaluate(el => {
      const root = el.querySelector<HTMLElement>(".artifact-preview-viewer")?.shadowRoot;
      const button = root?.querySelector<HTMLElement>('button[aria-label="放大"]');
      button?.click();
      return Boolean(button);
    })).toBe(true);
    await expect.poll(() => pdfScale()).toBeGreaterThan(baseScale + 0.05);
    const zoomedScale = await pdfScale();
    await dragToBodyWidth(520);
    await page.waitForTimeout(350);
    expect(await pdfScale()).toBeCloseTo(zoomedScale, 2);
    await panel.evaluate(el => {
      const root = el.querySelector<HTMLElement>(".artifact-preview-viewer")?.shadowRoot;
      root?.querySelector<HTMLElement>(".pdf-scale-button")?.click();
    });
    await expect.poll(async () => panel.evaluate(el => {
      const root = el.querySelector<HTMLElement>(".artifact-preview-viewer")?.shadowRoot;
      const wrapper = root?.querySelector<HTMLElement>(".pdf-wrapper");
      const page = root?.querySelector<HTMLElement>(".pdfViewer .page");
      if (!wrapper || !page) return false;
      const width = page.getBoundingClientRect().width;
      return width <= wrapper.clientWidth + 1 && wrapper.clientWidth - width <= 6;
    }), { timeout: 10_000 }).toBe(true);
    await closePanel();

    // 窄窗口与隐藏侧栏场景下 Markdown 仍保持 12px 左距且无横向溢出。
    await resize(1024, 760);
    await page.locator(".turn-result .reply-artifact-link", { hasText: doItems[0].label }).first().click();
    await waitPreviewReady(panel, "md");
    const narrow = await panel.evaluate(el => {
      const body = el.querySelector<HTMLElement>(".artifact-preview-body")!;
      const root = el.querySelector<HTMLElement>(".artifact-preview-viewer")?.shadowRoot;
      const article = root?.querySelector<HTMLElement>(".markdown-body")!;
      return { bodyWidth: body.getBoundingClientRect().width, paddingLeft: getComputedStyle(article).paddingLeft, overflow: document.documentElement.scrollWidth - innerWidth };
    });
    expect(narrow.bodyWidth).toBeLessThan(440);
    expect(narrow.paddingLeft).toBe("12px");
    expect(narrow.overflow).toBeLessThanOrEqual(1);
    await shot("after-md-1024.png");
    await closePanel();
    await resize(900, 700);
    await page.locator(".turn-result .reply-artifact-link", { hasText: doItems[0].label }).first().click();
    await waitPreviewReady(panel, "md");
    const hidden = await panel.evaluate(el => {
      const root = el.querySelector<HTMLElement>(".artifact-preview-viewer")?.shadowRoot;
      const article = root?.querySelector<HTMLElement>(".markdown-body")!;
      return { paddingLeft: getComputedStyle(article).paddingLeft, overflow: document.documentElement.scrollWidth - innerWidth };
    });
    expect(hidden.paddingLeft).toBe("12px");
    expect(hidden.overflow).toBeLessThanOrEqual(1);
    await shot("after-md-900.png");
    await closePanel();
    await resize(1440, 900);

    // 深色模式：九种格式统一深色外壳；Markdown 正文/标题/列表/代码/链接跟随项目变量。
    await page.evaluate(() => localStorage.setItem("steplume-theme", "dark"));
    await page.reload();
    await page.locator(".app-body").waitFor();
    await openRecent(doTitle);
    for (const [index, item] of doItems.entries()) {
      await page.locator(".task-output").nth(index).locator(".task-output-name").click();
      await waitPreviewReady(panel, item.key);
      if (item.key === "md") {
        const dark = await panel.evaluate(el => {
          const root = el.querySelector<HTMLElement>(".artifact-preview-viewer")?.shadowRoot;
          const article = root?.querySelector<HTMLElement>(".markdown-body")!;
          const h1 = root?.querySelector<HTMLElement>(".markdown-body h1")!;
          const list = root?.querySelector<HTMLElement>(".markdown-body ul")!;
          const code = root?.querySelector<HTMLElement>(".markdown-body pre")!;
          const style = getComputedStyle(article);
          return {
            bodyBg: style.backgroundColor,
            bodyColor: style.color,
            h1Color: getComputedStyle(h1).color,
            listColor: getComputedStyle(list).color,
            codeBg: getComputedStyle(code).backgroundColor,
            panelBg: getComputedStyle(el).backgroundColor,
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        });
        expect(dark.bodyBg).toBe("rgb(30, 31, 35)");
        expect(dark.bodyColor).toBe("rgb(230, 231, 233)");
        expect(dark.h1Color).toBe("rgb(230, 231, 233)");
        expect(dark.listColor).toBe("rgb(159, 163, 169)");
        expect(dark.codeBg).toBe("rgb(38, 39, 43)");
        expect(dark.panelBg).toBe("rgb(30, 31, 35)");
        expect(dark.overflow).toBeLessThanOrEqual(1);
      } else {
        const shell = await panel.evaluate(el => {
          const root = el.querySelector<HTMLElement>(".artifact-preview-viewer")?.shadowRoot;
          const shell = root?.querySelector<HTMLElement>(".file-viewer-web-shell");
          const content = root?.querySelector<HTMLElement>(".file-viewer-web-content");
          return {
            shellBg: shell ? getComputedStyle(shell).backgroundColor : null,
            contentBg: content ? getComputedStyle(content).backgroundColor : null,
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        });
        expect(shell.shellBg).toBe("rgb(30, 31, 35)");
        expect(shell.contentBg).toBe("rgb(30, 31, 35)");
        expect(shell.overflow).toBeLessThanOrEqual(1);
      }
      await shot(`after-${item.key}-dark.png`);
      await closePanel();
    }
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8 }).catch(() => undefined);
  }
});
