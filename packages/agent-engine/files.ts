import { lstat, open, realpath, readdir } from "node:fs/promises";
import path from "node:path";
export async function openMaterial(
  root: string,
  relative: string,
  extension: RegExp,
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
  const target = await realpath(path.resolve(base, relative)),
    rel = path.relative(base, target);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
    throw Error("文件越出工作区");
  return open(target, "r");
}
export async function material(root: string, relative: string) {
  const file = await openMaterial(root, relative, /\.(md|txt)$/i);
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
export async function listMaterials(root: string, excel = false) {
  const base = await realpath(root);
  if ((await lstat(root)).isSymbolicLink())
    throw Error("资料目录已变更，请重新选择");
  return (await readdir(base, { withFileTypes: true }))
    .filter(
      (f) =>
        f.isFile() &&
        (/\.(md|txt)$/i.test(f.name) ||
          (excel && /\.xlsx$/i.test(f.name) && !f.name.startsWith("~$"))),
    )
    .map((f) => f.name)
    .sort()
    .slice(0, 200);
}
