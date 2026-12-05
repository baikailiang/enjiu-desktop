import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  formatSkillCatalog,
  loadSkill,
  parseSkillDirectory,
  type SkillEntry,
} from "../packages/skills";

test("解析 SKILL.md 的 frontmatter、资源和 allowed-tools", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-skill-core-"));
  try {
    const dir = join(root, "quote-check");
    await mkdir(join(dir, "resources"), { recursive: true });
    await writeFile(join(dir, "SKILL.md"), [
      "---",
      "name: 报价核对",
      "description: 核对报价与交期",
      "allowed-tools: read_excel, create_word_report",
      "---",
      "逐项核对报价。会话 ${sessionId}。",
    ].join("\n"));
    await writeFile(join(dir, "resources", "rules.md"), "规则");
    const entry = parseSkillDirectory({ dir, key: "quote-check", source: "user", version: "1" });
    assert.equal(entry.name, "报价核对");
    assert.deepEqual(entry.allowedTools, ["read_excel", "create_word_report"]);
    assert.equal(entry.resources[0]?.name, "rules.md");
    const loaded = loadSkill([entry], "quote-check", "session-1");
    assert.equal(loaded.baseDirectory, entry.dir);
    assert.match(loaded.instructions, /session-1/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("技能目录按 200 字符截断并在超预算时输出 Omitted", () => {
  const entries: SkillEntry[] = Array.from({ length: 60 }, (_, index) => ({
    key: "skill-" + index,
    name: "技能" + index,
    description: "x".repeat(400),
    source: "user",
    version: "1",
    dir: "C:/tmp",
    instructions: "",
    resources: [],
    allowedTools: [],
    userInvocable: true,
    disableModelInvocation: false,
  }));
  const catalog = formatSkillCatalog(entries, { maxTotal: 1200, maxDescription: 200 });
  assert.ok(catalog.text.includes("…"));
  assert.ok(catalog.omitted > 0);
  assert.match(catalog.text, /Omitted skills: \d+\./);
  assert.ok(catalog.commands.includes("技能0"));
});