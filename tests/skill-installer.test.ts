import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import JSZip from "jszip";
import { installSkillZip } from "../apps/desktop/skill-installer";

test("技能 zip 安装到市场目录并解析 SKILL.md", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-skill-zip-"));
  try {
    const zip = new JSZip();
    zip.file("SKILL.md", "---\nname: 报价核对\ndescription: 核对交期\nallowed-tools: read_excel\n---\n按单元格核对。");
    zip.file("resources/rule.md", "规则");
    const bytes = await zip.generateAsync({ type: "nodebuffer" });
    const entry = await installSkillZip({ bytes, root, slug: "quote-check", version: "1.0.0" });
    assert.equal(entry.name, "报价核对");
    assert.equal(entry.source, "market");
    assert.match(await readFile(join(entry.dir, "SKILL.md"), "utf8"), /按单元格核对/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
