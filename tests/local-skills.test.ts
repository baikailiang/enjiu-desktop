import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createLocalSkills } from "../packages/local-skills";
import { createExpertService } from "../packages/custom-experts";

test("独立技能导入、安装、版本、专家引用、停用与真实卸载", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-skills-"));
  try {
    const library = createLocalSkills(join(root, "skills"));
    const imported = library.importPackage(resolve("samples/skills/quote-delivery.skill.json"));
    assert.equal(library.listEnabled().length, 0);
    library.enableDraft(imported.id, imported.revision);
    library.recordAgentCreated(imported.id, imported.name);
    assert.equal(library.listAgentCreated()[imported.id]?.name, imported.name);
    const expertRoot = join(root, "experts");
    const experts = createExpertService(expertRoot);
    const v1 = experts.createDraft({ patch: {
      name: "报价审核", description: "审核报价", instructions: "复核资料", tools: ["read_text"],
      skillRefs: [{ id: imported.id, version: "1", loading: "required" }],
    }, resources: [] });
    experts.enableDraft(v1.id, v1.revision);

    let next = library.createDraftFromVersion(imported.id);
    next = library.saveDraft(next.id, next.revision, { instructions: "超过 45 天标记为超期。" });
    library.enableDraft(next.id, next.revision);
    const v2 = experts.createDraft({ patch: {
      name: "合同核对", description: "核对合同", instructions: "核对资料", tools: ["read_text"],
      skillRefs: [{ id: imported.id, version: "2", loading: "on-demand" }],
    }, resources: [] });
    experts.enableDraft(v2.id, v2.revision);
    const restarted = createLocalSkills(join(root, "skills"));
    assert.match(restarted.resolveExpert(imported.id, "1").instructions, /30 天/);
    assert.match(restarted.resolveExpert(imported.id, "2").instructions, /45 天/);
    assert.equal(createExpertService(expertRoot).resolveExpert(v1.id).manifest.skillRefs?.[0].version, "1");
    assert.equal(createExpertService(expertRoot).resolveExpert(v2.id).manifest.skillRefs?.[0].version, "2");
    restarted.setInstalled(imported.id, false);
    assert.equal(createLocalSkills(join(root, "skills")).isInstalled(imported.id), false);
    assert.equal(createLocalSkills(join(root, "skills")).isDisabled(imported.id), true);
    assert.match(restarted.resolveExpert(imported.id, "2").instructions, /45 天/);
    restarted.setInstalled(imported.id, true);
    assert.equal(restarted.isDisabled(imported.id), false);

    const exported = join(root, "export.skill.json");
    restarted.exportPackage(imported.id, exported);
    assert.throws(() => restarted.importPackage(exported), /技能名称.*已存在/);
    restarted.uninstall(imported.id);
    assert.equal(restarted.listAgentCreated()[imported.id], undefined);
    assert.equal(restarted.isInstalled(imported.id), false);
    assert.equal(restarted.listEnabled().length, 0);
    assert.equal(existsSync(join(root, "skills", "library", imported.id)), false);
    assert.equal(existsSync(join(root, "skills", "drafts", imported.id)), false);
    assert.equal(existsSync(join(root, "skills", imported.id + ".uninstalled")), false);
    const clone = restarted.importPackage(exported);
    assert.equal(clone.name, imported.name);
    assert.notEqual(clone.id, imported.id);
    assert.match(clone.instructions, /45 天/);
    assert.equal(existsSync(exported), true);
    assert.equal(existsSync(resolve("samples/skills/quote-delivery.skill.json")), true);
    assert.equal(createExpertService(expertRoot).resolveExpert(v1.id).manifest.skillRefs?.[0].version, "1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("技能名称不能与已安装技能或其他草稿重复", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-skill-names-"));
  try {
    const library = createLocalSkills(join(root, "skills"));
    const first = library.importPackage(resolve("samples/skills/quote-delivery.skill.json"));
    library.enableDraft(first.id, first.revision);
    assert.throws(
      () => library.createDraft({
        patch: { name: first.name, description: "重复名称", instructions: "测试" },
        resources: [],
      }),
      /技能名称.*已存在/,
    );
    const unique = library.createDraft({
      patch: { name: "另一个技能", description: "独立技能", instructions: "测试" },
      resources: [],
    });
    assert.throws(
      () => library.createDraft({
        patch: { name: "另一个技能", description: "重复草稿", instructions: "测试" },
        resources: [],
      }),
      /技能名称.*已存在/,
    );
    assert.throws(
      () => library.saveDraft(unique.id, unique.revision, { name: first.name }),
      /技能名称.*已存在/,
    );
    library.enableDraft(unique.id, unique.revision);
    assert.equal(library.listEnabled().length, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("技能创建草稿可以主动放弃并清理", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-skill-discard-"));
  try {
    const library = createLocalSkills(join(root, "skills"));
    const draft = library.createDraft();
    library.bindSession(draft.id, "skill-session");
    const bound = library.getDraft(draft.id);
    library.discardCreation(bound);
    assert.equal(existsSync(join(root, "skills", "drafts", draft.id)), false);
    assert.throws(() => library.getDraft(draft.id));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("目录导入保全本地样例，伪造的越界资源不会留下草稿", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-skill-import-"));
  try {
    const library = createLocalSkills(join(root, "skills"));
    await mkdir(join(root, "resources"));
    await writeFile(join(root, "SKILL.md"), "---\nname: 审核\ndescription: 核对资料\nallowed-tools: read_text, create_report\n---\n只核对用户选择的资料。");
    await writeFile(join(root, "resources", "sample.txt"), "样例");
    const draft = library.importPackage(root);
    assert.deepEqual(draft.tools.sort(), ["create_report", "read_text"]);
    assert.equal(draft.resources[0].name, "sample.txt");
    const invalid = join(root, "bad.skill.json");
    await writeFile(invalid, JSON.stringify({ format: "enjiu-skill-1", configuration: { name: "坏包", description: "测试" }, "SKILL.md": "测试", resources: [{ name: "../x.txt", content: "eA==" }] }));
    assert.throws(() => library.importPackage(invalid), /资源名称/);
    assert.equal(library.listDrafts().length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
