import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  LibraryStorage,
  artifactRef,
  parseLibraryRef,
  personalRef,
} from "../packages/agent-engine/library";
import { listLocalArtifacts } from "../packages/agent-engine/artifact-library";
import type { ScheduleArtifactRun } from "../packages/agent-engine/schedule";

test("个人资料导入、目录、检索、收藏与删除可持久化", async () => {
  const dir = mkdtempSync(join(tmpdir(), "steplume-library-"));
  const db = new DatabaseSync(join(dir, "library.db"));
  const library = new LibraryStorage(db, join(dir, "library"));
  try {
    const source = join(dir, "采购清单.txt");
    writeFileSync(source, "供应商 交期 30 天");
    const { imported } = await library.importFiles([source], null);
    const [file] = imported;
    assert.equal(file.name, "采购清单.txt");
    assert.equal(file.source, "personal");

    const root = library.listPersonal(null);
    assert.equal(root.entries.length, 1);
    assert.equal(root.breadcrumbs[0].name, "个人资料");
    assert.equal(root.entries[0].favorite, false);

    const folder = library.createFolder(null, "采购资料");
    library.moveItem(file.ref.slice("library:personal:".length), folder.ref.slice("library:personal:".length));
    const moved = library.listPersonal(folder.ref.slice("library:personal:".length));
    assert.deepEqual(moved.breadcrumbs.map((item) => item.name), ["个人资料", "采购资料"]);
    assert.equal(moved.entries[0].name, "采购清单.txt");

    library.renameItem(file.ref.slice("library:personal:".length), "采购清单-终版.txt");
    assert.equal(library.listPersonal(null, "终版").entries.length, 0);
    const searched = library.listPersonal(folder.ref.slice("library:personal:".length), "终版");
    assert.equal(searched.entries.length, 1);

    library.setFavorite(file.ref, true, {
      source: "personal",
      kind: "file",
      name: "采购清单-终版.txt",
      detail: "TXT 文件",
    });
    library.remember(file.ref, {
      source: "personal",
      kind: "file",
      name: "采购清单-终版.txt",
      detail: "TXT 文件",
    });
    assert.equal(library.listRefs("favorites").entries.length, 1);
    assert.equal(library.listRefs("recent").entries.length, 1);

    const filePath = library.personalPath(file.ref.slice("library:personal:".length)).path;
    await library.deleteItem(file.ref.slice("library:personal:".length));
    assert.equal(existsSync(filePath), false);
    assert.equal(library.listPersonal(folder.ref.slice("library:personal:".length)).entries.length, 0);
    assert.equal(library.listRefs("favorites").entries.length, 0);
    assert.equal(library.listRefs("recent").entries.length, 0);
    assert.throws(() => library.personalPath(file.ref.slice("library:personal:".length)), /移动或删除/);

    assert.equal(personalRef("abc"), "library:personal:abc");
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("个人资料批量导入遇同名继续处理，并拒绝越界移动", async () => {
  const dir = mkdtempSync(join(tmpdir(), "steplume-library-"));
  const db = new DatabaseSync(join(dir, "library.db"));
  const library = new LibraryStorage(db, join(dir, "library"));
  try {
    const source = join(dir, "a.txt");
    writeFileSync(source, "a");
    const first = await library.importFiles([source], null);
    assert.equal(first.imported.length, 1);
    const other = join(dir, "b.txt");
    writeFileSync(other, "b");
    const second = await library.importFiles([source, other], null);
    assert.equal(second.imported.length, 1);
    assert.equal(second.imported[0].name, "b.txt");
    assert.match(second.failed[0]?.reason ?? "", /同名/);
    const a = library.listPersonal(null).entries.find((item) => item.name === "a.txt")!;
    const folder = library.createFolder(null, "A");
    const inner = library.createFolder(folder.ref.slice("library:personal:".length), "B");
    assert.throws(
      () => library.moveItem(folder.ref.slice("library:personal:".length), inner.ref.slice("library:personal:".length)),
      /自身或子文件夹/,
    );
    assert.equal(a.kind, "file");
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("文件夹大小按递归内容汇总", async () => {
  const dir = mkdtempSync(join(tmpdir(), "steplume-library-"));
  const db = new DatabaseSync(join(dir, "library.db"));
  const library = new LibraryStorage(db, join(dir, "library"));
  try {
    const top = library.createFolder(null, "教研资料");
    const topId = top.ref.slice("library:personal:".length);
    const sub = library.createFolder(topId, "子目录");
    const subId = sub.ref.slice("library:personal:".length);
    const a = join(dir, "a.txt");
    writeFileSync(a, "a".repeat(1000));
    const b = join(dir, "b.txt");
    writeFileSync(b, "b".repeat(2000));
    await library.importFiles([a], topId);
    await library.importFiles([b], subId);

    const root = library.listPersonal(null);
    assert.equal(root.entries.find((entry) => entry.name === "教研资料")?.size, 3000);
    const inner = library.listPersonal(topId);
    assert.equal(inner.entries.find((entry) => entry.name === "子目录")?.size, 2000);
    assert.equal(inner.entries.find((entry) => entry.name === "a.txt")?.size, 1000);
    assert.equal(library.listPersonal(null, "子目录").entries.length, 0);
    const searched = library.listPersonal(topId, "子目录");
    assert.equal(searched.entries.find((entry) => entry.name === "子目录")?.size, 2000);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("本地产物文件夹按产物文件大小汇总", () => {
  const items = [
    { artifact: { id: "a1", session: "s1", title: "报告一", format: "md", state: "saved", message: "" }, run: "r1", taskTitle: "任务一", createdAt: 2 },
    { artifact: { id: "a2", session: "s1", title: "报告二", format: "md", state: "saved", message: "" }, run: "r1", taskTitle: "任务一", createdAt: 1 },
  ] as unknown as Parameters<typeof listLocalArtifacts>[0];
  const runs = new Map<string, ScheduleArtifactRun>([
    ["r1", { id: "r1", planId: "p1", planName: "每周简报", startedAt: 10, trigger: "manual" }],
  ]);
  const sizes: Record<string, number> = { a1: 1024, a2: 2048 };
  const list = listLocalArtifacts(items, runs, () => false, "", "", (id) => sizes[id] ?? 0);
  const folder = list.entries.find((entry) => entry.kind === "folder");
  assert.equal(folder?.name, "定时工作");
  assert.equal(folder?.size, 3072);
  const runFiles = listLocalArtifacts(items, runs, () => false, "scheduled/run:r1", "", (id) => sizes[id] ?? 0);
  const file = runFiles.entries.find((entry) => entry.kind === "artifact");
  assert.equal(file?.size, 1024);
});
