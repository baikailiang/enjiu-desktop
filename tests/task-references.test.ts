import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { taskReferenceIntent, taskReferenceSuggestion } from "../apps/desktop/task-reference-intent";
import { createTaskReferences } from "../apps/desktop/task-references";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";

test("只在指代具体对象时请求解析，并区分当前产物和以前的格式", () => {
  assert.deepEqual(taskReferenceIntent("把这个改成表格"), { when: "latest", target: "any" });
  assert.deepEqual(taskReferenceIntent("把那个改一下"), { when: "earlier", target: "any" });
  assert.deepEqual(taskReferenceIntent("11 月也可以，按上次的格式继续"), { when: "earlier", target: "any" });
  assert.deepEqual(taskReferenceIntent("按上次那个来"), { when: "earlier", target: "any" });
  assert.deepEqual(taskReferenceIntent("把刚才那个表格导出"), { when: "latest", target: "table" });
  assert.equal(taskReferenceIntent("我上次已经说过原因，请直接列出优缺点"), undefined);
  assert.equal(taskReferenceIntent("这个问题该怎么分析？"), undefined);
});

test("从本地任务确定单一产物，保留同名候选、权限和失效状态", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-task-references-"));
  const [data, output, projectRoot] = ["profile", "output", "project"].map(name => join(root, name));
  await Promise.all([data, output, projectRoot].map(path => mkdir(path)));
  const store = new Store(join(data, "desktop.sqlite"));
  try {
    const projects = new ProjectStorage(store.db, root, data);
    projects.setDefault(output);
    const workspace = store.workspace(data, "ask");
    const project = projects.create("采购", projectRoot);
    const begin = (prompt: string, projectId?: string, owner?: string) =>
      store.begin({ workspace, projectId, prompt, requestId: randomUUID(), bases: [] }, owner,
        undefined, undefined, id => projects.bind(id, projectId));
    const previous = begin("采购分析", project.id);
    const unrelated = begin("另一个项目");
    const protectedTask = begin("账户私有任务", undefined, "private-account");
    const replyOnly = begin("报告结构讨论");
    store.finish(replyOnly.id, "completed", "格式是：背景、数据和结论");
    let signedIn = false;
    const references = createTaskReferences(store.db, {
      canReadRun: session => !store.connectorOwner(session) || signedIn,
      canReadArtifact: id => {
        try { return Boolean(projects.savedArtifactPath(id)); } catch { return false; }
      },
    });
    const addReport = async (run: string, save = true) => {
      const id = randomUUID();
      store.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES (?,?,?,'md')").run(id, run, "# 报告");
      store.log(run, "artifact.created", "采购分析报告", id);
      projects.record(id, "采购分析报告", "md");
      if (save) await projects.publish(id);
      return id;
    };
    const first = await addReport(previous.id);
    const privateArtifact = await addReport(protectedTask.id);
    const intent = taskReferenceIntent("把这个改成表格");
    const query = { sessionId: previous.session };
    assert.equal(taskReferenceSuggestion(references.list(query), intent, previous.session).auto?.id, first);
    const pending = await addReport(previous.id, false);
    assert.equal(taskReferenceSuggestion(references.list(query), intent, previous.session).auto, undefined);
    assert.equal(references.list(query).candidates.find(item => item.id === pending)?.availability, "pending");
    assert.throws(() => references.resolve({ kind: "artifact", id: pending }), /尚未保存/);
    await projects.publish(pending);
    const choices = taskReferenceSuggestion(references.list(query), intent, previous.session).choices;
    assert.deepEqual(new Set(choices.map(item => item.id)), new Set([first, pending]));

    const recent = references.list({ projectId: project.id });
    assert.equal(recent.candidates[0].taskTitle, "采购分析");
    assert.ok(recent.pendingTasks.some(task => task.runId === unrelated.id));
    assert.equal(taskReferenceSuggestion(recent, taskReferenceIntent("按上次那个来")).auto, undefined);
    assert.ok(!recent.candidates.some(item => item.id === privateArtifact));
    assert.throws(() => references.resolve({ kind: "artifact", id: privateArtifact }), /无权访问/);
    signedIn = true;
    assert.equal(references.resolve({ kind: "artifact", id: privateArtifact }).source.id, privateArtifact);

    const text = references.resolve({ kind: "reply", id: replyOnly.id });
    assert.equal(text.reply, "格式是：背景、数据和结论");
    const resumed = store.begin({ workspace, prompt: "按上次的格式继续", requestId: randomUUID(), bases: [] },
      undefined, undefined, undefined, undefined, { queued: true, taskReference: text.source });
    const row = store.snapshot(false).runs.find(run => run.id === resumed.id);
    assert.notEqual(row?.session, replyOnly.session);
    assert.deepEqual(row?.taskReference, JSON.parse(JSON.stringify(text.source)));
    assert.equal(row?.prompt, "按上次的格式继续");

    const path = projects.savedArtifactPath(first);
    await rename(path, path + ".moved");
    assert.equal(references.list(query).candidates.find(item => item.id === first)?.availability, "unavailable");
    assert.throws(() => references.resolve({ kind: "artifact", id: first }), /已移动或不可读/);
    assert.equal(store.db.prepare("SELECT state FROM artifact_files WHERE id=?").get(first)?.state, "saved");
  } finally {
    store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});
