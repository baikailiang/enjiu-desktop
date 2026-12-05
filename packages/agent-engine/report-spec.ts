type Table = { columns: string[]; rows: string[][] };

export type PdfReport = {
  title: string;
  subtitle?: string;
  sections: Array<{ title?: string; paragraphs: string[]; bullets: string[]; table?: Table }>;
  sources: string[];
};

export type PptxReport = {
  title: string;
  slides: Array<
    | { layout: "cover"; title: string; subtitle?: string }
    | { layout: "bullets" | "summary"; title: string; bullets: string[] }
    | { layout: "table"; title: string; table: Table }
  >;
};

function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error(`${field}必须是对象`);
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, limit: number, required = true) {
  if (typeof value !== "string") throw Error(`${field}必须是文字`);
  const clean = value.replace(/[^\P{Cc}\n\r\t]/gu, "").trim();
  if ((required && !clean) || clean.length > limit) throw Error(`${field}须为${required ? " 1 至" : "最多"} ${limit} 字`);
  return clean;
}

function list<T>(value: unknown, field: string, limit: number, parse: (item: unknown) => T, required = false): T[] {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value) || (required && !value.length) || value.length > limit)
    throw Error(`${field}须有${required ? " 1 至" : "最多"} ${limit} 项`);
  return value.map(parse);
}

function spec(content: string) {
  if (content.length > 160000) throw Error("成果内容过长，请缩短或拆分");
  let value: unknown;
  try { value = JSON.parse(content); } catch { throw Error("成果参数不是有效的 JSON"); }
  return object(value, "成果参数");
}

function table(value: unknown, slide = false): Table {
  const input = object(value, "表格");
  const columns = list(input.columns, "表头", slide ? 6 : 8, item => text(item, "列名", slide ? 36 : 80), true);
  const rows = list(input.rows, "表格行", slide ? 120 : 400, raw => {
    if (!Array.isArray(raw) || raw.length !== columns.length) throw Error("每行单元格数须与表头相同");
    return raw.map(cell => text(typeof cell === "number" && Number.isFinite(cell) ? String(cell) : cell ?? "", "单元格", slide ? 60 : 240, false));
  }, true);
  return { columns, rows };
}

export function parsePdfReport(content: string): PdfReport {
  const input = spec(content);
  return {
    title: text(input.title, "PDF 标题", 120),
    subtitle: input.subtitle === undefined ? undefined : text(input.subtitle, "副标题", 200),
    sections: list(input.sections, "章节", 40, raw => {
      const section = object(raw, "章节");
      const paragraphs = list(section.paragraphs, "正文段落", 20, value => text(value, "正文段落", 3500));
      const bullets = list(section.bullets, "要点", 30, value => text(value, "要点", 600));
      const grid = section.table === undefined ? undefined : table(section.table);
      if (!paragraphs.length && !bullets.length && !grid) throw Error("章节需要正文、要点或表格");
      return { title: section.title === undefined ? undefined : text(section.title, "章节标题", 120), paragraphs, bullets, table: grid };
    }, true),
    sources: list(input.sources, "来源说明", 30, value => text(value, "来源说明", 450)),
  };
}

export function parsePptxReport(content: string): PptxReport {
  const input = spec(content);
  return {
    title: text(input.title, "演示文稿标题", 80),
    slides: list(input.slides, "幻灯片", 40, (raw): PptxReport["slides"][number] => {
      const slide = object(raw, "幻灯片");
      const title = text(slide.title, "幻灯片标题", 64).replace(/\s+/g, " ");
      switch (slide.layout) {
        case "cover":
          return { layout: "cover", title, subtitle: slide.subtitle === undefined ? undefined : text(slide.subtitle, "副标题", 150).replace(/\s+/g, " ") };
        case "table":
          return { layout: "table", title, table: table(slide.table, true) };
        case "bullets":
        case "summary":
          return { layout: slide.layout, title, bullets: list(slide.bullets, "幻灯片要点", 18, value => text(value, "要点", 440), true) };
        default: throw Error("幻灯片版式须为 cover、bullets、table 或 summary");
      }
    }, true),
  };
}
