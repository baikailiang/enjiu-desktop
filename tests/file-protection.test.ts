import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import ExcelJS from "exceljs";
import { FileProtection } from "../packages/agent-engine/file-protection";
import { taskCommand, taskFile } from "../packages/agent-engine/task-access";

const source = { run: "run", session: "session", taskTitle: "更新采购台账", owner: "owner-a" };

test("显式批量删除先展示完整清单，一次审批后逐个备份", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-batch-delete-"));
  const db = new DatabaseSync(":memory:");
  try {
    const names = ["批量甲.txt", "批量乙.txt"];
    const backups = join(root, "backup");
    const protection = new FileProtection(db, backups);
    for (const name of names) await writeFile(join(root, name), name);
    const args = { action: "delete", paths: JSON.stringify(names) };
    const access = {
      root, mode: "auto" as const, protectedRoots: [backups], signal: new AbortController().signal,
      overwrite: (path: string, approval: boolean, action?: "delete" | "overwrite") =>
        protection.begin(source, path, approval, action),
    };
    await assert.rejects(taskFile(args, { ...access, confirm: async () => { throw Error("拒绝"); } }), /拒绝/);
    for (const name of names) assert.equal(await readFile(join(root, name), "utf8"), name);
    let approvals = 0;
    const response = await taskFile(args, { ...access, confirm: async message => {
      approvals++;
      assert.match(message, /删除以下 2 个文件/);
      for (const name of names) assert.ok(message.includes(name));
    } });
    assert.equal(approvals, 1);
    assert.equal(JSON.parse(response).deleted.length, 2);
    for (const row of protection.list(source.owner, "")) {
      assert.equal(row.approval, "approved");
      await protection.restore(row.id, source.owner);
    }
    for (const name of names) assert.equal(await readFile(join(root, name), "utf8"), name);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("并行备份遵守总额度，回收站删除保留可恢复备份", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-backup-limits-"));
  const db = new DatabaseSync(":memory:");
  try {
    const backups = join(root, "backups");
    const original = Buffer.alloc(600 * 1024, 65);
    await Promise.all(["one.txt", "two.txt"].map(name => writeFile(join(root, name), original)));
    const protection = new FileProtection(db, backups, undefined,
      () => ({ totalBackupMiB: 1, fileBackupMiB: 1, preferTrash: true, bulkDeleteThreshold: 0 }));
    const access = {
      root, mode: "auto" as const, protectedRoots: [backups], signal: new AbortController().signal,
      confirm: async () => {}, overwrite: (path: string, approval: boolean, action?: "delete" | "overwrite") =>
        protection.begin(source, path, approval, action),
      trashFile: async (path: string) => { await rename(path, join(root, "recycled.txt")); },
    };
    const attempts = await Promise.allSettled(["one.txt", "two.txt"].map(path => taskFile({ action: "delete", path }, access)));
    assert.equal(attempts.filter(item => item.status === "fulfilled").length, 1);
    const rejected = attempts.find(item => item.status === "rejected")!;
    assert.match(String(rejected.reason), /自动备份总容量不足/);
    const rows = protection.list(source.owner, "");
    const deleted = rows.find(row => row.state === "deleted")!;
    const preserved = rows.find(row => row.state === "failed")!;
    assert.deepEqual(await readFile(join(root, "recycled.txt")), original);
    assert.deepEqual(await readFile(preserved.path), original);
    await protection.restore(deleted.id, source.owner);
    assert.deepEqual(await readFile(deleted.path), original);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("文件覆盖需要先批准和备份，记录按账号隔离，恢复保留覆盖后用户改动", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-file-protection-"));
  const databasePath = join(root, "audit.sqlite");
  const backups = join(root, "backup");
  const name = "采购台账.txt";
  const target = join(root, name);
  const db = new DatabaseSync(databasePath);
  try {
    const protection = new FileProtection(db, backups);
    const access = {
      root, mode: "auto" as const, protectedRoots: [backups], signal: new AbortController().signal,
      overwrite: (path: string, approval: boolean) => protection.begin(source, path, approval),
    };
    const update = { action: "write", path: name, content: "更新后" };
    await writeFile(target, "原版");
    await assert.rejects(taskFile(update, { ...access, confirm: async text => {
      assert.ok(text.includes(target));
      assert.match(text, /安全规则.*备份原版/);
      assert.equal(await readFile(target, "utf8"), "原版");
      throw Error("拒绝");
    } }), /拒绝/);
    const denied = protection.list(source.owner, "采购台账")[0];
    assert.equal(denied.approval, "denied");
    assert.equal(denied.state, "failed");
    assert.equal(await readFile(target, "utf8"), "原版");
    await assert.rejects(readdir(backups), { code: "ENOENT" });
    await assert.rejects(protection.restore(denied.id, source.owner), /没有可恢复/);

    await taskFile(update, { ...access, confirm: async () => {} });
    const entry = protection.list(source.owner, name).find(row => row.state === "overwritten")!;
    assert.equal(entry.approval, "approved");
    assert.deepEqual(protection.list("owner-b", ""), []);
    await assert.rejects(protection.restore(entry.id, "owner-b"), /没有可恢复/);
    assert.equal(await readFile(target, "utf8"), "更新后");
    assert.equal(await readFile(join(backups, entry.id + ".bak"), "utf8"), "原版");

    await writeFile(target, "用户再次修改");
    await assert.rejects(protection.restore(entry.id, source.owner), /当前版本已保留/);
    assert.equal(await readFile(target, "utf8"), "用户再次修改");
    await writeFile(target, "更新后");
    const reopened = new DatabaseSync(databasePath);
    try {
      const afterRestart = new FileProtection(reopened, backups);
      await afterRestart.restore(entry.id, source.owner);
      const restored = afterRestart.list(source.owner, name).find(row => row.id === entry.id);
      assert.equal(restored?.state, "restored");
      assert.ok(restored?.restoredAt);
      assert.equal(await readFile(target, "utf8"), "原版");
    } finally {
      reopened.close();
    }

    const unavailable = join(root, "unavailable");
    await writeFile(unavailable, "无法作为备份目录");
    const blocked = new FileProtection(db, unavailable);
    await assert.rejects(taskFile(update, {
      ...access, confirm: async () => {}, overwrite: (path, approval) => blocked.begin(source, path, approval),
    }), /覆盖前备份未完成/);
    assert.equal(await readFile(target, "utf8"), "原版");
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("受限 PowerShell 覆盖采购台账后可按字节恢复原 XLSX", { skip: process.platform !== "win32", timeout: 45_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-file-protection-xlsx-"));
  const db = new DatabaseSync(":memory:");
  try {
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    const name = "采购台账.xlsx";
    const target = join(workspace, name);
    const input = "更新版本.xlsx";
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("采购");
    sheet.getCell("A1").value = "原始台账";
    await workbook.xlsx.writeFile(target);
    sheet.getCell("A1").value = "更新数据";
    await workbook.xlsx.writeFile(join(workspace, input));
    const before = await readFile(target);
    const replacement = await readFile(join(workspace, input));
    const protection = new FileProtection(db, join(root, "backup"));
    let prompted = false;
    const result = JSON.parse(await taskCommand(`Copy-Item -LiteralPath '${input}' -Destination '${name}'`, {
      root: workspace, mode: "auto", protectedRoots: [], signal: new AbortController().signal,
      confirm: async text => {
        prompted = true;
        assert.ok(text.includes(name + "（覆盖）"));
        assert.match(text, /写回前先备份原版/);
        assert.deepEqual(await readFile(target), before);
      },
      overwrite: (path, approval) => protection.begin(source, path, approval),
    }, { inputs: JSON.stringify([input]), outputs: JSON.stringify([name]) }));
    assert.ok(prompted);
    assert.deepEqual(result.saved, [name]);
    assert.deepEqual(await readFile(target), replacement);
    const [entry] = protection.list(source.owner, name);
    assert.equal(entry.state, "overwritten");
    await protection.restore(entry.id, source.owner);
    assert.deepEqual(await readFile(target), before);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("受控删除先备份，恢复与另存副本均保留现有同名文件", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-file-deletion-"));
  const db = new DatabaseSync(":memory:");
  try {
    const protection = new FileProtection(db, join(root, "backups"));
    const target = join(root, "原始台账.txt");
    const copy = join(root, "恢复副本.txt");
    const original = Buffer.from([0, 42, 255]);
    await writeFile(target, original);
    await taskFile({ action: "delete", path: target }, {
      mode: "auto", root, protectedRoots: [], signal: new AbortController().signal,
      confirm: async message => {
        assert.match(message, /删除文件.*备份原版/s);
        assert.deepEqual(await readFile(target), original);
      },
      overwrite: (path, approval, action) => protection.begin(source, path, approval, action),
    });
    await assert.rejects(readFile(target), { code: "ENOENT" });
    const [entry] = protection.list(source.owner, "");
    assert.equal(entry.action, "delete");
    assert.equal(entry.state, "deleted");
    assert.equal(protection.exportName(entry.id, source.owner), "原始台账.txt");
    await writeFile(target, "用户重建");
    await assert.rejects(protection.restore(entry.id, source.owner), /当前版本已保留/);
    assert.equal(await readFile(target, "utf8"), "用户重建");
    await protection.exportBackup(entry.id, source.owner, copy);
    assert.deepEqual(await readFile(copy), original);
    await assert.rejects(protection.exportBackup(entry.id, source.owner, copy), /已有同名文件/);
    await rm(target);
    await protection.restore(entry.id, source.owner);
    assert.deepEqual(await readFile(target), original);
    assert.equal(protection.list(source.owner, "")[0].state, "restored");
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
