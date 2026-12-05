import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, link, lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FileOverwriteEntry } from "../contracts/file-protection";
import { defaultFileProtection, type FileProtectionSettings } from "../contracts/security";

type RecoveryRow = Pick<FileOverwriteEntry, "action" | "path" | "state"> & {
  beforeHash: string | null;
  afterHash: string | null;
};
type TaskSource = { run: string; session: string; taskTitle: string; owner: string };

async function digest(path: string) {
  const hash = createHash("sha256");
  for await (const data of createReadStream(path)) hash.update(data);
  return hash.digest("hex");
}

async function verifyParent(path: string) {
  if (relative(path, join(await realpath(dirname(path)), basename(path))))
    throw Error("文件位置已变化，无法安全恢复");
}

async function fileVersion(path: string) {
  await verifyParent(path);
  const info = await lstat(path, { bigint: true });
  if (!info.isFile())
    throw Error("文件位置已变化，无法安全恢复");
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/");
}

export class FileProtection {
  private mutating = new Set<string>();
  private backupTail = Promise.resolve();

  constructor(private db: DatabaseSync, private root: string, private changed?: () => void,
    private settings: () => FileProtectionSettings = () => defaultFileProtection) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS file_overwrites(
        id TEXT PRIMARY KEY, run TEXT NOT NULL, session TEXT NOT NULL, taskTitle TEXT NOT NULL,
        owner TEXT NOT NULL, path TEXT NOT NULL, at INTEGER NOT NULL, approval TEXT NOT NULL,
        state TEXT NOT NULL, beforeHash TEXT, afterHash TEXT, restoredAt INTEGER
      );
      CREATE INDEX IF NOT EXISTS file_overwrites_time ON file_overwrites(at DESC);
      UPDATE file_overwrites SET state='failed' WHERE state='pending';
    `);
    if (!db.prepare("PRAGMA table_info(file_overwrites)").all().some(column => column.name === "action"))
      db.exec("ALTER TABLE file_overwrites ADD COLUMN action TEXT NOT NULL DEFAULT 'overwrite'");
  }

  private backupPath(id: string) {
    return join(this.root, id + ".bak");
  }

  private async copyBackup(path: string, backup: string, check: () => Promise<void>, signal: AbortSignal) {
    const previous = this.backupTail;
    let release!: () => void;
    this.backupTail = new Promise<void>(resolve => { release = resolve; });
    try {
      await previous;
      signal.throwIfAborted();
      const { totalBackupMiB, fileBackupMiB } = this.settings();
      const size = (await lstat(path)).size;
      const mib = 1024 * 1024;
      if (fileBackupMiB && size > fileBackupMiB * mib) throw Error("文件超过单文件备份上限");
      if (totalBackupMiB) {
        let used = size;
        for (const entry of await readdir(this.root, { withFileTypes: true })) {
          if (!entry.isFile() || !/^[a-f0-9-]{36}\.bak$/.test(entry.name)) continue;
          used += (await lstat(join(this.root, entry.name)).catch(error => {
            if (error.code !== "ENOENT") throw error;
          }))?.size ?? 0;
          if (used > totalBackupMiB * mib) break;
        }
        if (used > totalBackupMiB * mib) throw Error("自动备份总容量不足");
      }
      await check();
      signal.throwIfAborted();
      await copyFile(path, backup, constants.COPYFILE_EXCL);
    } finally {
      release();
    }
  }

  private async mutate(path: string, action: () => Promise<void>) {
    const key = process.platform === "win32" ? path.toLowerCase() : path;
    if (this.mutating.has(key)) throw Error("此文件正在写入或恢复，请稍后重试");
    this.mutating.add(key);
    try { await action(); } finally { this.mutating.delete(key); }
  }

  begin(task: TaskSource, path: string, requiresApproval: boolean, action: FileOverwriteEntry["action"] = "overwrite") {
    const id = randomUUID();
    const backup = this.backupPath(id);
    let applied = false;
    this.db.prepare(`INSERT INTO file_overwrites(id,run,session,taskTitle,owner,path,at,approval,state,action)
      VALUES(?,?,?,?,?,?,?,?,'pending',?)`).run(
      id, task.run, task.session, task.taskTitle, task.owner, path, Date.now(), requiresApproval ? "pending" : "authorized", action,
    );
    this.changed?.();
    return {
      mutate: (action: () => Promise<void>) => this.mutate(path, action),
      approved: () => {
        this.db.prepare("UPDATE file_overwrites SET approval='approved' WHERE id=? AND approval='pending'").run(id);
        this.changed?.();
      },
      failed: async () => {
        if (applied) return;
        const result = this.db.prepare(`UPDATE file_overwrites SET state='failed',beforeHash=NULL,afterHash=NULL,
          approval=CASE WHEN approval='pending' THEN 'denied' ELSE approval END
          WHERE id=? AND state IN ('pending','prepared')`).run(id);
        if (result.changes) {
          await unlink(backup).catch(() => undefined);
          this.changed?.();
        }
      },
      prepare: async (replacement: string | Buffer | null, check: () => Promise<void>, signal: AbortSignal) => {
        let copied = false;
        try {
          await mkdir(this.root, { recursive: true });
          await check();
          signal.throwIfAborted();
          await this.copyBackup(path, backup, check, signal);
          copied = true;
          const saved = await open(backup, "r+");
          try { await saved.sync(); } finally { await saved.close(); }
          const beforeHash = await digest(backup);
          await check();
          signal.throwIfAborted();
          const afterHash = replacement === null ? null : createHash("sha256").update(replacement).digest("hex");
          this.db.prepare("UPDATE file_overwrites SET state='prepared',beforeHash=?,afterHash=? WHERE id=?")
            .run(beforeHash, afterHash, id);
          this.changed?.();
        } catch (error) {
          if (copied) await unlink(backup).catch(() => undefined);
          const reason = error instanceof Error ? error.message : String(error);
          throw Error((action === "delete" ? "删除" : "覆盖") + "前备份未完成，操作已停止：" + reason, { cause: error });
        }
      },
      complete: () => {
        applied = true;
        this.db.prepare("UPDATE file_overwrites SET state=? WHERE id=?").run(action === "delete" ? "deleted" : "overwritten", id);
        this.changed?.();
      },
    };
  }

  list(owner: string, query: string): FileOverwriteEntry[] {
    const keyword = query.trim().slice(0, 200);
    const rows = this.db.prepare(`SELECT id,taskTitle,path,at,approval,state,restoredAt,action
      FROM file_overwrites WHERE (owner='' OR owner=?)
      AND (instr(lower(path),lower(?))>0 OR instr(lower(taskTitle),lower(?))>0)
      ORDER BY at DESC,rowid DESC LIMIT 100`).all(owner, keyword, keyword);
    return (rows as unknown as (Omit<FileOverwriteEntry, "restoredAt"> & { restoredAt: number | null })[])
      .map(row => ({ ...row, restoredAt: row.restoredAt ?? undefined }));
  }

  private recoverable(id: string, owner: string, forCopy = false) {
    const row = this.db.prepare(`SELECT path,state,beforeHash,afterHash,action FROM file_overwrites
      WHERE id=? AND (owner='' OR owner=?)`).get(id, owner) as RecoveryRow | undefined;
    if (!row || !row.beforeHash || (!["overwritten", "deleted", "prepared"].includes(row.state) && !(forCopy && row.state === "restored")))
      throw Error("该记录没有可恢复的文件");
    return { ...row, beforeHash: row.beforeHash, afterHash: row.afterHash };
  }

  restoreInfo(id: string, owner: string) {
    const { path, action } = this.recoverable(id, owner);
    return { path, action };
  }

  async restore(id: string, owner: string) {
    const { path } = this.restoreInfo(id, owner);
    await this.mutate(path, () => this.restoreVersion(id, owner));
  }

  private async restoreVersion(id: string, owner: string) {
    const row = this.recoverable(id, owner);
    const temporary = join(dirname(row.path), ".steplume-restore-" + randomUUID() + ".tmp");
    try {
      if (row.action === "delete") {
        await verifyParent(row.path);
        await this.copyVerified(id, row.beforeHash, temporary);
        await verifyParent(row.path);
        await this.writeNew(temporary, row.path);
        this.markRestored(id);
        return;
      }
      const version = await fileVersion(row.path).catch(() => { throw Error("原文件已移动、删除或无法访问"); });
      const currentHash = await digest(row.path);
      if (currentHash === row.beforeHash && row.state === "overwritten") {
        // The same version may already have been restored manually or before an interrupted database update.
        if (await fileVersion(row.path) !== version) throw Error("文件已变化，请重新核对");
      } else {
        if (currentHash !== row.afterHash)
          throw Error("文件在本次覆盖后已发生变化，恢复已停止，当前版本已保留");
        await this.copyVerified(id, row.beforeHash, temporary);
        if (await fileVersion(row.path) !== version) throw Error("文件已变化，请重新核对");
        await rename(temporary, row.path);
      }
      this.markRestored(id);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  private markRestored(id: string) {
    this.db.prepare("UPDATE file_overwrites SET state='restored',restoredAt=? WHERE id=?").run(Date.now(), id);
    this.changed?.();
  }

  private async copyVerified(id: string, beforeHash: string, temporary: string) {
    const backup = this.backupPath(id);
    if (!(await lstat(backup).catch(() => undefined))?.isFile()) throw Error("找不到原版备份");
    await copyFile(backup, temporary, constants.COPYFILE_EXCL);
    if (await digest(temporary) !== beforeHash) throw Error("原版备份校验失败");
  }

  private async writeNew(temporary: string, destination: string) {
    try {
      await link(temporary, destination);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw Error("此位置已有同名文件，当前版本已保留");
      if (!["EPERM", "ENOTSUP", "ENOSYS"].includes(code ?? "")) throw error;
      await copyFile(temporary, destination, constants.COPYFILE_EXCL);
    }
  }

  exportName(id: string, owner: string) {
    return basename(this.recoverable(id, owner, true).path);
  }

  async exportBackup(id: string, owner: string, destination: string) {
    const row = this.recoverable(id, owner, true);
    const canonical = join(await realpath(dirname(destination)), basename(destination));
    const temporary = join(dirname(canonical), ".steplume-copy-" + randomUUID() + ".tmp");
    try {
      await this.copyVerified(id, row.beforeHash, temporary);
      await verifyParent(canonical);
      await this.writeNew(temporary, canonical);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }
}

export type FileOverwrite = ReturnType<FileProtection["begin"]>;
