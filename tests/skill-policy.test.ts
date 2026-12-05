import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSkillCatalog } from "../apps/desktop/skill-service";
import type { LocalSkills } from "../packages/local-skills";
import type { ExpertService } from "../packages/custom-experts";
import type { ExpertMarketRegistry } from "../packages/expert-market";

test("远程技能配置会过滤 disabled 并标记 approval", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-skill-policy-"));
  try {
    for (const [slug, name] of [
      ["blocked-skill", "被停用技能"],
      ["approved-skill", "需审批技能"],
    ]) {
      const dir = join(root, slug, "1.0.0");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "SKILL.md"), "---\nname: " + name + "\n---\n正文");
    }
    const catalog = createSkillCatalog({
      localSkills: { listEnabled: () => [], isInstalled: () => false } as unknown as LocalSkills,
      experts: { listEnabled: () => [] } as unknown as ExpertService,
      market: { list: () => [] } as unknown as ExpertMarketRegistry,
      marketRoots: [root],
      policy: () => ({
        disabled: new Set(["blocked-skill"]),
        approvalRules: { "approved-skill": true },
      }),
    });
    const entries = catalog.list();
    assert.deepEqual(entries.map((entry) => entry.marketSlug), ["approved-skill"]);
    assert.equal(entries[0].requiresApproval, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});