import PptxGenJS from "pptxgenjs";
import type { PptxReport } from "./report-spec";

const fontFace = "Microsoft YaHei";
const ink = "203330";
const accent = "246151";
const x = 0.8;
const width = 11.73;
const bodyY = 2.02;
const bodyHeight = 4.64;

// Use fixed, conservative line widths so Chinese text does not depend on the receiving machine's wrap.
function wrap(text: string, limit: number) {
  return text.split(/\r?\n/).flatMap(paragraph => {
    const lines: string[] = [];
    let line = "", used = 0;
    for (const unit of paragraph.match(/[\x21-\x7e]+|[^\S\r\n]+|./gu) ?? []) {
      const chars = Array.from(unit);
      const units = chars.reduce((sum, char) => sum + (/^[\x00-\x7f]$/.test(char) ? 0.65 : 1), 0);
      if (used && used + units > limit) { lines.push(line.trimEnd()); line = ""; used = 0; }
      for (const char of chars) {
        const advance = /^[\x00-\x7f]$/.test(char) ? 0.65 : 1;
        if (used && used + advance > limit) { lines.push(line.trimEnd()); line = ""; used = 0; }
        if (!line && char === " ") continue;
        line += char;
        used += advance;
      }
    }
    lines.push(line.trimEnd());
    return lines;
  });
}

export async function buildPptxReport(report: PptxReport): Promise<Buffer> {
  const deck = new PptxGenJS();
  deck.layout = "LAYOUT_WIDE";
  deck.title = report.title;
  deck.author = "Steplume Desktop";
  let page = 0;

  function newSlide(title: string, continuation = false, isSummary = false, cover = false) {
    if (++page > 120) throw Error("排版后超过 120 页幻灯片，请缩短或拆分演示稿");
    const slide = deck.addSlide();
    slide.background = { color: cover ? "F0F6F3" : "FFFFFF" };
    slide.addShape(deck.ShapeType.rect, { x, y: 0.46, w: 0.55, h: 0.05, line: { color: accent, transparency: 100 }, fill: { color: accent } });
    if (!cover) {
      const heading = wrap(title, 32).join("\n");
      slide.addText(heading, { x, y: 0.66, w: width, h: 1.3, fontFace, fontSize: 27, bold: true, color: ink, margin: 0, valign: "top", breakLine: false });
      if (continuation || isSummary) slide.addText(continuation ? "续页" : "总结", {
        x: 11.43, y: 0.33, w: 1.1, h: 0.3, fontFace, fontSize: 10, color: accent, align: "right", margin: 0,
      });
    }
    slide.addText(String(page), { x: 11.8, y: 6.98, w: 0.73, h: 0.23, align: "right", fontFace, fontSize: 10, color: "5A7069", margin: 0 });
    return slide;
  }

  for (const item of report.slides) {
    if (item.layout === "cover") {
      const slide = newSlide(item.title, false, false, true);
      slide.addText(wrap(item.title, 23).join("\n"), { x, y: 1.65, w: width, h: 2.5, fontFace, fontSize: 38, bold: true, color: ink, margin: 0, valign: "top" });
      if (item.subtitle) slide.addText(wrap(item.subtitle, 46).join("\n"), { x, y: 4.45, w: width, h: 1.8, fontFace, fontSize: 20, color: accent, margin: 0, valign: "top" });
      continue;
    }
    if (item.layout === "table") {
      const limit = Math.floor(63 / item.table.columns.length);
      const headers = item.table.columns.map(cell => wrap(cell, limit));
      const rows = item.table.rows.map(row => row.map(cell => wrap(cell, limit)));
      const height = (cells: string[][]) => Math.max(.4, .15 + Math.max(...cells.map(cell => cell.length)) * .26);
      for (let offset = 0; offset < rows.length;) {
        let take = 0, rowHeight = height(headers);
        for (const row of rows.slice(offset)) {
          const nextHeight = Math.max(rowHeight, height(row));
          if ((take + 2) * nextHeight > bodyHeight) break;
          rowHeight = nextHeight;
          take++;
        }
        if (!take) throw Error("表格单元格无法放入一页，请精简文字或减少列数");
        const slide = newSlide(item.title, offset > 0);
        slide.addTable([
          headers.map(cell => ({ text: cell.join("\n"), options: { bold: true, fill: { color: "E1EDE7" } } })),
          ...rows.slice(offset, offset + take).map(row => row.map(cell => ({ text: cell.join("\n") }))),
        ], { x, y: bodyY, w: width, rowH: rowHeight, fontFace, fontSize: 13, color: ink,
          margin: 5, border: { type: "solid", pt: .5, color: "B8CCC2" }, valign: "middle", autoPage: false });
        offset += take;
      }
      continue;
    }
    let slide = newSlide(item.title, false, item.layout === "summary"), y = bodyY;
    for (const point of item.bullets) {
      const lines = wrap(point, 40);
      for (let offset = 0; offset < lines.length;) {
        const remaining = Math.floor((bodyY + bodyHeight - y - .18) / .39);
        if (remaining < Math.min(2, lines.length - offset)) {
          slide = newSlide(item.title, true, item.layout === "summary");
          y = bodyY;
          continue;
        }
        const count = Math.min(remaining, lines.length - offset);
        const height = count * .39 + .12;
        if (!offset) slide.addText("•", { x, y, w: .22, h: .39, fontFace, fontSize: 19, color: accent, margin: 0, valign: "top" });
        slide.addText(lines.slice(offset, offset + count).join("\n"), {
          x: x + .29, y, w: width - .29, h: height, fontFace, fontSize: 19, color: ink, margin: 0, valign: "top",
        });
        offset += count;
        y += height + .07;
      }
    }
  }
  return Buffer.from(await deck.write({ outputType: "nodebuffer", compression: true }) as Buffer);
}
