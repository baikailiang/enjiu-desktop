import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { Store } from "../packages/agent-engine/store";
import { storageUsage } from "../apps/desktop/project-storage";
import { material } from "../packages/agent-engine/files";

test("项目目录、独立任务位置与成果在重启、重新定位和撤销资料授权后保持一致", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-projects-"));
  const [profile, documents, primary, extra, next] = [
    "profile",
    "documents",
    "primary",
    "extra",
    "next",
  ].map((n) => join(root, n));
  await Promise.all(
    [profile, documents, primary, extra, next].map((p) => mkdir(p)),
  );
  let store = new Store(join(profile, "desktop.sqlite"));
  let storage = new ProjectStorage(store.db, documents, profile);
  const workspace = store.workspace(profile, "ask");
  function begin(projectId?: string) {
    return store.begin(
      {
        requestId: randomUUID(),
        workspace,
        projectId,
        prompt: "报价审核",
        bases: [],
      },
      undefined,
      undefined,
      undefined,
      (id) => storage.bind(id, projectId),
    );
  }
  try {
    const old = begin(),
      oldDir = storage.taskDir(old.session);
    storage.setDefault(next);
    const fresh = begin();
    assert.equal(storage.taskDir(old.session), oldDir);
    assert.ok(storage.taskDir(fresh.session)!.startsWith(await realpath(next)));
    const project = storage.create("秋季采购", primary);
    assert.throws(() => storage.create("重复", primary));
    assert.throws(() => storage.setDefault(profile));
    storage.change(project.id, "addFolder", extra);
    const folders = storage.materialFolders(project.id);
    await writeFile(join(extra, "报价.txt"), "B");
    await writeFile(join(primary, "报价.txt"), "A");
    assert.deepEqual(
      await Promise.all(folders.map((f) => material(f.path, "报价.txt"))),
      ["A", "B"],
    );
    const task = begin(project.id),
      id = randomUUID();
    store.db
      .prepare(
        "INSERT INTO artifacts(id,run,content,format) VALUES(?,?,?,'md')",
      )
      .run(id, task.id, "报价 35 元");
    storage.record(id, "报告", "md");
    // Recording alone cannot publish an unreviewed result.
    assert.deepEqual(
      await import("node:fs/promises").then((fs) => fs.readdir(primary)),
      ["报价.txt"],
    );
    const [a, b] = await Promise.all([
      storage.publish(id),
      storage.publish(id),
    ]);
    assert.equal(a, b);
    assert.equal(await readFile(a, "utf8"), "报价 35 元");
    await writeFile(a, "人工批注");
    assert.equal(await storage.publish(id), a);
    assert.equal(await readFile(a, "utf8"), "人工批注");
    assert.equal(storage.artifacts(project.id, () => false).length, 0);
    storage.change(project.id, "removeFolder", folders[1].id);
    assert.deepEqual(
      storage.materialFolders(project.id).map((f) => f.path),
      [await realpath(primary)],
    );
    storage.change(project.id, "archive");
    assert.throws(() => storage.ready(project.id), /归档/);
    storage.change(project.id, "restore");
    const moved = join(root, "moved");
    await rename(primary, moved);
    assert.throws(() => storage.ready(project.id), /不可用/);
    storage.change(project.id, "relocate", moved);
    store.db.close();
    store = new Store(join(profile, "desktop.sqlite"));
    storage = new ProjectStorage(store.db, documents, profile);
    assert.equal(storage.taskDir(old.session), oldDir);
    assert.equal(await readFile(await storage.publish(id), "utf8"), "人工批注");
    storage.change(project.id, "remove");
    assert.ok(store.snapshot().sessions.some((s) => s.id === task.session));
    assert.equal(await readFile(await storage.publish(id), "utf8"), "人工批注");
    const linked = storage.create("链接检查", next),
      task2 = begin(linked.id);
    await symlink(extra, join(next, "Steplume 成果"), "junction");
    assert.throws(() => storage.taskDir(task2.session), /重新定位/);
  } finally {
    store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("工作区外观可持久化，任务改名保留旧成果路径，删除清除记录并保留文件", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-workspace-tasks-"));
  const [profile, docs, source] = ["profile", "docs", "source"].map(name => join(root, name));
  await Promise.all([profile, docs, source].map(path => mkdir(path)));
  const store = new Store(join(profile, "desktop.sqlite"));
  try {
    const storage = new ProjectStorage(store.db, docs, profile);
    const project = storage.create("采购", source, { name: "采购", icon: "book", color: "#236eca" });
    assert.equal(project.icon, "book");
    const styled = storage.edit(project.id, { name: "采购工作区", icon: "flag", color: "#449f77" });
    assert.equal(styled.color, "#449f77");
    assert.throws(() => storage.edit(project.id, { ...styled, icon: "invalid" as "flag", color: "#449f77" }), /图标和颜色/);
    const workspace = store.workspace(profile, "ask");
    const task = store.begin({ requestId: randomUUID(), workspace, projectId: project.id, prompt: "原任务名", bases: [] },
      undefined, undefined, undefined, session => storage.bind(session, project.id));
    assert.throws(() => storage.renameTask(task.session, "改名"), /先结束/);
    store.finish(task.id, "completed", "已完成");
    const artifact = randomUUID();
    store.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES(?,?,?,'md')").run(artifact, task.id, "成果文件");
    storage.record(artifact, "报告", "md");
    const file = await storage.publish(artifact);
    store.db.prepare("UPDATE sessions SET taskLeaf='' WHERE id=?").run(task.session);
    store.tx(() => storage.renameTask(task.session, "新任务名"));
    assert.equal(store.snapshot().sessions[0].title, "新任务名");
    assert.equal(await storage.publish(artifact), file);
    assert.equal(await readFile(file, "utf8"), "成果文件");
    assert.equal(store.tx(() => storage.deleteTask(task.session)), workspace);
    assert.equal(store.snapshot().sessions.length, 0);
    assert.equal(store.snapshot().runs.length, 0);
    assert.equal(store.snapshot().events.length, 0);
    assert.equal(storage.artifacts(project.id, () => true).length, 0);
    assert.deepEqual({ ...store.db.prepare("SELECT workspace FROM task_runtime_cleanup WHERE id=?").get(task.session) }, { workspace });
    assert.equal(await readFile(file, "utf8"), "成果文件");
  } finally {
    store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("清理只移除本应用上次退出遗留的暂存文件，跳过当前运行和持久数据", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-cache-"));
  try {
    const temp = join(root, "plugins", "cache", "tmp");
    await mkdir(temp, { recursive: true });
    const old = join(temp, randomUUID() + ".tar.gz"),
      active = join(temp, randomUUID() + ".tar.gz");
    await writeFile(old, "123");
    await writeFile(join(root, "desktop.sqlite"), "keep");
    const usage = await storageUsage(root);
    await writeFile(active, "456");
    assert.equal((await usage.snapshot(root)).cacheBytes, 3);
    assert.equal(await usage.clear(), 3);
    assert.equal(await usage.clear(), 0);
    assert.equal(await readFile(active, "utf8"), "456");
    assert.equal(await readFile(join(root, "desktop.sqlite"), "utf8"), "keep");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
