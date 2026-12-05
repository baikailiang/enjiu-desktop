import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { parsePdfReport, parsePptxReport } from "../packages/agent-engine/report-spec";
import { Store } from "../packages/agent-engine/store";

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
