import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { Document, Packer, Paragraph } from "docx";
import { createExpertService } from "../packages/custom-experts";
import {
  composeWordTemplate,
  wordReport,
  wordTemplateText,
} from "../packages/agent-engine/office";
import { resolveTaskTools } from "../packages/capabilities";
import { Store } from "../packages/agent-engine/store";

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "steplume-expert-"));
  const service = createExpertService(root);
  const draft = service.createDraft();
  const saved = service.saveDraft(draft.id, draft.revision, {
    name: "设备采购审核",
    description: "比较报价并核对交期",
    instructions: "读取工作区报价，按模板生成审核报告。",
    input: "两份 XLSX 报价",
    output: "Word 审核报告",
    acceptance: "金额和交期可回到单元格",
    tools: [
      "list_materials",
      "read_text",
      "create_word_report",
    ],
    connectors: [],
    skills: [
      {
        id: "quote-audit",
        name: "报价审核",
        version: "1",
        instructions: "交期超过 30 天单独列出；不得补造金额。",
        tools: [],
      },
    ],
  });
  return { root, service, draft: saved };
}

test("草稿可保存、启用、重复启用不产生新版本", async () => {
  const { root, service, draft } = await setup();
  const md = join(root, "notes.md");
  await writeFile(md, "审核口径：以单元格为准", "utf8");
  const withResource = service.addResource(draft.id, md);
  assert.equal(withResource.revision, draft.revision + 1);
  assert.equal(withResource.resources.length, 1);

  const enabled = service.enableDraft(withResource.id, withResource.revision);
  assert.equal(enabled.version, "1");
  const again = service.enableDraft(withResource.id, withResource.revision);
  assert.equal(again.version, "1");
  assert.equal(service.listEnabled().length, 1);

  const resolved = service.resolveExpert(draft.id);
  assert.equal(resolved.manifest.version, "1");
  assert.equal(resolved.instructions.includes("读取工作区报价"), true);
  assert.equal(resolved.skills["quote-audit"].instructions.includes("30 天"), true);
  assert.equal(resolved.resources[0].name, "notes.md");
  assert.equal(service.listDrafts().length, 0);
});

test("增删 Word 模板保留宿主和创建会话，缺少指定模板时必须明确选择默认排版", async () => {
  const { root, service, draft } = await setup();
  const name = "验收报告模板.docx";
  const path = join(root, name);
  await writeFile(path, await wordReport("验收模板\n{{content}}"));
  service.bindSession(draft.id, "builder-template");
  service.bindHostSession(draft.id, "host-template");
  const required = service.saveDraft(draft.id, draft.revision, { wordTemplate: name });
  assert.throws(() => service.enableDraft(draft.id, required.revision), /请添加 Word 报告模板/);

  const added = service.addResource(draft.id, path);
  assert.equal(added.hostSessionId, "host-template");
  assert.equal(added.sessionId, "builder-template");
  assert.equal(added.wordTemplate, name);
  service.validateForEnable(added);
  const removed = service.removeResource(draft.id, name);
  assert.equal(service.hostDraft("host-template")?.revision, removed.revision);
  assert.equal(removed.sessionId, "builder-template");
  assert.throws(() => service.enableDraft(draft.id, removed.revision), /请添加 Word 报告模板/);

  const defaultLayout = service.saveDraft(draft.id, removed.revision, { wordTemplate: null });
  const enabled = service.enableDraft(draft.id, defaultLayout.revision);
  assert.equal(service.versionManifest(draft.id, enabled.version).wordTemplate, null);
});

test("放弃创建清除工作目录，过期请求不能删除已更新的创建进度", async () => {
  const { service, draft, root } = await setup();
  const resource = join(root, "sample.txt");
  await writeFile(resource, "example");
  const saved = service.addResource(draft.id, resource);
  assert.throws(() => service.discardCreation(draft), /进度已更新/);
  service.bindSession(draft.id, "builder-test");
  assert.throws(() => service.discardCreation(saved), /进度已更新/);
  const bound = service.sessionDraft(draft.id, "builder-test")!;
  assert.ok(bound);
  service.discardCreation(bound);
  assert.equal(service.sessionDraft(draft.id, "builder-test"), undefined);
  assert.throws(() => service.getDraft(draft.id), /不存在/);
  assert.equal(service.listEnabled().length, 0);

  const second = await setup();
  const published = second.service.enableDraft(second.draft.id, second.draft.revision);
  assert.throws(() => second.service.discardCreation(published.draft), /已启用/);
});

test("已启用专家与旧编辑会话只读，已发布的版本仍可开工", async () => {
  const { service, draft, root } = await setup();
  const { version } = service.enableDraft(draft.id, draft.revision);
  assert.throws(() => service.createDraftFromVersion(draft.id), /仅供查看/);
  assert.throws(() => service.saveDraft(draft.id, draft.revision, { name: "变更" }), /仅供查看/);
  const file = join(root, "drafts", draft.id, "state.json");
  const state = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...state, baseVersion: version, sessionId: "old-edit",
    enabledVersion: undefined, enabledRevision: undefined, generation: "previous-edit" }));
  assert.equal(service.sessionDraft(draft.id, "old-edit"), undefined);
  assert.throws(() => service.getOpenDraft(draft.id), /仅供查看/);
  assert.throws(() => service.enableDraft(draft.id, draft.revision), /仅供查看/);
  assert.throws(() => service.removeResource(draft.id, "sample.txt"), /仅供查看/);
  assert.deepEqual(service.versions(draft.id), [version]);
  assert.equal(service.resolveExpert(draft.id, version).instructions, draft.instructions);
});

test("工具、技能、资源和启用校验拒绝越权", async () => {
  const { root, service, draft } = await setup();
  await assert.rejects(
    async () =>
      service.saveDraft(draft.id, draft.revision, {
        tools: ["not_registered"],
      }),
    /未注册/,
  );
  await assert.rejects(
    async () =>
      service.saveDraft(draft.id, draft.revision, {
        unknown: "x",
      } as never),
    /不支持/,
  );
  await assert.rejects(
    async () => service.removeResource(draft.id, "../state.json"),
    /文件名无效/,
  );
  await assert.rejects(
    async () => service.resourceFile(draft.id, "../state.json"),
    /文件名无效/,
  );
  const template = join(root, "template.docx");
  await writeFile(template, await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph("模板")] }] })));
  const added = service.addResource(draft.id, template);
  assert.equal(added.resources.at(-1)?.kind, "docx");
});

test("技能不改变全局工具", () => {
  const expertTools = ["list_materials", "read_text", "create_word_report"];
  const options = {
    expertId: "custom-12345678",
    expertTools,
    connectors: [],
    bases: 0,
    hasWorkspace: true,
    fileAccess: true,
    mode: "do" as const,
    enterpriseAvailable: false,
    custom: true,
  };
  const all = resolveTaskTools({ ...options, skills: ["quote-audit"], packageSkills: { "quote-audit": [] } });
  const withSkill = resolveTaskTools({
    ...options,
    skills: ["word-report"],
    packageSkills: { "word-report": ["create_word_report"] },
  });
  assert.deepEqual(all.sort(), withSkill.sort());
  assert.ok(expertTools.every((tool) => all.includes(tool)));
});

test("修订号冲突时保留已保存的用户编辑", async () => {
  const { service, draft } = await setup();
  const manual = service.saveDraft(draft.id, draft.revision, {
    name: "用户手动名称",
    description: "用户手动简介",
  });
  await assert.rejects(
    async () =>
      service.patchDraft(draft.id, draft.revision, {
        name: "模型名称",
      }),
    /手动修改/,
  );
  assert.equal(service.getDraft(draft.id).name, "用户手动名称");
  assert.equal(service.getDraft(draft.id).revision, manual.revision);
});

test("会话和运行记录绑定专家版本与草稿修订号", () => {
  const store = new Store(":memory:");
  const workspace = store.workspace("ask", "ask");
  const run = store.begin({
    requestId: "versioned",
    workspace,
    mode: "do",
    agentId: "custom-12345678",
    expertId: "custom-12345678",
    expertKind: "custom",
    expertVersion: "2",
    skillVersions: { "quote-audit": "1.0.0" },
    draftRevision: 4,
    trial: true,
    skills: ["quote-audit"],
    connectors: [],
    prompt: "审核",
    bases: [],
  });
  assert.equal(
    store.sessionExpertVersion({
      requestId: "x",
      workspace,
      session: run.session,
      prompt: "继续",
      bases: [],
    }),
    "2",
  );
  const saved = store
    .snapshot()
    .runs.find((item) => item.id === run.id);
  assert.equal(saved?.expertKind, "custom");
  assert.equal(saved?.expertVersion, "2");
  assert.equal(saved?.draftRevision, 4);
  assert.equal(saved?.trial, true);
  assert.deepEqual(saved?.skillVersions, { "quote-audit": "1.0.0" });
  store.db.close();
});

test("仓库样例专家包可被解析并带技能与模板", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-sample-"));
  const service = createExpertService(root);
  const target = join(root, "library", "sample-quote-audit", "versions", "v1");
  await cp("samples/experts/quote-audit", target, { recursive: true });
  await writeFile(
    join(root, "library", "sample-quote-audit", "current.json"),
    JSON.stringify({
      version: "1",
      draftId: "sample-quote-audit",
      revision: 1,
      generation: "sample",
    }),
  );
  const resolved = service.resolveExpert("sample-quote-audit");
  assert.equal(resolved.manifest.name.includes("设备采购报价审核"), true);
  assert.equal(resolved.skills["quote-audit"].instructions.includes("30 个日历天"), true);
  assert.equal(resolved.resources[0].name, "report-template.docx");
  assert.equal(resolved.resources[0].kind, "docx");
  assert.equal(service.listEnabled()[0].version, "1");
});

test("Word 模板文字和占位符参与最终报告", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "steplume-template-")), "t.docx");
  await writeFile(
    file,
    await Packer.toBuffer(
      new Document({
        sections: [
          {
            children: [
              new Paragraph("报价审核报告"),
              new Paragraph("审核人：{{title}}"),
              new Paragraph("日期：{{date}}"),
              new Paragraph("正文：{{content}}"),
            ],
          },
        ],
      }),
    ),
  );
  const template = await wordTemplateText(file);
  assert.equal(template.includes("报价审核报告"), true);
  const content = "# 报价审核报告\n\n交期 32 天，超限。";
  const composed = composeWordTemplate(template, content);
  assert.equal(composed.includes("审核人：报价审核报告"), true);
  assert.equal(composed.includes("交期 32 天"), true);
  const output = await wordReport(composed);
  const zip = await JSZip.loadAsync(output);
  const xml = await zip.file("word/document.xml")?.async("string");
  assert.equal(xml?.includes("审核人"), true);
  assert.equal(xml?.includes("交期 32 天"), true);
});

test("宿主会话能找回内联草稿，模型保存后仍保留关联", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-host-"));
  const service = createExpertService(join(root, "experts"));
  const draft = service.createDraft();
  service.bindHostSession(draft.id, "host-1");
  assert.equal(service.hostDraft("host-1")?.id, draft.id);

  const saved = service.saveDraft(draft.id, draft.revision, {
    name: "内联专家",
    description: "在普通会话里创建",
    instructions: "按用户要求完成工作。",
  });
  assert.equal(saved.hostSessionId, "host-1");
  assert.equal(service.hostDraft("host-1")?.name, "内联专家");

  const enabled = service.enableDraft(saved.id, saved.revision);
  assert.equal(enabled.version, "1");
  const after = service.hostDraft("host-1");
  assert.equal(after?.enabledVersion, "1");
  assert.equal(after?.enabledRevision, saved.revision);
});

test("宿主会话记录创建子会话、草稿链接并在空会话时清理", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-thread-"));
  const store = new Store(join(root, "state.sqlite"));
  const workspace = store.workspace(root, "ask");
  const host = store.createSession(workspace, "创建专家");
  const child = store.createSession(workspace, "创建专家", "expert-builder");
  store.setSessionHost(child, host);
  store.setSessionDraft(host, "custom-1234abcd");

  const snapshot = store.snapshot(false);
  assert.equal(snapshot.sessions.find((item) => item.id === host)?.title, "创建专家");
  assert.equal(snapshot.sessions.find((item) => item.id === child)?.hostSessionId, host);
  assert.equal(
    (store.db.prepare("SELECT hostDraftId FROM sessions WHERE id=?").get(host) as { hostDraftId?: string }).hostDraftId,
    "custom-1234abcd",
  );

  store.renameSession(host, "设备采购审核");
  assert.equal(store.sessionTitle(host), "设备采购审核");
  store.dropEmptySession(host);
  assert.equal(store.sessionTitle(host), "");
  assert.notEqual(store.sessionTitle(child), "");
  store.db.close();
});

test("指令引用随包技能动作但没有可执行动作时拒绝启用与试运行", async () => {
  const { service, draft } = await setup();
  const next = service.saveDraft(draft.id, draft.revision, {
    name: "交期验收",
    description: "核对报价交期",
    instructions: "先 load_skill 加载随包技能，再 run_skill_action 执行判定。",
  });
  assert.throws(() => service.validateForEnable(next), /没有保存任何脚本动作/);
  assert.throws(() => service.validateSkillScripts(next), /没有保存任何脚本动作/);
  const withAction = service.saveDraft(draft.id, next.revision, {
    skills: [{
      id: "quote-check", name: "交期判定", version: "1", instructions: "按 30 天判定。", tools: [],
      actions: [{
        id: "classify-delivery", description: "判定交期", language: "javascript",
        input: "记录", output: "结果", script: "function run() { return {}; }",
        cases: [{ input: {}, expected: {} }],
      }],
    }],
  });
  assert.doesNotThrow(() => service.validateSkillScripts(withAction));
});
