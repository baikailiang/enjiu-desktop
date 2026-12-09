import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, lstat, mkdir, realpath, rmdir, unlink } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FileSecurityTarget, SecurityOperation } from "./security-policy";

type Kind = "mkdir" | "rename" | "copy" | "move";
type Stamp = { id: string; type: "file" | "directory" };
type Operation = {
  kind: Kind; from?: string; to: string; source?: Stamp; parent?: Stamp;
  status: "ready" | "conflict" | "running" | "done" | "failed" | "undone";
  reason?: string; written?: Stamp;
};
type Scope = {
  run: string; session: string; owner: string; root: string; protectedRoots: string[];
  signal: AbortSignal;
  guard?: () => void;
  canPreview: (operation: SecurityOperation) => boolean;
  review: (operation: SecurityOperation) => Promise<void>;
};
type Batch = { root: string; owner: string; directory: Stamp; entries: Operation[] };
type Row = { run: string; root: string; state: string; body: string };

function pathPart(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 1024 || isAbsolute(value)) throw Error("请填写工作区内的相对路径");
  const parts = value.replaceAll("\\", "/").split("/");
  if (parts.some(part => !part || part === "." || part === ".." || /[<>:"|?*\x00-\x1f]|[. ]$/.test(part) ||
      /^(?:con|nul|aux|prn|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) throw Error("路径无效：" + value);
  return parts.join("/");
}
const key = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
const same = (a?: Stamp, b?: Stamp) => a?.id === b?.id && a?.type === b?.type;

async function stamp(path: string): Promise<Stamp | undefined> {
  try {
    const st = await lstat(path, { bigint: true });
    if (st.isSymbolicLink() || (!st.isDirectory() && !st.isFile())) throw Error("链接或特殊文件不能用于批量操作");
    const id = st.dev + "/" + st.ino;
    return st.isDirectory() ? { id, type: "directory" } : { id: id + "/" + st.size + "/" + st.mtimeNs, type: "file" };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function checked(root: string, relative: string) {
  let current = root;
  for (const part of relative.split("/")) {
    current = resolve(current, part);
    await stamp(current);
  }
  return current;
}

async function transfer(from: string, to: string, copy: boolean) {
  if (copy) {
    await copyFile(from, to, constants.COPYFILE_EXCL);
    return;
  }
  const source = await stamp(from);
  if (source?.type !== "file") throw Error("源文件不可用");
  try {
    await link(from, to);
  } catch (error) {
    if (!["EXDEV", "EPERM", "ENOSYS", "ENOTSUP", "EOPNOTSUPP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    await copyFile(from, to, constants.COPYFILE_EXCL);
  }
  const created = await stamp(to);
  try {
    if (!same(source, await stamp(from))) throw Error("源文件在操作中发生变化");
    await unlink(from);
  } catch (error) {
    if (same(created, await stamp(to))) await unlink(to).catch(() => {});
    throw error;
  }
}

async function move(from: string, to: string) {
  if (key(from) !== key(to)) return transfer(from, to, false);
  const temporary = resolve(dirname(from), ".steplume-rename-" + randomUUID());
  await transfer(from, temporary, false);
  try { await transfer(temporary, to, false); }
  catch (error) {
    try { await transfer(temporary, from, false); }
    catch { throw Error("改名未完成，原文件的副本保存在 " + temporary); }
    throw error;
  }
}

function locations(root: string, entry: Operation, undo = false): FileSecurityTarget[] {
  const to = resolve(root, entry.to);
  const from = entry.from ? resolve(root, entry.from) : undefined;
  const transfers = entry.kind === "move" || entry.kind === "rename";
  return undo ? [
    { path: to, action: "delete" },
    ...(from && transfers ? [{ path: from, action: "create" as const }] : []),
  ] : [
    ...(from ? [{ path: from, action: "read" as const }] : []),
    ...(from && transfers ? [{ path: from, action: "delete" as const }] : []),
    { path: to, action: "create" },
  ];
}

function receipt(id: string, entries: Operation[]) {
  return { batchId: id, operations: entries.map(({ kind, from, to, status, reason }) => ({ kind, from, to, status, reason, canUndo: status === "done" && !reason })) };
}

export function createFileBatches(db: DatabaseSync) {
  db.exec("CREATE TABLE IF NOT EXISTS task_file_batches(id TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, root TEXT NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL)");
  const active = new Set<string>();
  function set(id: string, state: string, batch: Batch) {
    db.prepare("UPDATE task_file_batches SET state=?,body=? WHERE id=?").run(state, JSON.stringify(batch), id);
  }
  async function rootOf(scope: Scope) {
    const root = await realpath(scope.root);
    if (key(root) !== key(resolve(scope.root)) || (await stamp(root))?.type !== "directory")
      throw Error("工作区目录已变化，请重新选择");
    return root;
  }
  function rule(root: string, entries: Operation[], undo = false, conflicts: Operation[] = [], batchId = ""): SecurityOperation {
    return {
      tool: "task_file", target: root, defaultDecision: "ask", reason: undo ? "撤销指定批次的文件操作" : "执行已预览的批量文件操作",
      batchId: batchId || undefined,
      files: entries.flatMap(entry => locations(root, entry, undo)),
      message: (undo ? "撤销以下操作？" : "执行以下操作？") + "\n\n目录 " + root + "\n" + entries.map(entry =>
        ({ mkdir: "新建文件夹", rename: "改名", copy: "复制", move: "移动" })[entry.kind] + " " + (entry.from ? entry.from + " → " : "") + entry.to).join("\n") +
        (conflicts.length ? "\n\n以下项目将跳过\n" + conflicts.map(entry => entry.to + " · " + entry.reason).join("\n") : ""),
    };
  }
  function ensureScope(scope: Scope, paths: FileSecurityTarget[]) {
    for (const { path } of paths) {
      if (scope.protectedRoots.some(protectedRoot =>
        key(path) === key(resolve(protectedRoot)) || key(path).startsWith(key(resolve(protectedRoot)) + (process.platform === "win32" ? "\\" : "/"))))
        throw Error("路径位于应用保护目录");
    }
  }
  async function preview(scope: Scope, data: unknown) {
    const root = await rootOf(scope);
    if (!Array.isArray(data) || !data.length || data.length > 50) throw Error("每批请提供 1 到 50 项文件操作");
    const entries: Operation[] = [];
    const targets = new Set<string>(), createdDirs = new Set<string>(), usedInputs = new Set<string>(), movedInputs = new Set<string>();
    for (const raw of data) {
      scope.signal.throwIfAborted();
      scope.guard?.();
      if (!raw || !["mkdir", "rename", "copy", "move"].includes(raw.kind)) throw Error("文件操作类型无效");
      const item: Operation = { kind: raw.kind, to: pathPart(raw.to), status: "ready" };
      if (item.kind !== "mkdir") item.from = pathPart(raw.from);
      entries.push(item);
      const paths = locations(root, item);
      ensureScope(scope, paths);
      try {
        if (!scope.canPreview({ ...rule(root, [item]), defaultDecision: "allow",
          files: paths.map(({ path }) => ({ path, action: "read" })) })) throw Error("当前规则未授权预览这些路径");
        const to = await checked(root, item.to);
        const from = item.from ? await checked(root, item.from) : undefined;
        const parent = dirname(to);
        item.source = from ? await stamp(from) : undefined;
        item.parent = await stamp(parent);
        if (from && item.source?.type !== "file") throw Error("源文件不存在或不是普通文件");
        if (item.parent?.type !== "directory" && !createdDirs.has(key(parent))) throw Error("目标文件夹不存在，请先加入建目录操作");
        if (targets.has(key(to)) || usedInputs.has(key(to)) && (!from || key(from) !== key(to)))
          throw Error("目标在本批次中有冲突");
        if (from && (targets.has(key(from)) || movedInputs.has(key(from))))
          throw Error("源文件与本批次其他操作冲突");
        const existing = await stamp(to);
        const changeCase = from && from !== to && key(from) === key(to) && ["rename", "move"].includes(item.kind);
        if (existing && !changeCase) throw Error("同名目标已存在，保留该文件");
        if (item.kind === "mkdir") createdDirs.add(key(to));
        targets.add(key(to));
        if (from) {
          usedInputs.add(key(from));
          if (item.kind !== "copy") movedInputs.add(key(from));
        }
      } catch (error) { item.status = "conflict"; item.reason = String(error).replace(/^Error: /, ""); }
    }
    const id = randomUUID();
    const batch: Batch = { root, owner: scope.owner, directory: (await stamp(root))!, entries };
    db.prepare("INSERT INTO task_file_batches VALUES(?,?,?,'preview',?)").run(id, scope.run, root, JSON.stringify(batch));
    return receipt(id, entries);
  }
  async function apply(scope: Scope, id: string, undo = false) {
    const row = db.prepare("SELECT b.* FROM task_file_batches b JOIN runs r ON r.id=b.run WHERE b.id=? AND r.session=?")
      .get(id, scope.session) as Row | undefined;
    if (!row || (!undo && row.run !== scope.run)) throw Error("本轮文件操作预览不存在");
    if (active.has(id)) throw Error("该批次正在处理");
    const batch = JSON.parse(row.body) as Batch;
    if (batch.owner !== scope.owner) throw Error("当前账号无权操作此批次");
    const root = await rootOf(scope);
    if (key(row.root) !== key(root) || !same(batch.directory, await stamp(root))) throw Error("工作区目录已变化，请重新预览");
    if (!undo && row.state !== "preview") return { ...receipt(id, batch.entries), interrupted: row.state === "applying" };
    const entries = batch.entries.filter(entry => entry.status === (undo ? "done" : "ready"));
    if (!entries.length) return receipt(id, batch.entries);
    active.add(id);
    try {
      ensureScope(scope, entries.flatMap(entry => locations(root, entry, undo)));
      await scope.review(rule(root, entries, undo, undo ? [] : batch.entries.filter(entry => entry.status === "conflict"), id));
      if (!undo) set(id, "applying", batch);
      // A planned directory is rechecked against the identity saved when it was created.
      const created = new Map<string, Stamp>();
      for (const entry of undo ? entries.reverse() : entries) {
        if (scope.signal.aborted) break;
        scope.guard?.();
        try {
          if (!same(batch.directory, await stamp(root))) throw Error("工作区目录已变化，请重新预览");
          const to = await checked(root, entry.to);
          const from = entry.from ? await checked(root, entry.from) : undefined;
          const changeCase = from && from !== to && key(from) === key(to);
          if (undo) {
            if (!same(entry.written, await stamp(to))) throw Error("目标已变化，无法撤销");
            if (entry.kind === "mkdir") await rmdir(to);
            else if (entry.kind === "copy") await unlink(to);
            else {
              if (!changeCase && await stamp(from!)) throw Error("原位置已有文件，无法撤销");
              await move(to, from!);
            }
            entry.status = "undone";
            entry.reason = undefined;
          } else {
            const parent = dirname(to);
            if (!same(entry.parent ?? created.get(key(parent)), await stamp(parent)))
              throw Error("目标文件夹已变化，请重新预览");
            if ((!changeCase && await stamp(to)) || (from && !same(entry.source, await stamp(from))))
              throw Error("文件或目标位置已变化，请重新预览");
            entry.status = "running";
            set(id, "applying", batch);
            if (entry.kind === "mkdir") await mkdir(to);
            else if (entry.kind === "copy") await transfer(from!, to, true);
            else await move(from!, to);
            entry.written = await stamp(to);
            if (!entry.written) throw Error("写入后的文件无法核对");
            if (entry.kind === "mkdir") created.set(key(to), entry.written);
            entry.status = "done";
          }
        } catch (error) {
          if (!undo) entry.status = "failed";
          entry.reason = String(error).replace(/^Error: /, "");
        }
        set(id, undo ? row.state : "applying", batch);
      }
      if (!undo) {
        for (const entry of entries) if (entry.status === "ready") {
          entry.status = "failed"; entry.reason = "任务已取消";
        }
        set(id, "applied", batch);
      }
      return receipt(id, batch.entries);
    } finally { active.delete(id); }
  }
  /** 读取原批次的计划，供新一轮重新预览；只返回尚未执行的批次。 */
  function plan(id: string, session: string) {
    const row = db.prepare("SELECT b.* FROM task_file_batches b JOIN runs r ON r.id=b.run WHERE b.id=? AND r.session=?")
      .get(id, session) as Row | undefined;
    if (!row) throw Error("原批次不存在或已失效");
    const batch = JSON.parse(row.body) as Batch;
    return {
      root: batch.root, owner: batch.owner, state: row.state,
      operations: batch.entries.map(entry => ({
        kind: entry.kind, ...(entry.from ? { from: entry.from } : {}), to: entry.to,
      })),
    };
  }
  return { preview, apply, plan };
}
