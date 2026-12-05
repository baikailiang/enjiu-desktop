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
    const first = store.createGroup("  发布计划  ");
    const second = store.createGroup("调研");
    assert.equal(first.name, "发布计划");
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
  } finally {
    await close();
  }
});
