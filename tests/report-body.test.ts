import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { normalizeReportBody, storedReportBody } from "../packages/agent-engine/report-spec";
import { wordReport } from "../packages/agent-engine/office";

const structured = JSON.stringify({ title: "四大名著", subtitle: "读书笔记", sections: [{
  title: "红楼梦", paragraphs: ["以贾府的兴衰为背景。"], bullets: ["贾宝玉", "林黛玉"],
}] });

test("Word 和 Markdown 共同解析报告结构并保留有意写入的 JSON 示例", () => {
  const markdown = "# 四大名著\n\n读书笔记\n\n## 红楼梦\n\n以贾府的兴衰为背景。\n\n- 贾宝玉\n- 林黛玉";
  assert.equal(normalizeReportBody(structured), markdown);
  assert.equal(normalizeReportBody("```json\n" + structured + "\n```"), markdown);
  const example = '# JSON 示例\n\n```json\n{"name":"示例"}\n```';
  assert.equal(normalizeReportBody(example), example);
  assert.equal(normalizeReportBody("[1] 参考资料，另见 [2]"), "[1] 参考资料，另见 [2]");
  assert.throws(() => normalizeReportBody('{"name":"意外的结构"}'), /改写成 Markdown/);
});

test("历史 Word 报告可重新导出为有标题、正文和列表的有效 DOCX", async () => {
  const legacy = structured + "\n\n## 规则依据\n旧报告附注";
  const zip = await JSZip.loadAsync(await wordReport(storedReportBody(legacy)));
  const xml = await zip.file("word/document.xml")!.async("string");
  assert.match(xml, /w:pStyle w:val="Heading1"/);
  assert.match(xml, /以贾府的兴衰为背景/);
  assert.match(xml, /<w:numPr>/);
  assert.match(xml, /旧报告附注/);
  assert.ok(!xml.includes("&quot;sections&quot;"));
});
