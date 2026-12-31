import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type FileChild,
  type ParagraphChild,
} from "docx";
import {
  imagePlaceholder,
  safeLinkUrl,
  stringifyMarkdownInlines,
  type MarkdownBlock,
  type MarkdownDocument,
  type MarkdownInline,
  type ResolvedMarkdownImage,
} from "./markdown-document";

export interface MarkdownWordOptions {
  images?: Map<string, ResolvedMarkdownImage>;
  warnings?: string[];
}

type RunFormat = {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  color?: string;
  underline?: { type: "single" };
};

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
];

const MAX_IMAGE_WIDTH = 560;

function imageRuns(
  image: Extract<MarkdownInline, { type: "image" }>,
  images: Map<string, ResolvedMarkdownImage>,
  warnings: string[],
): ParagraphChild[] {
  const resolved = images.get(image.url);
  if (!resolved) return [new TextRun({ text: imagePlaceholder(image.alt, image.url), color: "7A5A34" })];
  if (resolved.mime === "image/webp") {
    warnings.push("图片「" + (image.alt.trim() || "图片") + "」的 WebP 格式无法嵌入 Word，已保留说明。");
    return [new TextRun({ text: imagePlaceholder(image.alt, image.url), color: "7A5A34" })];
  }
  const type = resolved.mime === "image/jpeg" ? "jpg" : resolved.mime === "image/png" ? "png" : "gif";
  const naturalWidth = resolved.width && resolved.width > 0 ? resolved.width : 480;
  const naturalHeight = resolved.height && resolved.height > 0 ? resolved.height : 320;
  const scale = Math.min(1, MAX_IMAGE_WIDTH / naturalWidth);
  return [new ImageRun({
    type,
    data: resolved.data,
    transformation: {
      width: Math.max(1, Math.round(naturalWidth * scale)),
      height: Math.max(1, Math.round(naturalHeight * scale)),
    },
    altText: {
      name: image.alt || "图片",
      description: image.title || image.alt || "",
      title: image.title || image.alt || "图片",
    },
  })];
}

function inlineRuns(
  inlines: MarkdownInline[],
  format: RunFormat,
  images: Map<string, ResolvedMarkdownImage>,
  warnings: string[],
): ParagraphChild[] {
  const result: ParagraphChild[] = [];
  for (const node of inlines) {
    switch (node.type) {
      case "text":
        if (node.value) result.push(new TextRun({ text: node.value, ...format }));
        break;
      case "break":
        result.push(new TextRun({ break: 1 }));
        break;
      case "strong":
        result.push(...inlineRuns(node.children, { ...format, bold: true }, images, warnings));
        break;
      case "emphasis":
        result.push(...inlineRuns(node.children, { ...format, italics: true }, images, warnings));
        break;
      case "delete":
        result.push(...inlineRuns(node.children, { ...format, strike: true }, images, warnings));
        break;
      case "inlineCode":
        result.push(new TextRun({
          text: node.value,
          font: "Consolas",
          size: 19,
          shading: { type: ShadingType.CLEAR, color: "auto", fill: "F2F3F4" },
          ...format,
        }));
        break;
      case "link": {
        const url = safeLinkUrl(node.url);
        const children = inlineRuns(node.children, { ...format, color: "1764C0", underline: { type: "single" as const } }, images, warnings);
        if (url) result.push(new ExternalHyperlink({ link: url, children: children as TextRun[] }));
        else result.push(...children);
        break;
      }
      case "image":
        result.push(...imageRuns(node, images, warnings));
        break;
    }
  }
  if (!result.length) result.push(new TextRun({ text: "" }));
  return result;
}

interface ListContext {
  ordered: boolean;
  level: number;
  reference?: string;
}

interface ConversionContext {
  list?: ListContext;
  quoteDepth: number;
  numbering: Array<{ reference: string; levels: Array<{ level: number; format: string; text: string; start?: number; alignment?: string }> }>;
  orderedSerial: number;
  images: Map<string, ResolvedMarkdownImage>;
  warnings: string[];
}

function orderedLevels(start = 1) {
  return Array.from({ length: 6 }, (_, level) => ({
    level,
    format: LevelFormat.DECIMAL,
    text: `%${level + 1}.`,
    ...(level === 0 ? { start } : {}),
    alignment: AlignmentType.START,
  }));
}

function newOrderedReference(ctx: ConversionContext, start = 1) {
  const reference = "md-ordered-" + (++ctx.orderedSerial);
  ctx.numbering.push({ reference, levels: orderedLevels(start) });
  return reference;
}

function paragraphOptions(ctx: ConversionContext, list?: ListContext) {
  const quote = ctx.quoteDepth > 0;
  return {
    ...(list
      ? list.ordered && list.reference
        ? { numbering: { reference: list.reference, level: Math.min(5, list.level) } }
        : { bullet: { level: Math.min(5, list.level) } }
      : {}),
    ...(quote
      ? {
          indent: { left: 360 + ctx.quoteDepth * 240 + (list ? list.level * 300 : 0) },
          border: { left: { style: BorderStyle.SINGLE, size: 12, color: "C2D3CB", space: 10 } },
        }
      : {}),
  };
}

function convertBlocks(blocks: MarkdownBlock[], ctx: ConversionContext, parentList?: ListContext): FileChild[] {
  const children: FileChild[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "heading": {
        const level = Math.min(5, parentList?.level ?? 0);
        children.push(new Paragraph({
          heading: parentList ? undefined : HEADINGS[block.depth - 1],
          ...paragraphOptions(ctx, parentList ? { ...parentList, level } : undefined),
          spacing: { before: block.depth === 1 ? 240 : 200, after: 120 },
          keepNext: true,
          children: inlineRuns(block.inlines, {}, ctx.images, ctx.warnings),
        }));
        break;
      }
      case "paragraph":
        children.push(new Paragraph({
          ...paragraphOptions(ctx, parentList),
          spacing: { after: 120, line: 360 },
          children: inlineRuns(block.inlines, {}, ctx.images, ctx.warnings),
        }));
        break;
      case "blockquote":
        ctx.quoteDepth++;
        try {
          children.push(...convertBlocks(block.blocks, ctx, parentList));
        } finally {
          ctx.quoteDepth--;
        }
        break;
      case "code": {
        const lines = block.value.replace(/\r\n?/g, "\n").split("\n");
        const level = parentList?.level ?? 0;
        lines.forEach((line, index) => {
          children.push(new Paragraph({
            ...(parentList
              ? paragraphOptions(ctx, { ...parentList, level })
              : ctx.quoteDepth > 0 ? paragraphOptions(ctx) : {}),
            spacing: { after: 0, line: 260, ...(index === lines.length - 1 ? { after: 160 } : {}) },
            shading: { type: ShadingType.CLEAR, color: "auto", fill: "F5F6F7" },
            children: [new TextRun({ text: line || " ", font: "Consolas", size: 18 })],
          }));
        });
        break;
      }
      case "list": {
        const level = (parentList?.level ?? -1) + 1;
        const reference = block.ordered ? newOrderedReference(ctx, block.start ?? 1) : undefined;
        for (const item of block.items) {
          const itemList = { ordered: block.ordered, level, reference };
          let first = true;
          for (const itemBlock of item) {
            if (first && (itemBlock.type === "paragraph" || itemBlock.type === "heading")) {
              children.push(new Paragraph({
                ...paragraphOptions(ctx, itemList),
                spacing: { after: 80, line: 320 },
                children: inlineRuns(itemBlock.inlines, {}, ctx.images, ctx.warnings),
              }));
              first = false;
            } else {
              children.push(...convertBlocks([itemBlock], ctx, itemList));
              first = false;
            }
          }
          if (item.length === 0) {
            children.push(new Paragraph({
              ...paragraphOptions(ctx, itemList),
              spacing: { after: 80, line: 320 },
              children: [new TextRun({ text: "" })],
            }));
          }
        }
        break;
      }
      case "table": {
        const columnCount = Math.max(block.header.length, ...block.rows.map(row => row.length), 1);
        const cell = (inlines: MarkdownInline[], header: boolean, align?: "left" | "center" | "right" | null) =>
          new TableCell({
            shading: header ? { type: ShadingType.CLEAR, color: "auto", fill: "EBF2EE" } : undefined,
            margins: { top: 80, bottom: 80, left: 100, right: 100 },
            children: [new Paragraph({
              alignment: align === "center" ? AlignmentType.CENTER
                : align === "right" ? AlignmentType.RIGHT : AlignmentType.LEFT,
              spacing: { after: 0, line: 280 },
              children: inlineRuns(inlines, header ? { bold: true } : {}, ctx.images, ctx.warnings),
            })],
          });
        const makeRow = (cells: MarkdownInline[][], header: boolean) =>
          new TableRow({
            tableHeader: header,
            children: Array.from({ length: columnCount }, (_, index) =>
              cell(cells[index] ?? [], header, block.align?.[index])),
          });
        children.push(new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: {
            top: { style: BorderStyle.SINGLE, size: 4, color: "CCD9D2" },
            bottom: { style: BorderStyle.SINGLE, size: 4, color: "CCD9D2" },
            left: { style: BorderStyle.SINGLE, size: 4, color: "CCD9D2" },
            right: { style: BorderStyle.SINGLE, size: 4, color: "CCD9D2" },
            insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: "D7E2DC" },
            insideVertical: { style: BorderStyle.SINGLE, size: 4, color: "D7E2DC" },
          },
          rows: [makeRow(block.header, true), ...block.rows.map(row => makeRow(row, false))],
        }));
        children.push(new Paragraph({ spacing: { after: 80 }, children: [new TextRun({ text: "" })] }));
        break;
      }
      case "hr":
        children.push(new Paragraph({
          spacing: { before: 120, after: 120 },
          border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "CCCCCC", space: 1 } },
          children: [new TextRun({ text: "" })],
        }));
        break;
    }
  }
  return children;
}

export async function markdownToDocx(document: MarkdownDocument, options: MarkdownWordOptions = {}): Promise<Buffer> {
  const ctx: ConversionContext = {
    quoteDepth: 0,
    numbering: [],
    orderedSerial: 0,
    images: options.images ?? new Map(),
    warnings: options.warnings ?? [],
  };
  const children = convertBlocks(document.blocks, ctx);
  if (!children.length) throw Error("文档没有可导出的正文内容");
  return Packer.toBuffer(new Document({
    ...(ctx.numbering.length ? { numbering: { config: ctx.numbering as any } } : {}),
    styles: {
      default: {
        document: {
          run: {
            font: { ascii: "Calibri", eastAsia: "Microsoft YaHei", hAnsi: "Calibri" },
            size: 21,
            color: "1F2933",
          },
          paragraph: {
            spacing: { line: 360, after: 120 },
          },
        },
      },
    },
    sections: [{
      properties: {
        page: {
          size: { width: 11906, height: 16838 },
          margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 },
        },
      },
      children,
    }],
  }));
}

export function markdownDocumentText(document: MarkdownDocument) {
  return document.plainText || stringifyMarkdownInlines([]);
}
