import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localPathInputs } from "../packages/contracts/local-path-input";
import { resolveLocalSources, verifyLocalSource } from "../packages/agent-engine/local-sources";

test("识别报价目录里的点名文件、带空格的路径和多个绝对路径，排除输出和删除目标", () => {
  assert.deepEqual(localPathInputs(String.raw`核对D:\专家验收\报价资料目录下的报价-A.xlsx 和报价-B.xlsx 的「报价」工作表。`, true), [
    String.raw`D:\专家验收\报价资料\报价-A.xlsx`, String.raw`D:\专家验收\报价资料\报价-B.xlsx`,
  ]);
  assert.deepEqual(localPathInputs(String.raw`读取「D:\我的 报价」下的「报价 1.xlsx」和「报价 2.xlsx」，将报告保存到：D:\交付。`, true), [
    String.raw`D:\我的 报价\报价 1.xlsx`, String.raw`D:\我的 报价\报价 2.xlsx`,
  ]);
  assert.deepEqual(localPathInputs(String.raw`读取 D:\报价\甲.xlsx 和 E:\乙.xlsx`, true), [String.raw`D:\报价\甲.xlsx`, String.raw`E:\乙.xlsx`]);
  assert.deepEqual(localPathInputs(String.raw`核对 D:\报价目录`, true), [String.raw`D:\报价目录`]);
  assert.deepEqual(localPathInputs(String.raw`删除 D:\旧报告.docx`, true), []);
  assert.deepEqual(localPathInputs(String.raw`读取 "D:\我的 目录\文件.docx"，不要读取 E:\备份.xlsx。`, true), [String.raw`D:\我的 目录\文件.docx`]);
  assert.deepEqual(localPathInputs(String.raw`读取 D:\我的 目录\文件 有空格.docx，保存到下列目录：D:\交付`, true), [String.raw`D:\我的 目录\文件 有空格.docx`]);
  assert.deepEqual(localPathInputs(String.raw`读取 'D:\有空格\期限 说明.txt'`, true), [String.raw`D:\有空格\期限 说明.txt`]);
  assert.deepEqual(localPathInputs(`访问 https://example.com/data.txt，读取 "/Users/test/报价 1.xlsx"`, false), ["/Users/test/报价 1.xlsx"]);
  assert.deepEqual(localPathInputs("读取 `/Users/test/资料` 下的 `报价.xls`", false), ["/Users/test/资料/报价.xls"]);
});

test("本机资料校验拒绝缺失目标、应用数据、当前路径替换及目录链接", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-path-sources-"));
  try {
    const file = join(root, "报价.xlsx");
    const protectedRoot = join(root, "应用数据");
    await mkdir(protectedRoot);
    await writeFile(file, "test");
    const [source] = await resolveLocalSources([file, file], [protectedRoot]);
    assert.equal(source.reader, "read_excel");
    await verifyLocalSource(source);
    await rename(file, join(root, "原报价.xlsx"));
    await writeFile(file, "new");
    await assert.rejects(verifyLocalSource(source), /被移动或替换/);
    await assert.rejects(resolveLocalSources([join(root, "缺失.xlsx")], []), /找不到本地资料/);
    await assert.rejects(resolveLocalSources([protectedRoot], [protectedRoot]), /应用数据目录/);
    const link = join(root, "资料链接");
    await symlink(protectedRoot, link, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(resolveLocalSources([link], []), /经过链接或重定向/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
