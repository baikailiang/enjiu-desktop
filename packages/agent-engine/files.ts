import { lstat, open, realpath, readdir } from "node:fs/promises";
import path from "node:path";
export type MaterialRead = (target: string) => void | Promise<void>;
export type MaterialVisibility = (target: string) => boolean;

export async function openMaterial(
  root: string,
  relative: string,
  extension: RegExp,
  beforeRead?: MaterialRead,
) {
  if (
    !relative ||
    relative
      .split(/[\\/]/)
      .some(
        (x) =>
          !x ||
          x === "." ||
          x === ".." ||
          /[<>:"|?*\x00-\x1f]/.test(x) ||
          /[. ]$/.test(x) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x),
      ) ||
    !extension.test(relative)
  )
    throw Error("工作区文件路径或格式不受支持");
  const base = await realpath(root);
  if ((await lstat(root)).isSymbolicLink())
    throw Error("资料目录已变更，请重新选择");
  let target: string;
  try {
    target = await realpath(path.resolve(base, relative));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT")
      throw Error("资料文件已被移动或删除，请重新选择文件");
    if (code === "EACCES" || code === "EPERM")
      throw Error("没有读取该资料的权限，请检查文件或改用有权访问的目录");
    throw error;
  }
  const rel = path.relative(base, target);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
    throw Error("文件越出工作区");
  if (beforeRead) {
    const info = await lstat(target, { bigint: true });
    if (!info.isFile()) throw Error("资料不是文件");
    await beforeRead(target);
    if (path.relative(base, await realpath(root)) || path.relative(target, await realpath(path.resolve(base, relative))))
      throw Error("资料位置已变化，请重新选择");
    const handle = await open(target, "r");
    try {
      const current = await handle.stat({ bigint: true });
      if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino)
        throw Error("资料文件已变化，请重新选择");
      return handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
  return open(target, "r");
}
export async function material(root: string, relative: string, beforeRead?: MaterialRead) {
  // read_text 只读文本类资料；表格用 read_excel，避免误报“格式不受支持”。
  if (/\.xlsx$/i.test(relative) || /\.xlsm$/i.test(relative))
    throw Error("read_text 不支持表格文件，请改用 read_excel 读取");
  if (/\.xls$/i.test(relative))
    throw Error("暂不支持 .xls 旧版表格，请另存为 .xlsx 后用 read_excel 读取");
  const file = await openMaterial(root, relative, /\.(md|txt|csv)$/i, beforeRead);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 256 * 1024)
      throw Error("材料大小上限为 256 KiB");
    const buf = Buffer.alloc(256 * 1024 + 1);
    const { bytesRead } = await file.read(buf);
    if (bytesRead === buf.length) throw Error("文件过大");
    return buf.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}
export const materialExtensions = /\.(md|txt|csv|xlsx|docx|pdf)$/i;
export async function listMaterials(root: string, excel = false) {
  const base = await realpath(root);
  if ((await lstat(root)).isSymbolicLink())
    throw Error("资料目录已变更，请重新选择");
  return (await readdir(base, { withFileTypes: true }))
    .filter(
      (f) =>
        f.isFile() &&
        (/\.(md|txt|csv|docx|pdf)$/i.test(f.name) ||
          (excel && /\.xlsx$/i.test(f.name) && !f.name.startsWith("~$"))),
    )
    .map((f) => f.name)
    .sort()
    .slice(0, 200);
}
export function checkRelative(relative: string) {
  if (
    relative &&
    relative
      .split(/[\\/]/)
      .some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          /[<>:"|?*\x00-\x1f]/.test(part) ||
          /[. ]$/.test(part),
      )
  )
    throw Error("资料子目录或文件名不受支持");
  return relative.replaceAll("\\", "/");
}
export async function browseDirectory(
  root: string,
  relative: string,
  page = 1,
  beforeRead?: MaterialRead,
  visible?: MaterialVisibility,
  anyFile = false,
) {
  const dir = checkRelative(relative);
  if (dir.split("/").filter(Boolean).length > 4)
    throw Error("最多浏览 4 层子目录");
  const base = await realpath(root);
  if ((await lstat(root)).isSymbolicLink())
    throw Error("资料目录已变更，请重新选择");
  let target: string;
  try {
    target = dir ? await realpath(path.resolve(base, dir)) : base;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw Error("资料子目录已被移动或删除");
    if (code === "EACCES" || code === "EPERM") throw Error("没有读取该目录的权限");
    throw error;
  }
  const rel = path.relative(base, target);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
    throw Error("目录越出授权范围");
  if (beforeRead) {
    await beforeRead(target);
    if (path.relative(base, await realpath(root)) || path.relative(target, await realpath(path.resolve(base, dir))))
      throw Error("资料位置已变化，请重新选择");
  }
  const entries = (await readdir(target, { withFileTypes: true }))
    .filter((entry) => !entry.isSymbolicLink())
    .filter((entry) => !visible || visible(path.join(target, entry.name)))
    .filter(
      (entry) =>
        entry.isDirectory() ||
        (entry.isFile() &&
          (anyFile || materialExtensions.test(entry.name)) &&
          !entry.name.startsWith("~$")),
    )
    .map((entry) => ({
      name: entry.name,
      type: entry.isDirectory() ? ("dir" as const) : ("file" as const),
    }))
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
  const size = 50;
  const pages = Math.max(1, Math.ceil(entries.length / size));
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), pages);
  return {
    dir,
    page: current,
    pages,
    total: entries.length,
    entries: entries
      .slice((current - 1) * size, current * size)
      .map((entry) => ({ ...entry, ref: entry.name })),
  };
}
