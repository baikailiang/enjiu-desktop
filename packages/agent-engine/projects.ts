import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import {
  copyFile,
  link,
  lstat,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Project, ProjectArtifact } from "../contracts/projects";
import { wordReport } from "./office";

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}
function safeName(name: string) {
  return (
    name
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
      .trim()
      .slice(0, 38)
      .replace(/[. ]+$/, "") || "任务"
  );
}
function taskLeaf(session: string, title: string) {
  return safeName(title) + "-" + session;
}
function directory(path: string, writable = false) {
  const real = realpathSync.native(path);
  if (!statSync(real).isDirectory() || lstatSync(path).isSymbolicLink())
    throw Error("目录已移动或指向其他位置，请重新定位：" + path);
  accessSync(real, writable ? constants.W_OK | constants.R_OK : constants.R_OK);
  return real;
}
// Check each component before creating the next, including existing junctions.
function childDirectory(root: string, ...parts: string[]) {
  let current = directory(root);
  for (const part of parts) {
    if (!part || part === "." || part === ".." || basename(part) !== part)
      throw Error("任务目录无效");
    current = join(current, part);
    if (!existsSync(current)) mkdirSync(current);
    directory(current);
  }
  return current;
}
export class ProjectStorage {
  constructor(
    private db: DatabaseSync,
    private documents: string,
    private data: string,
    private installation?: string,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,root TEXT NOT NULL,status TEXT NOT NULL,updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS project_folders(id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),path TEXT NOT NULL,UNIQUE(project,path));
      CREATE TABLE IF NOT EXISTS storage_preferences(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact_files(id TEXT PRIMARY KEY REFERENCES artifacts(id),name TEXT NOT NULL,state TEXT NOT NULL,message TEXT NOT NULL DEFAULT '');
    `);
    if (
      !db
        .prepare("PRAGMA table_info(artifact_files)")
        .all()
        .some((col) => col.name === "digest")
    )
      db.exec("ALTER TABLE artifact_files ADD COLUMN digest TEXT");
  }
  list(): Project[] {
    const folders = this.db
      .prepare("SELECT project,id,path FROM project_folders ORDER BY rowid")
      .all();
    return this.db
      .prepare("SELECT * FROM projects ORDER BY updated DESC")
      .all()
      .map((row) => ({
        id: String(row.id),
        name: String(row.name),
        root: String(row.root),
        status: row.status as Project["status"],
        updated: Number(row.updated),
        folders: folders
          .filter((f) => f.project === row.id)
          .map((f) => ({ id: String(f.id), path: String(f.path) })),
      }));
  }
  get(id: string) {
    const p = this.list().find((p) => p.id === id);
    if (!p) throw Error("工作区不存在");
    return p;
  }
  projectPath(id: string) {
    return directory(this.get(id).root);
  }
  ready(id: string) {
    const p = this.get(id);
    if (p.status !== "active") throw Error("工作区已归档或移除");
    try {
      directory(p.root, true);
      for (const f of p.folders) directory(f.path);
    } catch {
      throw Error("工作区目录不可用，请检查磁盘、重新定位或移除失效的资料目录");
    }
    return p;
  }
  materialFolders(id: string, taskRoot?: string) {
    const project = this.ready(id);
    const folders = [{ id: "main", path: project.root }, ...project.folders];
    if (taskRoot && !folders.some((f) => !relative(f.path, taskRoot)))
      folders.push({ id: "task", path: directory(taskRoot) });
    return folders;
  }
  private selected(path: string, writable: boolean) {
    const real = realpathSync.native(path);
    const data = realpathSync.native(this.data);
    const installation = this.installation
      ? realpathSync.native(this.installation)
      : undefined;
    if (inside(data, real) || inside(real, data))
      throw Error("请选择与应用私有数据分开的目录");
    if (installation && (inside(installation, real) || inside(real, installation)))
      throw Error("请选择与应用安装位置分开的目录");
    return directory(real, writable);
  }
  private name(value: string) {
    if (typeof value !== "string" || !value.trim() || value.trim().length > 80)
      throw Error("工作区名称限 1 至 80 字");
    return value.trim();
  }
  create(name: string, path: string) {
    const id = randomUUID(),
      root = this.selected(path, true);
    if (
      this.list().some((p) => p.status !== "removed" && !relative(p.root, root))
    )
      throw Error("此目录已关联工作区");
    this.db
      .prepare("INSERT INTO projects VALUES(?,?,?,'active',?)")
      .run(id, this.name(name), root, Date.now());
    return this.get(id);
  }
  change(id: string, action: string, value = "") {
    const p = this.get(id);
    if (p.status === "removed") throw Error("工作区已移除");
    if (action === "rename")
      this.db
        .prepare("UPDATE projects SET name=? WHERE id=?")
        .run(this.name(value), id);
    else if (action === "relocate" || action === "addFolder") {
      const path = this.selected(value, action === "relocate");
      if (action === "relocate") {
        if (
          this.list().some(
            (other) =>
              other.id !== id &&
              other.status !== "removed" &&
              !relative(other.root, path),
          )
        )
          throw Error("目录已用于其他工作区");
        this.db.prepare("UPDATE projects SET root=? WHERE id=?").run(path, id);
      } else {
        if (
          [p.root, ...p.folders.map((f) => f.path)].some(
            (other) => !relative(other, path),
          )
        )
          throw Error("目录已在工作区中");
        this.db
          .prepare("INSERT INTO project_folders VALUES(?,?,?)")
          .run(randomUUID(), id, path);
      }
    } else if (action === "removeFolder")
      this.db
        .prepare("DELETE FROM project_folders WHERE project=? AND id=?")
        .run(id, value);
    else if (["archive", "restore", "remove"].includes(action))
      this.db
        .prepare("UPDATE projects SET status=? WHERE id=?")
        .run(
          action === "restore"
            ? "active"
            : action === "archive"
              ? "archived"
              : "removed",
          id,
        );
    else throw Error("不支持的工作区操作");
    this.db
      .prepare("UPDATE projects SET updated=? WHERE id=?")
      .run(Date.now(), id);
  }
  defaultRoot() {
    const saved = this.db
      .prepare("SELECT value FROM storage_preferences WHERE key='root'")
      .get();
    return saved ? String(saved.value) : join(this.documents, "恩久工作台");
  }
  setDefault(path: string) {
    this.db
      .prepare("INSERT OR REPLACE INTO storage_preferences VALUES('root',?)")
      .run(this.selected(path, true));
  }
  ensureDefault() {
    const root = this.defaultRoot();
    if (
      !this.db
        .prepare("SELECT 1 FROM storage_preferences WHERE key='root'")
        .get()
    )
      return childDirectory(realpathSync.native(this.documents), "恩久工作台");
    return directory(root, true);
  }
  // The independent base is pinned in the transaction that creates the session.
  bind(session: string, project?: string) {
    const now = new Date();
    const date = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
    ].join("-");
    this.db
      .prepare(
        "UPDATE sessions SET taskBase=?,taskDate=? WHERE id=? AND taskDate=''",
      )
      .run(project ? "" : this.ensureDefault(), date, session);
    if (project)
      this.db
        .prepare("UPDATE projects SET updated=? WHERE id=?")
        .run(Date.now(), project);
  }
  taskDir(session: string, legacy = true): string | undefined {
    const s = this.db
      .prepare(
        "SELECT title,projectId,taskBase,taskDate FROM sessions WHERE id=?",
      )
      .get(session);
    if (!s) throw Error("任务不存在");
    if (!s.taskDate) {
      if (!legacy) return undefined;
      this.bind(session, String(s.projectId || ""));
      return this.taskDir(session, false);
    }
    const leaf = taskLeaf(session, String(s.title));
    return s.projectId
      ? childDirectory(this.get(String(s.projectId)).root, "恩久成果", leaf)
      : childDirectory(String(s.taskBase), String(s.taskDate), leaf);
  }
  record(id: string, title: string, format: string) {
    this.db
      .prepare(
        "INSERT INTO artifact_files(id,name,state) VALUES(?,?,'pending')",
      )
      .run(id, safeName(title) + "-" + id + "." + format);
  }
  artifacts(
    project: string,
    visible: (session: string, run: string) => boolean,
  ): ProjectArtifact[] {
    return this.db
      .prepare(
        `SELECT a.id,a.format,r.session,r.id run,e.detail,e.text,f.state,f.message
      FROM artifacts a JOIN runs r ON r.id=a.run JOIN sessions s ON s.id=r.session
      JOIN artifact_files f ON f.id=a.id LEFT JOIN events e ON e.ref=a.id AND e.type='artifact.created'
      WHERE s.projectId=? ORDER BY a.rowid DESC`,
      )
      .all(project)
      .filter((row) => visible(String(row.session), String(row.run)))
      .map((row) => ({
        id: String(row.id),
        session: String(row.session),
        title: String(row.detail || row.text || "报告"),
        format: String(row.format),
        state: row.state as ProjectArtifact["state"],
        message: String(row.message),
      }));
  }
  async flush() {
    await Promise.allSettled(this.writing.values());
  }
  private writing = new Map<string, Promise<string>>();
  publish(id: string) {
    const current = this.writing.get(id);
    if (current) return current;
    const task = this.writeArtifact(id).finally(() => this.writing.delete(id));
    this.writing.set(id, task);
    return task;
  }
  private async writeArtifact(id: string) {
    const row = this.db
      .prepare(
        `SELECT a.format,a.content,r.session,f.name,f.state,f.digest FROM artifacts a
      JOIN runs r ON r.id=a.run JOIN artifact_files f ON f.id=a.id WHERE a.id=?`,
      )
      .get(id);
    if (!row) throw Error("旧版报告请使用另存为");
    try {
      const root = this.taskDir(String(row.session))!;
      const path = join(root, String(row.name));
      if (row.state === "saved") {
        if (
          !existsSync(path) ||
          lstatSync(path).isSymbolicLink() ||
          !lstatSync(path).isFile()
        )
          throw Error("成果文件已移动或删除，可用另存为恢复副本");
        return path;
      }
      if (existsSync(path)) {
        if (
          lstatSync(path).isSymbolicLink() ||
          !lstatSync(path).isFile() ||
          !row.digest ||
          createHash("sha256")
            .update(await readFile(path))
            .digest("hex") !== row.digest
        )
          throw Error("同名成果文件已存在，请另存为");
        this.db
          .prepare(
            "UPDATE artifact_files SET state='saved',message='' WHERE id=?",
          )
          .run(id);
        return path;
      }
      const bytes =
        row.format === "docx"
          ? await wordReport(String(row.content))
          : Buffer.from(String(row.content));
      this.db
        .prepare("UPDATE artifact_files SET digest=? WHERE id=?")
        .run(createHash("sha256").update(bytes).digest("hex"), id);
      const tmp = join(root, "." + randomUUID() + ".tmp");
      try {
        await writeFile(tmp, bytes, { flag: "wx" });
        try {
          await link(tmp, path);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "EEXIST") {
            if (
              (await lstat(path)).isSymbolicLink() ||
              !(await readFile(path)).equals(bytes)
            )
              throw Error("同名成果文件已存在，请另存为");
          } else if (code === "EPERM" || code === "ENOTSUP")
            await copyFile(tmp, path, constants.COPYFILE_EXCL);
          else throw error;
        }
        this.db
          .prepare(
            "UPDATE artifact_files SET state='saved',message='' WHERE id=?",
          )
          .run(id);
      } finally {
        await rm(tmp, { force: true });
      }
      return path;
    } catch (error) {
      this.db
        .prepare(
          "UPDATE artifact_files SET state=CASE WHEN state='saved' THEN state ELSE 'failed' END,message=? WHERE id=?",
        )
        .run(error instanceof Error ? error.message : String(error), id);
      throw error;
    }
  }
}
