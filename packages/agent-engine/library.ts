import { randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  LibraryEntry,
  LibraryFolder,
  LibraryList,
} from "../contracts/library";
import { attachmentFiles } from "../contracts/media";

const MAX_FILE = 32 * 1024 * 1024;

export const libraryExtensions = attachmentFiles;

export function personalRef(id: string) {
  return "library:personal:" + id;
}

export function artifactRef(id: string) {
  return "library:artifact:" + id;
}

export type LibraryRef =
  | { source: "personal"; id: string }
  | { source: "artifact"; id: string }
  | { source: "team"; teamId: string; fileId: string };

export function parseLibraryRef(value: string): LibraryRef | undefined {
  const ref = String(value || "");
  if (ref.startsWith("library:personal:")) {
    const id = ref.slice("library:personal:".length);
    return id ? { source: "personal", id } : undefined;
  }
  if (ref.startsWith("library:artifact:")) {
    const id = ref.slice("library:artifact:".length);
    return id ? { source: "artifact", id } : undefined;
  }
  if (ref.startsWith("library:team:")) {
    const parts = ref.split(":");
    if (parts.length === 4 && parts[2] && parts[3])
      return { source: "team", teamId: parts[2], fileId: parts[3] };
    return undefined;
  }
  return undefined;
}

function safeName(value: string) {
  const name = String(value ?? "").trim();
  if (!name || name.length > 100 || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name))
    throw Error("名称限 1 至 100 字，且不能包含路径字符");
  return name;
}

function fileDetail(name: string) {
  const ext = extname(name).replace(".", "").toUpperCase();
  return ext ? ext + " 文件" : "文件";
}

interface ItemRow {
  id: string;
  parent: string;
  name: string;
  kind: string;
  size: number;
  ext: string;
  created: number;
  updated: number;
  trashed: number;
  favorite: number;
  opened: number;
}

export class LibraryStorage {
  private db: DatabaseSync;
  private root: string;

  constructor(db: DatabaseSync, root: string) {
    this.db = db;
    this.root = root;
    mkdirSync(join(root, "files"), { recursive: true });
    mkdirSync(join(root, "tmp"), { recursive: true });
    db.exec(`
      CREATE TABLE IF NOT EXISTS library_items(
        id TEXT PRIMARY KEY,
        parent TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        size INTEGER NOT NULL DEFAULT 0,
        ext TEXT NOT NULL DEFAULT '',
        created INTEGER NOT NULL,
        updated INTEGER NOT NULL,
        trashed INTEGER NOT NULL DEFAULT 0,
        favorite INTEGER NOT NULL DEFAULT 0,
        opened INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS library_refs(
        ref TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        favorite INTEGER NOT NULL DEFAULT 0,
        opened INTEGER NOT NULL DEFAULT 0,
        updated INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS library_items_parent ON library_items(parent, trashed);
    `);
  }

  private entry(row: ItemRow): LibraryEntry {
    return {
      ref: personalRef(row.id),
      source: "personal",
      kind: row.kind === "folder" ? "folder" : "file",
      name: row.name,
      size: Number(row.size),
      detail: row.kind === "folder" ? "文件夹" : fileDetail(row.name),
      parent: row.parent || null,
      favorite: Boolean(row.favorite),
      opened: Number(row.opened),
      updated: Number(row.updated),
    };
  }

  /** 文件夹大小 = 其下所有文件（含子文件夹）的字节总和 */
  private folderSize(id: string) {
    const row = this.db
      .prepare(
        `WITH RECURSIVE tree(id) AS (
           SELECT id FROM library_items WHERE parent = ? AND trashed = 0
           UNION ALL
           SELECT item.id FROM library_items item JOIN tree ON item.parent = tree.id WHERE item.trashed = 0
         )
         SELECT COALESCE(SUM(item.size), 0) AS total
         FROM library_items item JOIN tree ON tree.id = item.id
         WHERE item.trashed = 0 AND item.kind = 'file'`,
      )
      .get(id) as { total: number } | undefined;
    return Number(row?.total ?? 0);
  }

  private entriesWithFolderSize(rows: ItemRow[]) {
    return rows.map((row) => {
      const entry = this.entry(row);
      if (entry.kind === "folder") entry.size = this.folderSize(row.id);
      return entry;
    });
  }

  private row(id: string) {
    return this.db.prepare("SELECT * FROM library_items WHERE id=? AND trashed=0").get(id) as unknown as
      | ItemRow
      | undefined;
  }

  entryById(id: string) {
    return this.entry(this.requireItem(id));
  }

  private requireItem(id: string) {
    const row = this.row(id);
    if (!row) throw Error("资料已移动或删除，请刷新后重试");
    return row;
  }

  private requireFolder(parent: string | null | undefined) {
    if (!parent) return "";
    const row = this.requireItem(parent);
    if (row.kind !== "folder") throw Error("目标位置不是文件夹");
    return row.id;
  }

  private duplicate(parent: string, name: string, ignore = "") {
    return Boolean(
      this.db
        .prepare("SELECT 1 FROM library_items WHERE trashed=0 AND parent=? AND lower(name)=lower(?) AND id<>?")
        .get(parent, name, ignore),
    );
  }

  private breadcrumbs(parent: string) {
    const rows: LibraryList["breadcrumbs"] = [{ id: "", name: "个人资料" }];
    const chain: ItemRow[] = [];
    let cursor = parent;
    while (cursor) {
      const row = this.row(cursor);
      if (!row) break;
      chain.unshift(row);
      cursor = row.parent;
    }
    for (const row of chain) rows.push({ id: row.id, name: row.name });
    return rows;
  }

  pickPersonal(query = ""): LibraryEntry[] {
    const keyword = String(query ?? "").trim();
    const rows = this.db
      .prepare(
        "SELECT * FROM library_items WHERE trashed=0 AND kind='file'" +
          (keyword ? " AND name LIKE ?" : "") +
          " ORDER BY opened DESC, updated DESC, name COLLATE NOCASE",
      )
      .all(...(keyword ? ["%" + keyword + "%"] : [])) as unknown as ItemRow[];
    return rows.map((row) => {
      const entry = this.entry(row);
      const folders = this.breadcrumbs(row.parent).slice(1).map((crumb) => crumb.name);
      entry.detail = ["我的文档", ...folders].join(" / ");
      return entry;
    });
  }

  listPersonal(parent: string | null | undefined, query = ""): LibraryList {
    const folder = this.requireFolder(parent);
    const keyword = String(query ?? "").trim();
    if (keyword) {
      const rows = this.db
        .prepare("SELECT * FROM library_items WHERE trashed=0 AND parent=? AND name LIKE ? ORDER BY CASE kind WHEN 'folder' THEN 0 ELSE 1 END, name COLLATE NOCASE")
        .all(folder, "%" + keyword + "%") as unknown as ItemRow[];
      return { entries: this.entriesWithFolderSize(rows), breadcrumbs: this.breadcrumbs(folder) };
    }
    const rows = this.db
      .prepare("SELECT * FROM library_items WHERE trashed=0 AND parent=? ORDER BY CASE kind WHEN 'folder' THEN 0 ELSE 1 END, name COLLATE NOCASE")
      .all(folder) as unknown as ItemRow[];
    return { entries: this.entriesWithFolderSize(rows), breadcrumbs: this.breadcrumbs(folder) };
  }

  folders(): LibraryFolder[] {
    const rows = this.db
      .prepare("SELECT id,name,parent FROM library_items WHERE trashed=0 AND kind='folder' ORDER BY name COLLATE NOCASE")
      .all() as Array<{ id: string; name: string; parent: string }>;
    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      parent: row.parent ? String(row.parent) : null,
    }));
  }

  createFolder(parent: string | null | undefined, value: string) {
    const folder = this.requireFolder(parent);
    const name = safeName(value);
    if (this.duplicate(folder, name)) throw Error("同一位置已有同名资料");
    const id = randomUUID(),
      now = Date.now();
    this.db
      .prepare("INSERT INTO library_items(id,parent,name,kind,size,ext,created,updated) VALUES(?,?,?,?,0,'',?,?)")
      .run(id, folder, name, "folder", now, now);
    return this.entry(this.requireItem(id));
  }

  async importFiles(paths: string[], parent: string | null | undefined) {
    const folder = this.requireFolder(parent);
    const imported: LibraryEntry[] = [];
    const failed: Array<{ name: string; reason: string }> = [];
    for (const source of paths.slice(0, 20)) {
      const displayName = basename(source);
      let temp = "";
      let target = "";
      let committed = false;
      try {
        const info = await lstat(source);
        if (!info.isFile() || info.isSymbolicLink()) {
          failed.push({ name: displayName, reason: "不是可导入的文件" });
          continue;
        }
        if (info.size > MAX_FILE) {
          failed.push({ name: displayName, reason: "文件超过 32 MiB" });
          continue;
        }
        const name = safeName(displayName);
        if (!libraryExtensions.test(name) || name.startsWith("~$")) {
          failed.push({ name, reason: "格式不支持" });
          continue;
        }
        if (this.duplicate(folder, name)) {
          failed.push({ name, reason: "同一位置已有同名资料" });
          continue;
        }
        const id = randomUUID(),
          ext = extname(name).toLowerCase(),
          now = Date.now();
        temp = join(this.root, "tmp", id + ext);
        target = join(this.root, "files", id + ext);
        await copyFile(source, temp);
        const copied = await stat(temp);
        if (!copied.isFile() || copied.size > MAX_FILE) throw Error("资料复制失败：文件过大");
        await rename(temp, target);
        temp = "";
        this.db
          .prepare("INSERT INTO library_items(id,parent,name,kind,size,ext,created,updated) VALUES(?,?,?,?,?,?,?,?)")
          .run(id, folder, name, "file", copied.size, ext, now, now);
        committed = true;
        imported.push(this.entry(this.requireItem(id)));
      } catch (error) {
        failed.push({
          name: displayName,
          reason: error instanceof Error ? error.message : "导入失败",
        });
      } finally {
        if (temp) await rm(temp, { force: true }).catch(() => undefined);
        if (!committed && target) await rm(target, { force: true }).catch(() => undefined);
      }
    }
    return { imported, failed };
  }

  renameItem(id: string, value: string) {
    const row = this.requireItem(id);
    const name = safeName(value);
    if (this.duplicate(row.parent, name, row.id)) throw Error("同一位置已有同名资料");
    this.db.prepare("UPDATE library_items SET name=?,updated=? WHERE id=?").run(name, Date.now(), id);
  }

  moveItem(id: string, parent: string | null | undefined) {
    const row = this.requireItem(id);
    const target = this.requireFolder(parent);
    if (row.kind === "folder") {
      if (target === id) throw Error("不能移动到自身");
      const seen = new Set<string>([id]);
      let cursor = target;
      while (cursor) {
        if (seen.has(cursor)) throw Error("不能移动到自身或子文件夹");
        const current = this.row(cursor);
        if (!current) break;
        seen.add(cursor);
        cursor = current.parent;
      }
    }
    if (this.duplicate(target, row.name, id)) throw Error("同一位置已有同名资料");
    this.db.prepare("UPDATE library_items SET parent=?,updated=? WHERE id=?").run(target, Date.now(), id);
  }

  async deleteItem(id: string) {
    const row = this.requireItem(id);
    const rows: ItemRow[] = [row];
    if (row.kind === "folder") {
      const pending = [row.id];
      while (pending.length) {
        const current = pending.shift()!;
        const children = this.db
          .prepare("SELECT * FROM library_items WHERE parent=?")
          .all(current) as unknown as ItemRow[];
        for (const child of children) {
          rows.push(child);
          if (child.kind === "folder") pending.push(child.id);
        }
      }
    }
    for (const item of rows) {
      if (item.kind === "file") {
        await rm(join(this.root, "files", item.id + item.ext), { force: true });
      }
      this.db.prepare("DELETE FROM library_refs WHERE ref=?").run(personalRef(item.id));
      this.db.prepare("DELETE FROM library_items WHERE id=?").run(item.id);
    }
  }

  personalPath(id: string) {
    const row = this.requireItem(id);
    if (row.kind !== "file") throw Error("文件夹不能作为任务资料");
    const path = join(this.root, "files", row.id + row.ext);
    if (!existsSync(path)) throw Error("资料文件已被移动或删除，请重新选择");
    return { id: row.id, name: row.name, path };
  }

  remember(
    ref: string,
    meta: { source: string; kind: string; name: string; detail?: string },
    opened = true,
  ) {
    const now = Date.now();
    if (opened) {
      this.db
        .prepare(`INSERT INTO library_refs(ref,source,kind,name,detail,favorite,opened,updated)
          VALUES(?,?,?,?,?,0,?,?)
          ON CONFLICT(ref) DO UPDATE SET source=excluded.source,kind=excluded.kind,name=excluded.name,detail=excluded.detail,opened=excluded.opened,updated=excluded.updated`)
        .run(ref, meta.source, meta.kind, meta.name, meta.detail ?? "", now, now);
    } else {
      this.db
        .prepare(`INSERT INTO library_refs(ref,source,kind,name,detail,favorite,opened,updated)
          VALUES(?,?,?,?,?,0,0,?)
          ON CONFLICT(ref) DO UPDATE SET source=excluded.source,kind=excluded.kind,name=excluded.name,detail=excluded.detail,updated=excluded.updated`)
        .run(ref, meta.source, meta.kind, meta.name, meta.detail ?? "", now);
    }
    const parsed = parseLibraryRef(ref);
    if (opened && parsed?.source === "personal")
      this.db.prepare("UPDATE library_items SET opened=?,updated=? WHERE id=?").run(now, now, parsed.id);
  }

  isFavorite(ref: string) {
    const row = this.db.prepare("SELECT favorite FROM library_refs WHERE ref=?").get(ref) as
      | { favorite: number }
      | undefined;
    if (row) return Boolean(row.favorite);
    const parsed = parseLibraryRef(ref);
    if (parsed?.source === "personal") {
      const item = this.row(parsed.id);
      return Boolean(item?.favorite);
    }
    return false;
  }

  setFavorite(ref: string, favorite: boolean, meta: { source: string; kind: string; name: string; detail?: string }) {
    this.remember(ref, meta, false);
    this.db.prepare("UPDATE library_refs SET favorite=? WHERE ref=?").run(favorite ? 1 : 0, ref);
    const parsed = parseLibraryRef(ref);
    if (parsed?.source === "personal")
      this.db.prepare("UPDATE library_items SET favorite=? WHERE id=?").run(favorite ? 1 : 0, parsed.id);
  }

  refMeta(ref: string) {
    return this.db
      .prepare("SELECT source,kind,name,detail FROM library_refs WHERE ref=?")
      .get(ref) as unknown as
      | { source: string; kind: string; name: string; detail: string }
      | undefined;
  }

  listRefs(mode: "recent" | "favorites"): LibraryList {
    const rows = this.db
      .prepare(
        mode === "favorites"
          ? "SELECT * FROM library_refs WHERE favorite=1 AND source<>'project' ORDER BY updated DESC LIMIT 200"
          : "SELECT * FROM library_refs WHERE opened>0 AND source<>'project' ORDER BY opened DESC LIMIT 200",
      )
      .all() as Array<{
      ref: string;
      source: string;
      kind: string;
      name: string;
      detail: string;
      favorite: number;
      opened: number;
      updated: number;
    }>;
    return {
      breadcrumbs: [{ id: "", name: mode === "favorites" ? "收藏" : "最近" }],
      entries: rows.map((row) => ({
        ref: String(row.ref),
        source: row.source as LibraryEntry["source"],
        kind: row.kind as LibraryEntry["kind"],
        name: String(row.name),
        size: 0,
        detail: String(row.detail || ""),
        parent: null,
        favorite: Boolean(row.favorite),
        opened: Number(row.opened),
        updated: Number(row.updated),
      })),
    };
  }
}

/** 解析 CSV：支持引号转义与 CRLF，按行列上限截断，避免超大文件拖慢预览 */
