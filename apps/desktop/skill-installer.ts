import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import { parseSkillDirectory, type SkillEntry } from "../../packages/skills";

const MAX_PACKAGE = 24 * 1024 * 1024;
const MAX_FILE = 10 * 1024 * 1024;
const MAX_FILES = 200;

export async function installSkillZip(options: {
  bytes: Uint8Array;
  root: string;
  slug: string;
  version: string;
}): Promise<SkillEntry> {
  if (options.bytes.length > MAX_PACKAGE) throw Error("技能包超过 24 MiB");
  const zip = await JSZip.loadAsync(options.bytes);
  const files = Object.values(zip.files).filter((file) => !file.dir);
  if (!files.length || files.length > MAX_FILES) throw Error("技能包文件数无效");
  if (!files.some((file) => file.name === "SKILL.md")) throw Error("技能包根目录缺少 SKILL.md");
  let total = 0;
  const contents = new Map<string, Buffer>();
  for (const file of files) {
    const name = file.name.replace(/\\/g, "/");
    if (
      !name ||
      name.startsWith("/") ||
      name.split("/").some((part) => part === ".." || part === ".") ||
      /^[a-zA-Z]:/.test(name) ||
      (Number(file.unixPermissions ?? 0) & 0o170000) === 0o120000
    )
      throw Error("技能包包含非法路径或符号链接");
    const content = await file.async("nodebuffer");
    if (content.length > MAX_FILE) throw Error("技能包单文件不能超过 10 MiB");
    total += content.length;
    contents.set(name, content);
  }
  if (total > MAX_PACKAGE) throw Error("技能包解压后超过 24 MiB");
  const target = join(options.root, options.slug, options.version);
  const temp = join(options.root, ".tmp-" + randomUUID());
  await mkdir(temp, { recursive: true });
  try {
    for (const [name, content] of contents) {
      const path = join(temp, ...name.split("/"));
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(path, content);
    }
    const entry = parseSkillDirectory({
      dir: temp,
      key: "market:" + options.slug + "@" + options.version,
      source: "market",
      sourceId: options.slug,
      version: options.version,
    });
    await rm(target, { recursive: true, force: true });
    await mkdir(join(options.root, options.slug), { recursive: true });
    await rename(temp, target);
    return { ...entry, dir: target };
  } catch (error) {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}