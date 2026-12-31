import { BrowserWindow } from "electron";
import type { PdfReport } from "../../packages/agent-engine/report-spec";
import type { MarkdownDocument, ResolvedMarkdownImage } from "../../packages/agent-engine/markdown-document";
import { renderMarkdownPdfHtml } from "../../packages/agent-engine/markdown-to-pdf";

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function list(items: string[]) {
  return items.length ? `<ul>${items.map(item => `<li>${escape(item)}</li>`).join("")}</ul>` : "";
}

function reportMarkup(report: PdfReport) {
  const heading = `<header><h1>${escape(report.title)}</h1>${report.subtitle ? `<p>${escape(report.subtitle)}</p>` : ""}</header>`;
  const rows = (items: string[], tag: "th" | "td") => `<tr>${items.map(item => `<${tag}>${escape(item)}</${tag}>`).join("")}</tr>`;
  const sections = report.sections.map(section => {
    const table = section.table;
    const grid = table ? `<table><thead>${rows(table.columns, "th")}</thead><tbody>${table.rows.map(row => rows(row, "td")).join("")}</tbody></table>` : "";
    return `<section>${section.title ? `<h2>${escape(section.title)}</h2>` : ""}${section.paragraphs.map(value => `<p>${escape(value)}</p>`).join("")}${list(section.bullets)}${grid}</section>`;
  }).join("");
  return heading + sections + (report.sources.length ? `<section class="sources"><h2>来源说明</h2>${list(report.sources)}</section>` : "");
}

async function printHtml(template: string, title: string, html: string): Promise<Buffer> {
  const window = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", event => event.preventDefault());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error("PDF 排版超时，请重试保存")), 30000);
  });
  async function render() {
    await window.loadFile(template);
    const fontReady: boolean = await contents.executeJavaScript(`(async () => {
      document.title = ${JSON.stringify(title)};
      const report = document.getElementById('report');
      report.innerHTML = ${JSON.stringify(html)};
      report.getBoundingClientRect();
      await document.fonts.ready;
      const images = Array.from(document.images);
      await Promise.all(images.map(img => img.complete ? Promise.resolve() : new Promise(resolve => {
        img.onload = () => resolve();
        img.onerror = () => resolve();
      })));
      const faces = Array.from(document.fonts);
      return faces.some(face => face.status === 'loaded') && !faces.some(face => face.status === 'error');
    })()`);
    if (!fontReady) throw Error("PDF 中文字体加载失败，请检查当前安装的应用文件");
    return contents.printToPDF({
      pageSize: "A4", printBackground: true, displayHeaderFooter: true,
      margins: { top: 0.65, bottom: 0.72, left: 0.68, right: 0.68 },
      headerTemplate: "<span></span>",
      footerTemplate: '<div style="width:100%;text-align:center;color:#52655f;font:9px sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
  }
  try {
    return await Promise.race([render(), timeout]);
  } finally {
    clearTimeout(timer);
    if (!window.isDestroyed()) window.destroy();
  }
}

export async function printPdfReport(template: string, report: PdfReport): Promise<Buffer> {
  return printHtml(template, report.title, reportMarkup(report));
}

export async function printMarkdownPdf(
  template: string,
  document: MarkdownDocument,
  options: { title?: string; images?: Map<string, ResolvedMarkdownImage> } = {},
): Promise<Buffer> {
  const html = renderMarkdownPdfHtml(document, { images: options.images });
  return printHtml(template, options.title || document.title || "文档", html);
}
