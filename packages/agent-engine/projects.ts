import { createHash, randomUUID } from "node:crypto";
import brand from "../../brand.config.json" with { type: "json" };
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
import { projectColors, projectIcons, type Project, type ProjectArtifact, type ProjectDetails } from "../contracts/projects";
import { wordReport } from "./office";
import { buildPptxReport } from "./pptx";
import { parsePdfReport, parsePptxReport, reportHeading, specificReportTitle, storedReportBody, type PdfReport } from "./report-spec";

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
  return resolveChildDirectory(root, parts, true);
}
function resolveChildDirectory(root: string, parts: string[], create: boolean) {
  let current = directory(root);
  for (const part of parts) {
    if (!part || part === "." || part === ".." || basename(part) !== part)
      throw Error("任务目录无效");
    current = join(current, part);
    if (create && !existsSync(current)) mkdirSync(current);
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
    private renderPdf?: (report: PdfReport) => Promise<Buffer>,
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
    const columns = new Set(db.prepare("PRAGMA table_info(projects)").all().map(row => row.name));
    if (!columns.has("icon")) db.exec("ALTER TABLE projects ADD COLUMN icon TEXT NOT NULL DEFAULT 'folder'");
    if (!columns.has("color")) db.exec("ALTER TABLE projects ADD COLUMN color TEXT NOT NULL DEFAULT '#49856b'");
    if (!columns.has("pinnedAt")) db.exec("ALTER TABLE projects ADD COLUMN pinnedAt INTEGER NOT NULL DEFAULT 0");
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
        ...(Number(row.pinnedAt) ? { pinnedAt: Number(row.pinnedAt) } : {}),
        icon: projectIcons.find((icon) => icon === row.icon) ?? projectIcons[0],
        color: projectColors.find((color) => color === row.color) ?? projectColors[0],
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
  /** 按真实路径查找已关联的分组（含已归档，不含已移除）。 */
  findByRoot(path: string) {
    const root = realpathSync.native(path);
    return this.list().find(
      (item) => item.status !== "removed" && !relative(item.root, root),
    );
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
  private appearance(value?: Pick<ProjectDetails, "icon" | "color">) {
    if (!value) return { icon: projectIcons[0], color: projectColors[0] };
    if (!projectIcons.includes(value.icon) || !projectColors.includes(value.color))
      throw Error("请选择可用的工作区图标和颜色");
    return value;
  }
  create(name: string, path: string, details?: ProjectDetails) {
    const id = randomUUID(),
      root = this.selected(path, true);
    if (
      this.list().some((p) => p.status !== "removed" && !relative(p.root, root))
    )
      throw Error("此目录已关联工作区");
    const { icon, color } = this.appearance(details);
    this.db.prepare("INSERT INTO projects(id,name,root,status,updated,icon,color) VALUES(?,?,?,'active',?,?,?)")
      .run(id, this.name(name), root, Date.now(), icon, color);
    return this.get(id);
  }
  edit(id: string, details: ProjectDetails) {
    if (this.get(id).status === "removed") throw Error("工作区已移除");
    const { icon, color } = this.appearance(details);
    this.db.prepare("UPDATE projects SET name=?,icon=?,color=?,updated=? WHERE id=?")
      .run(this.name(details.name), icon, color, Date.now(), id);
    return this.get(id);
  }
  pin(id: string, pinned: boolean) {
    if (!this.get(id)) throw Error("工作区不存在");
    this.db.prepare("UPDATE projects SET pinnedAt=? WHERE id=?").run(pinned ? Date.now() : 0, id);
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
    return saved ? String(saved.value) : join(this.documents, brand.workDirectory);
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
      return childDirectory(realpathSync.native(this.documents), brand.workDirectory);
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
        "UPDATE sessions SET taskBase=?,taskDate=?,taskLeaf=COALESCE(NULLIF(taskLeaf,''),?) WHERE id=? AND taskDate=''",
      )
      .run(project ? "" : this.ensureDefault(), date,
        taskLeaf(session, String(this.db.prepare("SELECT title FROM sessions WHERE id=?").get(session)?.title ?? "")), session);
    if (project)
      this.db
        .prepare("UPDATE projects SET updated=? WHERE id=?")
        .run(Date.now(), project);
  }
  taskDir(session: string, legacy = true): string | undefined {
    return this.resolveTaskDirectory(session, legacy, true);
  }
  private resolveTaskDirectory(session: string, legacy: boolean, create: boolean): string | undefined {
    const s = this.db
      .prepare(
        "SELECT title,projectId,taskBase,taskDate,taskLeaf FROM sessions WHERE id=?",
      )
      .get(session);
    if (!s) throw Error("任务不存在");
    if (!s.taskDate) {
      if (!legacy) return undefined;
      this.bind(session, String(s.projectId || ""));
      return this.resolveTaskDirectory(session, false, create);
    }
    const leaf = String(s.taskLeaf || taskLeaf(session, String(s.title)));
    return s.projectId
      ? resolveChildDirectory(this.get(String(s.projectId)).root, [brand.artifactDirectory, leaf], create)
      : resolveChildDirectory(String(s.taskBase), [String(s.taskDate), leaf], create);
  }
  artifactDestination(session: string) {
    const row = this.db.prepare("SELECT projectId,taskBase,taskDate,taskLeaf FROM sessions WHERE id=?").get(session);
    if (!row?.taskDate) throw Error("任务成果目录不可用");
    return row.projectId ? join(this.get(String(row.projectId)).root, brand.artifactDirectory, String(row.taskLeaf))
      : join(String(row.taskBase), String(row.taskDate), String(row.taskLeaf));
  }
  savedArtifactPath(id: string) {
    const row = this.db.prepare(`SELECT f.name, f.state, r.session FROM artifact_files f
      JOIN artifacts a ON a.id=f.id JOIN runs r ON r.id=a.run WHERE f.id=?`).get(id);
    if (row?.state !== "saved") throw Error("成果文件尚未保存");
    const root = this.resolveTaskDirectory(String(row.session), false, false);
    const name = String(row.name);
    if (!root || !name || name === "." || name === ".." || basename(name) !== name) throw Error("成果路径无效");
    const path = join(root, name);
    if (!lstatSync(path).isFile()) throw Error("成果文件已移动或不可用");
    accessSync(path, constants.R_OK);
    return path;
  }
  projectTask(id: string) {
    const row = this.db.prepare("SELECT id,workspace,title,taskLeaf FROM sessions WHERE id=? AND trial=0 AND agentId<>'expert-builder'").get(id);
    if (!row) throw Error("任务不存在");
    if (this.db.prepare("SELECT 1 FROM runs WHERE session=? AND status IN ('queued','preparing','running','waiting','cancelling')").get(id))
      throw Error("请先结束此任务");
    return { workspace: String(row.workspace), title: String(row.title), leaf: String(row.taskLeaf) };
  }
  renameTask(id: string, title: string) {
    const task = this.projectTask(id);
    const name = typeof title === "string" ? title.trim() : "";
    if (!name || name.length > 120 || /[\r\n]/.test(name)) throw Error("任务名称限 1 至 120 字");
    this.db.prepare("UPDATE sessions SET title=?,taskLeaf=? WHERE id=?")
      .run(name, task.leaf || taskLeaf(id, task.title), id);
  }
  deleteTask(id: string) {
    const task = this.projectTask(id);
    this.db.prepare("INSERT INTO task_runtime_cleanup(id,workspace) VALUES(?,?)").run(id, task.workspace);
    this.db.prepare("DELETE FROM artifact_files WHERE id IN (SELECT a.id FROM artifacts a JOIN runs r ON r.id=a.run WHERE r.session=?)").run(id);
    this.db.prepare("DELETE FROM artifacts WHERE run IN (SELECT id FROM runs WHERE session=?)").run(id);
    this.db.prepare("DELETE FROM events WHERE run IN (SELECT id FROM runs WHERE session=?)").run(id);
    this.db.prepare("DELETE FROM calls WHERE run IN (SELECT id FROM runs WHERE session=?)").run(id);
    this.db.prepare("DELETE FROM runs WHERE session=?").run(id);
    this.db.prepare("DELETE FROM connector_session_owners WHERE session=?").run(id);
    this.db.prepare("DELETE FROM sessions WHERE id=?").run(id);
    return task.workspace;
  }
  record(id: string, title: string, format: string) {
    // 文件名保持可读：默认「标题.docx」，同一任务内重名时才追加序号
    const base = safeName(title);
    const taken = new Set(
      (
        this.db
          .prepare(
            `SELECT f.name FROM artifact_files f
             JOIN artifacts a ON a.id=f.id JOIN runs r ON r.id=a.run
             WHERE r.session=(SELECT r2.session FROM artifacts a2 JOIN runs r2 ON r2.id=a2.run WHERE a2.id=?)`,
          )
          .all(id) as Array<{ name: string }>
      ).map(row => row.name),
    );
    let name = base + "." + format;
    let index = 2;
    while (taken.has(name)) {
      name = `${base} (${index++}).${format}`;
    }
    this.db
      .prepare(
        "INSERT INTO artifact_files(id,name,state) VALUES(?,?,'pending')",
      )
      .run(id, name);
    return name;
  }

  private recoveredReportTitles = new Map<string, string | null>();

  artifactPresentation(id: string, { format, detail, name }: { format: string; detail?: string; name?: string }) {
    const textReport = format === "docx" || format === "md";
    const recordedTitle = textReport ? specificReportTitle(detail) : detail?.trim();
    if (textReport && !recordedTitle && !this.recoveredReportTitles.has(id)) {
      const source = this.db.prepare("SELECT content FROM artifacts WHERE id=?").get(id)?.content;
      this.recoveredReportTitles.set(id, typeof source === "string" ? reportHeading(storedReportBody(source)) ?? null : null);
    }
    const recoveredTitle = recordedTitle ? undefined : this.recoveredReportTitles.get(id) ?? undefined;
    const title = recordedTitle || recoveredTitle;
    const legacySuffix = `-${id}.${format}`;
    const savedName = name?.endsWith(legacySuffix) ? name.slice(0, -legacySuffix.length) + "." + format : name;
    const titleName = title ? `${safeName(title)}.${format}` : undefined;
    return {
      title,
      name: recoveredTitle ? titleName : savedName || titleName,
    };
  }
  artifacts(
    project: string | null,
    visible: (session: string, run: string) => boolean,
  ): ProjectArtifact[] {
    return this.artifactRows(project)
      .filter(row => visible(row.artifact.session, row.run))
      .map(row => row.artifact);
  }
  libraryArtifacts(visibleSession: (session: string) => boolean) {
    const access = new Map<string, boolean>();
    return this.artifactRows().filter(({ artifact }) => {
      const cached = access.get(artifact.session);
      if (cached !== undefined) return cached;
      const visible = visibleSession(artifact.session);
      access.set(artifact.session, visible);
      return visible;
    });
  }
  private artifactRows(project?: string | null) {
    const all = project === undefined;
    const query = this.db.prepare(`SELECT a.id,a.format,r.session,r.id run,e.detail,e.text,e.at,f.state,f.message,
        s.title taskTitle,p.id projectId,p.name projectName
      FROM artifacts a JOIN runs r ON r.id=a.run JOIN sessions s ON s.id=r.session
      JOIN artifact_files f ON f.id=a.id LEFT JOIN events e ON e.ref=a.id AND e.type='artifact.created'
      LEFT JOIN projects p ON p.id=s.projectId
      WHERE s.teamThread IS NULL
        AND ${all ? "(s.projectId IS NULL OR p.status<>'removed')" : "s.projectId IS ?"}
      ORDER BY a.rowid DESC`);
    return (all ? query.all() : query.all(project)).map(row => ({
      artifact: {
        id: String(row.id),
        session: String(row.session),
        title: this.artifactPresentation(String(row.id), { format: String(row.format), detail: String(row.detail || "") }).title || String(row.text || "报告"),
        format: String(row.format),
        state: row.state as ProjectArtifact["state"],
        message: String(row.message),
      },
      run: String(row.run),
      taskTitle: String(row.taskTitle),
      projectId: row.projectId ? String(row.projectId) : undefined,
      projectName: row.projectName ? String(row.projectName) : undefined,
      createdAt: Number(row.at ?? 0),
    }));
  }
  async flush() {
    await Promise.allSettled([...this.writing.values(), ...this.rendering.values()]);
  }
  private writing = new Map<string, Promise<string>>();
  private rendering = new Map<string, Promise<Buffer>>();

  async artifactBytes(id: string): Promise<Buffer> {
    const row = this.db.prepare("SELECT format, content, binary FROM artifacts WHERE id=?").get(id);
    if (!row) throw Error("成果不存在");
    const content = String(row.content);
    if (row.binary) return Buffer.from(content, "base64");
    if (row.format === "docx") return wordReport(storedReportBody(content));
    if (row.format === "md") return Buffer.from(storedReportBody(content));
    if (row.format === "xlsx") return Buffer.from(content, "base64");
    if (row.format !== "pdf" && row.format !== "pptx") return Buffer.from(content);
    // New reports retain their validated JSON until first render succeeds, then use the same bytes for every export.
    if (!content.startsWith("{")) return Buffer.from(content, "base64");
    const existing = this.rendering.get(id);
    if (existing) return existing;
    const format = row.format;
    const render = async () => {
      if (format === "pdf" && !this.renderPdf) throw Error("当前运行环境无法生成 PDF");
      const bytes = format === "pdf" ? await this.renderPdf!(parsePdfReport(content)) : await buildPptxReport(parsePptxReport(content));
      const limit = format === "pdf" ? 8 : 12;
      if (bytes.length > limit * 1024 * 1024) throw Error(`成果超过 ${limit} MiB，请缩短或拆分`);
      if (!this.db.prepare("UPDATE artifacts SET content=? WHERE id=? AND content=?")
        .run(bytes.toString("base64"), id, content).changes) throw Error("成果记录已变化，请重试");
      return bytes;
    };
    const task = render().finally(() => this.rendering.delete(id));
    this.rendering.set(id, task);
    return task;
  }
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
        `SELECT r.session,f.name,f.state,f.digest FROM artifacts a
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
      const bytes = await this.artifactBytes(id);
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
