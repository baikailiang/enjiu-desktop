import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { parsePdfReport, parsePptxReport } from "../packages/agent-engine/report-spec";
import { Store } from "../packages/agent-engine/store";
import { wordTemplateText } from "../packages/agent-engine/office";
import { WordTemplateError, wordTemplateOutcome, wordTemplateReadError } from "../packages/agent-engine/word-template-status";

test("Word 模板查找、文件消失、系统拒绝与文档损坏使用不同提示", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-word-template-status-"));
  const name = "验收报告模板.docx";
  const file = join(root, name);
  try {
    const notFound = new WordTemplateError("template_not_found", file);
    assert.equal(notFound.message, `本次任务中未找到可用的「${name}」。`);
    await assert.rejects(wordTemplateText(file), { code: "template_file_missing", message: `「${name}」已移动或删除，请重新提供模板。` });
    const denied = wordTemplateReadError(file, Object.assign(Error("permission denied"), { code: "EACCES" }));
    assert.equal(denied.code, "template_access_denied");
    assert.equal(denied.message, `无法读取「${name}」，请检查该文件的访问权限。`);
    await writeFile(file, "这个文件的扩展名是 docx，但里面不是 Word 数据。");
    await assert.rejects(wordTemplateText(file), { code: "template_invalid", message: `「${name}」无法解析，请重新提供有效的 Word 文档。` });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Word 模板失败后的最终说明按已保存、保存失败和无产物分别呈现", () => {
  const issue = new WordTemplateError("template_not_found", "验收报告模板.docx");
  assert.equal(wordTemplateOutcome([issue], []), `${issue.message}\n\n本轮未生成 Word 报告。`);
  const title = "交期验收报告";
  const link = "[交期验收报告.docx](artifact:fixture)";
  assert.equal(wordTemplateOutcome([issue], [{ title, state: "saved", link }]), `${issue.message}\n\n已按默认排版生成 ${link}。`);
  assert.equal(wordTemplateOutcome([issue], [{ title, state: "failed" }]), `${issue.message}\n\n「${title}」的报告内容已登记，Word 文件保存失败。`);
  assert.equal(wordTemplateOutcome([issue], [{ title, state: "pending" }]), `${issue.message}\n\n「${title}」的报告内容已登记，Word 文件尚未保存。`);
  assert.equal(wordTemplateOutcome([issue], [{ title, template: issue.template, state: "saved", link }]), `已使用「${issue.template}」生成 ${link}。`);
});

test("PDF 和 PPTX 在批准前校验内容与用户可见版式", () => {
  assert.throws(() => parsePdfReport('{"title":"报告","sections":[{"title":"空章节"}]}'), /需要正文/);
  assert.throws(() => parsePdfReport('{"title":"报告","sections":[{"table":{"columns":["金额"],"rows":[[1,2]]}}]}'), /单元格数/);
  assert.deepEqual(parsePdfReport('{"title":"报告","sections":[{"table":{"columns":["金额"],"rows":[[18]]}}]}').sections[0].table?.rows, [["18"]]);
  assert.throws(() => parsePptxReport('{"title":"汇报","slides":[{"layout":"image","title":"示意图"}]}'), /幻灯片版式/);
});

test("生成失败留下可重试的产物，恢复后落盘与重复导出的字节一致", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-report-retry-"));
  const data = join(root, "profile"), output = join(root, "output");
  await Promise.all([mkdir(data), mkdir(output)]);
  const store = new Store(join(data, "desktop.sqlite"));
  const expected = Buffer.from("%PDF-已重新生成的文件");
  let attempts = 0;
  try {
    const projects = new ProjectStorage(store.db, root, data, undefined, async () => {
      if (++attempts === 1) throw Error("字体加载失败");
      return expected;
    });
    projects.setDefault(output);
    const run = store.begin({ requestId: randomUUID(), workspace: store.workspace(data, "ask"),
      prompt: "整理记录", bases: [] }, undefined, undefined, undefined, id => projects.bind(id));
    const report = JSON.stringify(parsePdfReport('{"title":"验收报告","sections":[{"paragraphs":["首段"]}]}'));
    const id = randomUUID();
    store.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES (?,?,?,'pdf')").run(id, run.id, report);
    projects.record(id, "验收报告", "pdf");
    await assert.rejects(projects.publish(id), /字体加载失败/);
    assert.equal(store.db.prepare("SELECT state FROM artifact_files WHERE id=?").get(id)?.state, "failed");
    assert.equal(store.db.prepare("SELECT content FROM artifacts WHERE id=?").get(id)?.content, report);
    const [path, exported] = await Promise.all([projects.publish(id), projects.artifactBytes(id)]);
    assert.deepEqual(exported, expected);
    assert.deepEqual(await readFile(path), expected);
    assert.deepEqual(await new ProjectStorage(store.db, root, data).artifactBytes(id), expected);
    assert.equal(attempts, 2);
  } finally {
    store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});
