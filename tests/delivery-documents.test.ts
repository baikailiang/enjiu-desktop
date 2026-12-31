import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { classifyCapabilityIntent } from "../apps/desktop/capability-intent";
import {
  normalizeDeliveryIntent,
  resolveDeliveryPolicy,
} from "../packages/agent-engine/delivery-policy";
import {
  containsUnresolvedTableReference,
  resolveDocumentContent,
} from "../packages/agent-engine/document-content";
import {
  parseMarkdownDocument,
  resolveMarkdownImages,
} from "../packages/agent-engine/markdown-document";
import { markdownToDocx } from "../packages/agent-engine/markdown-to-word";
import { renderMarkdownPdfHtml } from "../packages/agent-engine/markdown-to-pdf";

test("交付意图白名单校验与优先级策略", () => {
  assert.deepEqual(normalizeDeliveryIntent({
    mode: "document", formats: ["md", "docx", "exe", "md"], explicitFormat: true, useTemplate: false,
  }), { mode: "document", formats: ["md", "docx"], explicitFormat: true });
  assert.equal(normalizeDeliveryIntent({ mode: "unknown", formats: ["md"] }), undefined);
  assert.deepEqual(normalizeDeliveryIntent({ mode: "chat", formats: ["docx"], explicitFormat: true }),
    { mode: "chat", explicitFormat: false });

  assert.equal(resolveDeliveryPolicy({ delivery: { mode: "chat" } }).source, "chat");
  const explicit = resolveDeliveryPolicy({
    delivery: { mode: "document", formats: ["docx"], explicitFormat: true },
  });
  assert.deepEqual(explicit.formats, ["docx"]);
  assert.equal(explicit.source, "explicit");

  const multi = resolveDeliveryPolicy({
    delivery: { mode: "document", formats: ["md", "docx"], explicitFormat: true },
  });
  assert.deepEqual(multi.formats, ["md", "docx"]);

  const defaultMarkdown = resolveDeliveryPolicy({ delivery: { mode: "document" } });
  assert.equal(defaultMarkdown.source, "default-markdown");
  assert.deepEqual(defaultMarkdown.formats, ["md"]);
  assert.equal(defaultMarkdown.requiresFile, true);

  const edit = resolveDeliveryPolicy({
    delivery: { mode: "edit" },
    previousArtifacts: [{ format: "md", title: "旧文档" }, { format: "docx", title: "更早文档" }],
  });
  assert.equal(edit.source, "edit");
  assert.deepEqual(edit.formats, ["md"]);

  const template = resolveDeliveryPolicy({
    delivery: { mode: "document", formats: ["docx"], explicitFormat: true, useTemplate: true },
    expert: { wordTemplate: "报价模板.docx" },
  });
  assert.equal(template.useTemplate, true);
  assert.equal(template.template, "报价模板.docx");

  const conflict = resolveDeliveryPolicy({
    delivery: { mode: "document", formats: ["md"], explicitFormat: true, useTemplate: true },
    expert: { wordTemplate: "报价模板.docx" },
  });
  assert.equal(conflict.source, "conflict");
  assert.match(conflict.conflict ?? "", /Word 模板.*Markdown/);

  const expertWord = resolveDeliveryPolicy({ expert: { wordTemplate: "报价模板.docx" } });
  assert.deepEqual(expertWord.formats, ["docx"]);
  assert.equal(expertWord.source, "template");

  const expertDeclared = resolveDeliveryPolicy({
    expert: { prompt: "整理会议要点。\n输出 Excel 文件，包含待办和负责人。" },
  });
  assert.equal(expertDeclared.source, "expert");
  assert.deepEqual(expertDeclared.formats, ["xlsx"]);

  const expertDefaultWord = resolveDeliveryPolicy({ expert: { wordTemplate: null } });
  assert.deepEqual(expertDefaultWord.formats, ["docx"]);

  const auto = resolveDeliveryPolicy({ delivery: { mode: "auto" } });
  assert.equal(auto.source, "auto");
  assert.equal(auto.requiresFile, false);

  const expertChat = resolveDeliveryPolicy({ expert: { prompt: "只要求聊天回复，不生成文件。" } });
  assert.equal(expertChat.mode, "chat");
  assert.equal(expertChat.requiresFile, false);
});

test("意图识别复用同一次模型请求并返回白名单交付信息", async context => {
  let requestBody: Record<string, unknown> | undefined;
  const model = context.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    requestBody = JSON.parse(String(init.body));
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      action: "normal", confidence: 0.98,
      delivery: { mode: "document", formats: ["docx", "bad"], explicitFormat: true },
    }) } }] });
  });
  const intent = await classifyCapabilityIntent({
    message: "帮我写一份 Word 格式的学校智慧校园建设方案。",
    recentArtifacts: [{ title: "上一份方案", format: "docx" }],
    settings: { provider: "custom", model: "fixture", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1/v1" } } },
  });
  assert.equal(model.mock.callCount(), 1);
  assert.deepEqual(intent.delivery, { mode: "document", formats: ["docx"], explicitFormat: true });
  assert.ok(Number(requestBody?.max_tokens) >= 320, "增加交付字段后输出上限应足够");
  const user = (requestBody?.messages as Array<{ role: string; content: string }>).find(item => item.role === "user");
  assert.match(user?.content ?? "", /最近产物/);
  assert.match(user?.content ?? "", /docx/);
});

test("意图识别对非法交付信息回退 auto，创建意图优先不返回交付", async context => {
  context.mock.method(globalThis, "fetch", async () => Response.json({
    choices: [{ message: { content: JSON.stringify({
      action: "normal", confidence: 0.9, delivery: { mode: "unknown", formats: ["exe"], explicitFormat: true },
    }) } }],
  }));
  const settings = { provider: "custom", model: "fixture", apiKey: "fixture", enterprise: "", token: "",
    providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1/v1" } } };
  const intent = await classifyCapabilityIntent({ message: "帮我写一份学校方案", settings });
  assert.deepEqual(intent.delivery, { mode: "auto" });
  const created = await classifyCapabilityIntent({
    message: "帮我创建一个会议纪要专家，交付物为 Word。", settings,
  });
  assert.equal(created.action, "create");
  assert.equal(created.delivery, undefined);
});

test("文档正文共用处理保留代码块占位符并校验未解析引用", () => {
  const tables = new Map([["abc-123", { columns: ["名称", "数量"], rows: [{ 名称: "甲", 数量: "1" }] }]]);
  const content = [
    "# 验收报告",
    "",
    "示例代码：",
    "",
    "```markdown",
    "{{table:abc-123}}",
    "```",
    "",
    "实际表格：",
    "",
    "{{table:abc-123}}",
  ].join("\n");
  const resolved = resolveDocumentContent(content, tables);
  assert.match(resolved.markdown, /```markdown\n\{\{table:abc-123\}\}\n```/);
  assert.match(resolved.markdown, /\| 名称 \| 数量 \|\n\| --- \| --- \|\n\| 甲 \| 1 \|/);
  assert.equal(resolved.stats.tables.length, 1);
  assert.equal(containsUnresolvedTableReference(resolved.markdown), false);
  assert.equal(containsUnresolvedTableReference("```\n{{table:abc-123}}\n```"), false);
  assert.throws(() => resolveDocumentContent("# 报告\n\n{{table:missing}}", tables), /表格处理结果已过期/);
  const titled = resolveDocumentContent("正文内容", new Map(), { title: "学校智慧校园建设方案" });
  assert.match(titled.markdown, /^# 学校智慧校园建设方案\n\n正文内容$/);
  assert.throws(() => resolveDocumentContent("   ", new Map()), /文档正文为空/);
});

test("Markdown 解析为可编辑 Word（标题、行内格式、列表、表格、引用、代码、链接、图片）", async () => {
  const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=";
  const markdown = [
    "# 技术说明文档",
    "",
    "普通段落包含 **粗体**、*斜体*、~~删除线~~ 和 `inline()` 以及 [链接](https://example.com/docs)。",
    "",
    "> 引用说明",
    "",
    "1. 第一项",
    "   - 嵌套项",
    "2. 第二项",
    "",
    "| 名称 | 数量 |",
    "| --- | ---: |",
    "| 甲 | 12 |",
    "",
    "```javascript",
    "const a = 1;",
    "console.log(a);",
    "```",
    "",
    "![示意图](" + image + ")",
    "",
    "---",
  ].join("\n");
  const document = parseMarkdownDocument(markdown);
  assert.equal(document.title, "技术说明文档");
  const resolved = await resolveMarkdownImages(document);
  assert.equal(resolved.images.size, 1);
  assert.deepEqual(resolved.warnings, []);
  const warnings: string[] = [];
  const bytes = await markdownToDocx(document, { images: resolved.images, warnings });
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("word/document.xml")!.async("string");
  assert.match(xml, /w:pStyle w:val="Heading1"/);
  assert.match(xml, /<w:b\/>/);
  assert.match(xml, /<w:i\/>/);
  assert.match(xml, /<w:strike\/>/);
  assert.match(xml, /<w:numPr>/);
  assert.match(xml, /<w:ilvl w:val="1"|<w:ilvl w:val="0"/);
  assert.match(xml, /<w:tbl>/);
  assert.match(xml, /<w:shd[^>]*w:fill="EBF2EE"/);
  assert.match(xml, /<w:drawing>/);
  assert.match(xml, /w:hyperlink/);
  assert.ok(xml.includes("Consolas"));
  assert.ok(!xml.includes("**粗体**"));
  const rels = await zip.file("word/_rels/document.xml.rels")!.async("string");
  assert.match(rels, /https:\/\/example\.com\/docs/);
});

test("Markdown 转 PDF HTML 转义脚本并禁止外部图片请求", async () => {
  const document = parseMarkdownDocument([
    "# 安全说明",
    "",
    "<script>alert('x')</script>",
    "",
    "[危险链接](javascript:alert(1)) [正常链接](https://example.com)",
    "",
    "![外图](https://example.com/x.png)",
    "",
    "| A | B |",
    "| --- | --- |",
    "| 1 | <b>2</b> |",
  ].join("\n"));
  const resolved = await resolveMarkdownImages(document);
  assert.equal(resolved.images.size, 0);
  assert.equal(resolved.warnings.length, 1);
  const html = renderMarkdownPdfHtml(document, { images: resolved.images });
  assert.ok(html.includes("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;"));
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("javascript:"));
  assert.match(html, /href="https:\/\/example\.com"/);
  assert.ok(!html.includes("<img"));
  assert.match(html, /image-missing/);
  assert.match(html, /<table>/);
  assert.ok(html.includes("&lt;b&gt;2&lt;/b&gt;"));
});
