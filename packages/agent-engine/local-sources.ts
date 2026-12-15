import { randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { basename, isAbsolute, parse, relative, resolve, sep } from "node:path";

export type LocalSource = {
  id: string;
  name: string;
  path: string;
  kind: "file" | "folder";
  reader: "read_excel" | "read_text" | "list_materials";
  identity: string;
};

export function containsLocalPath(root: string, path: string) {
  const part = relative(root, path);
  return part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part);
}

async function inspect(path: string) {
  const name = basename(path);
  const info = await lstat(path, { bigint: true }).catch(() => undefined);
  if (!info) throw Error("找不到本地资料或没有读取权限：" + name);
  if (info.isSymbolicLink() || relative(path, await realpath(path)))
    throw Error("资料路径经过链接或重定向，请输入实际路径：" + name);
  if (!info.isFile() && !info.isDirectory()) throw Error("请选择普通文件或文件夹：" + name);
  return info;
}

export async function resolveLocalSources(paths: readonly string[], protectedRoots: readonly string[]) {
  if (paths.length > 20) throw Error("一次最多授权 20 个资料文件或文件夹");
  const sources: LocalSource[] = [];
  for (const raw of paths) {
    if (!isAbsolute(raw) || raw.length > 1024 || /^[\\/]{2}/.test(raw) || /[\x00-\x1f]/.test(raw) ||
        raw.split(/[\\/]/).some(part => part === ".." || part === "."))
      throw Error("请提供有效的本地绝对路径");
    const path = resolve(raw);
    if (relative(path, parse(path).root) === "") throw Error("请选择具体资料文件或文件夹");
    if (protectedRoots.some(root => containsLocalPath(root, path)))
      throw Error("应用数据目录和安装目录不能作为任务资料");
    if (sources.some(source => relative(source.path, path) === "")) continue;
    const info = await inspect(path);
    const kind = info.isDirectory() ? "folder" : "file";
    const reader = kind === "folder" ? "list_materials" : /\.xlsx$/i.test(path) ? "read_excel" : "read_text";
    if (kind === "file" && !/\.(xlsx|txt|md|csv|docx|pdf)$/i.test(path)) throw Error("内置工具不支持读取该文件格式：" + basename(path));
    const smallText = /\.(txt|md|csv)$/i.test(path);
    if (kind === "file" && info.size > (smallText ? 256n * 1024n : 8n * 1024n * 1024n))
      throw Error(`资料超过读取上限（${smallText ? "256 KiB" : "8 MiB"}）：` + basename(path));
    sources.push({ id: randomUUID(), name: basename(path), path, kind, reader, identity: `${info.dev}:${info.ino}:${info.birthtimeNs}` });
  }
  return sources;
}

export async function verifyLocalSource(source: LocalSource) {
  const info = await inspect(source.path);
  if ((source.kind === "folder") !== info.isDirectory() || source.identity !== `${info.dev}:${info.ino}:${info.birthtimeNs}`)
    throw Error("本地资料已被移动或替换，请重新确认：" + source.name);
}
