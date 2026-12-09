import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAttachmentStore } from "../apps/desktop/attachments";
import { Store } from "../packages/agent-engine/store";

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), "steplume-attachment-"));
  const source = join(root, "source");
  await mkdir(source);
  return { root, source, attachments: join(root, "attachments") };
}

test("同名文件分别保存，附件记录可读性与媒体类型", async () => {
  const room = await workspace();
  try {
    const one = join(room.source, "a");
    const two = join(room.source, "b");
    await mkdir(one);
    await mkdir(two);
    await writeFile(join(one, "报表.xlsx"), "one");
    await writeFile(join(two, "报表.xlsx"), "two");
    await writeFile(join(one, "素材.zip"), "zip");
    await writeFile(join(one, "截图.PNG"), "png");
    const store = createAttachmentStore({ root: room.attachments, owner: () => undefined });
    const results = await store.importPaths([
      join(one, "报表.xlsx"),
      join(two, "报表.xlsx"),
      join(one, "素材.zip"),
      join(one, "截图.PNG"),
    ]);
    assert.deepEqual(results.map((item) => item.ok), [true, true, true, true]);
    const [first, second, zip, image] = results.map((item) => item.attachment!);
    assert.equal(first.name, "报表.xlsx");
    assert.equal(first.readable, true);
    assert.notEqual(first.id, second.id);
    // 同一批里重复的粘贴内容只添加一次
    const duplicated = await store.importPaths([join(one, "素材.zip"), join(one, "素材.zip")]);
    assert.equal(duplicated[0].ok, true);
    assert.equal(duplicated[1].ok, false);
    assert.match(duplicated[1].error ?? "", /重复/);
    assert.equal(zip.readable, false, "未知扩展名仍可发送，但助手读不到内容");
    assert.equal(image.kind, "image");
    assert.equal(image.mime, "image/png");
    // 同一个名字的副本各自独立，字节不互相覆盖
    assert.equal((await readFile(join(room.attachments, first.id, "报表.xlsx"), "utf8")), "one");
    assert.equal((await readFile(join(room.attachments, second.id, "报表.xlsx"), "utf8")), "two");
    // 原文件被移动或删除后，取回的仍是发送时的副本
    await rm(join(one, "报表.xlsx"));
    assert.equal((await readFile(join(room.attachments, first.id, "报表.xlsx"), "utf8")), "one");
    assert.equal((await store.claim([first.id])).length, 1);
  } finally {
    await rm(room.root, { recursive: true, force: true });
  }
});

test("分块接收的附件与整批导入走同一套登记和回收", async () => {
  const room = await workspace();
  try {
    const store = createAttachmentStore({ root: room.attachments, owner: () => undefined });
    const begin = await store.beginUpload({ name: "口述.txt", size: 5, mime: "text/plain" });
    await store.writeChunk(begin.id, 0, new Uint8Array([1, 2, 3]));
    await assert.rejects(() => store.writeChunk(begin.id, 1, new Uint8Array([4])), /顺序异常/);
    await store.writeChunk(begin.id, 3, new Uint8Array([4, 5]));
    const attachment = await store.finishUpload(begin.id);
    assert.equal(attachment.size, 5);
    assert.equal(attachment.readable, true);
    const claimed = await store.claim([attachment.id]);
    assert.equal(claimed.length, 1);
    assert.ok(await stat(join(room.attachments, attachment.id)).then(() => true));
    await store.removeDraft(attachment.id);
    await assert.rejects(() => stat(join(room.attachments, attachment.id)));
    // 复制中断：放弃接收后不留下半截副本
    const broken = await store.beginUpload({ name: "中断.bin", size: 4 });
    await store.writeChunk(broken.id, 0, new Uint8Array([1, 2]));
    await store.abortUpload(broken.id);
    await assert.rejects(() => stat(join(room.attachments, broken.id)));
  } finally {
    await rm(room.root, { recursive: true, force: true });
  }
});

test("超过数量、缺少授权和失效副本都会给出具体文件", async () => {
  const room = await workspace();
  try {
    const store = createAttachmentStore({ root: room.attachments, owner: () => undefined });
    const files: string[] = [];
    for (let index = 0; index < 21; index += 1) {
      const path = join(room.source, "f" + index + ".txt");
      await writeFile(path, String(index));
      files.push(path);
    }
    const results = await store.importPaths(files);
    assert.equal(results.filter((item) => item.ok).length, 20);
    assert.equal(results[20].ok, false);
    assert.match(results[20].error ?? "", /最多添加 20/);
    await assert.rejects(() => store.claim(["missing-id"]), /附件已失效/);
    const first = results[0].attachment!;
    await store.claim([first.id]);
    const other = createAttachmentStore({ root: room.attachments, owner: () => "another" });
    await other.pruneOrphans(new Set([first.id]));
    // 已发送副本被任务引用时不能被启动清理误删
    assert.ok(await stat(join(room.attachments, first.id)).then(() => true));
  } finally {
    await rm(room.root, { recursive: true, force: true });
  }
});

test("任务附件写入快照并可随任务删除清理", async () => {
  const room = await workspace();
  try {
    const db = new Store(join(room.root, "state.db"));
    const workspaceId = db.workspace(join(room.root, "w"), "ask");
    const { id: runId } = db.begin({
      workspace: workspaceId,
      requestId: "req-1",
      prompt: "整理这批附件",
      bases: [],
    });
    db.recordAttachments(runId, [
      { id: "a1", name: "报表.xlsx", file: "报表.xlsx", size: 3, readable: true },
      { id: "a2", name: "示意图.png", file: "示意图.png", size: 4, mime: "image/png", kind: "image", readable: true },
      { id: "a3", name: "压缩包.zip", file: "压缩包.zip", size: 5, readable: false },
    ]);
    const snapshot = db.snapshot();
    const run = snapshot.runs.find((item) => item.id === runId)!;
    assert.deepEqual(run.attachments?.map((item) => item.name), ["报表.xlsx", "示意图.png", "压缩包.zip"]);
    assert.equal(run.attachments?.[1].kind, "image");
    assert.equal(run.attachments?.[2].readable, false);
    assert.deepEqual(db.attachmentIdsOfSession(run.session).sort(), ["a1", "a2", "a3"]);
    // 删除任务时附件行随 runs 级联清除（与项目管理里的删除顺序一致）
    db.db.prepare("DELETE FROM events WHERE run=?").run(runId);
    db.db.prepare("DELETE FROM runs WHERE id=?").run(runId);
    assert.deepEqual(db.attachmentIds(), []);
    db.db.close();
  } finally {
    await rm(room.root, { recursive: true, force: true }).catch(() => undefined);
  }
});
