import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../packages/agent-engine/store";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "steplume-groups-"));
  const profile = join(root, "profile");
  const ask = join(root, "ask");
  await Promise.all([profile, ask].map(path => mkdir(path, { recursive: true })));
  const store = new Store(join(profile, "desktop.sqlite"));
  const workspace = store.workspace(ask, "ask");
  const begin = (groupId?: string, projectId?: string) => store.begin({
    requestId: randomUUID(), workspace, groupId, projectId,
    prompt: "分组记录", bases: [], mode: "ask",
  });
  return {
    root,
    store,
    begin,
    async close() {
      store.db.close();
      await rm(root, { recursive: true, force: true, maxRetries: 4 });
    },
  };
}

test("分组名称、置顶顺序与重启持久化", async () => {
  const { root, store, close } = await fixture();
  const file = join(root, "profile", "desktop.sqlite");
  try {
    const first = store.createGroup("  发布计划  ", { icon: "rocket", color: "#c4484e" });
    const second = store.createGroup("调研");
    assert.equal(first.name, "发布计划");
    assert.equal(first.icon, "rocket");
    assert.equal(first.color, "#c4484e");
    assert.equal(second.icon, undefined, "未指定外观时按默认图标展示");
    assert.deepEqual(store.listGroups().map(group => group.name), ["调研", "发布计划"]);

    assert.throws(() => store.createGroup("  "), /请输入分组名称/);
    assert.throws(() => store.createGroup("x".repeat(31)), /最多 30 个字符/);
    assert.throws(() => store.createGroup("调研"), /分组名称已存在/);
    assert.throws(() => store.renameGroup(second.id, "发布计划"), /分组名称已存在/);

    assert.equal(store.renameGroup(second.id, " 调研与资料 ").name, "调研与资料");
    store.pinGroup(first.id, true);
    assert.deepEqual(store.listGroups().map(group => group.name), ["发布计划", "调研与资料"]);
    assert.ok(store.snapshot().groups[0].pinnedAt);

    store.db.close();
    const reopened = new Store(file);
    try {
      assert.deepEqual(reopened.listGroups().map(group => group.name), ["发布计划", "调研与资料"]);
      assert.equal(reopened.listGroups()[0].id, first.id);
      assert.equal(reopened.listGroups()[0].icon, "rocket", "重启后保留分组图标");
      assert.equal(reopened.listGroups()[0].color, "#c4484e", "重启后保留分组颜色");
      reopened.pinGroup(first.id, false);
      assert.deepEqual(reopened.listGroups().map(group => group.name), ["调研与资料", "发布计划"]);
      assert.equal(reopened.snapshot().groups.some(group => group.pinnedAt), false);
    } finally {
      reopened.db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("新建会话写入分组，移动与删除分组同步解绑，且与工作区独立", async () => {
  const { store, begin, close } = await fixture();
  try {
    const release = store.createGroup("发布");
    const research = store.createGroup("调研");

    const created = begin(release.id);
    let session = store.snapshot().sessions.find(item => item.id === created.session);
    assert.equal(session?.groupId, release.id);

    store.moveSession(created.session, research.id);
    session = store.snapshot().sessions.find(item => item.id === created.session);
    assert.equal(session?.groupId, research.id);

    begin(research.id, created.session);
    session = store.snapshot().sessions.find(item => item.id === created.session);
    assert.equal(session?.groupId, research.id, "后续消息沿用会话当前归属");

    const independent = begin(release.id, "project-a");
    session = store.snapshot().sessions.find(item => item.id === independent.session);
    assert.equal(session?.groupId, release.id);
    assert.equal(session?.projectId, "project-a");
    assert.throws(() => begin("missing-group"), /目标分组已被删除/);

    assert.equal(store.deleteGroup(release.id), 1);
    assert.equal(store.group(release.id), undefined);
    session = store.snapshot().sessions.find(item => item.id === independent.session);
    assert.equal(session?.groupId, undefined);
    assert.equal(session?.projectId, "project-a");
    assert.ok(store.snapshot().sessions.some(item => item.id === created.session));

    assert.throws(() => store.moveSession(created.session, release.id), /目标分组已被删除/);
    store.moveSession(created.session);
    session = store.snapshot().sessions.find(item => item.id === created.session);
    assert.equal(session?.groupId, undefined);

    // 归档后分组仍在列表中，但带上归档时间；恢复后清空。
    const archivable = store.createGroup("归档组");
    assert.equal(archivable.archivedAt, undefined);
    store.archiveGroup(archivable.id, true);
    assert.ok(store.group(archivable.id)?.archivedAt);
    assert.ok(store.snapshot().groups.some(item => item.id === archivable.id && item.archivedAt));
    store.archiveGroup(archivable.id, false);
    assert.equal(store.group(archivable.id)?.archivedAt, undefined);
    // 编辑名称与外观
    const updated = store.updateGroup(archivable.id, "  归档组改名  ", { icon: "book", color: "#236eca" });
    assert.equal(updated.name, "归档组改名");
    assert.equal(updated.icon, "book");
    assert.equal(updated.color, "#236eca");

    // 任务可置顶与归档，快照带上对应时间
    const pinned = begin(research.id);
    store.pinSession(pinned.session, true);
    store.archiveSession(pinned.session, true);
    let task = store.snapshot().sessions.find(item => item.id === pinned.session);
    assert.ok(task?.pinnedAt);
    assert.ok(task?.archivedAt);
    store.pinSession(pinned.session, false);
    store.archiveSession(pinned.session, false);
    task = store.snapshot().sessions.find(item => item.id === pinned.session);
    assert.equal(task?.pinnedAt, undefined);
    assert.equal(task?.archivedAt, undefined);

    // 普通分组关联本地文件夹：组内会话转到新分组下，原分组消失
    const convert = store.createGroup("待关联");
    const inGroup = begin(convert.id);
    const moved = store.attachGroupToProject(convert.id, "project-b");
    assert.equal(moved.length, 1);
    assert.equal(moved[0].id, inGroup.session);
    assert.equal(store.group(convert.id), undefined);
    const converted = store.snapshot().sessions.find(item => item.id === inGroup.session);
    assert.equal(converted?.projectId, "project-b");
    assert.equal(converted?.groupId, undefined);
  } finally {
    await close();
  }
});
