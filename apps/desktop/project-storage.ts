import { lstat, readdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";

// Only known cache entries are eligible: leftover package operations and
// expert backups. Never traverse a linked folder or clear live work.
export async function storageUsage(data: string) {
  const safeDir = async (path: string) => {
    try {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) return "";
      return await realpath(path);
    } catch {
      return "";
    }
  };
  const temporaryRoot = await safeDir(join(data, "plugins", "cache", "tmp"));
  const backupRoot = await safeDir(join(data, "plugins", "cache", "experts"));
  const stale = new Set(
    temporaryRoot
      ? (await readdir(temporaryRoot)).filter((name) =>
          /^(?:publish-)?[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}(?:\.tar\.gz)?$/i.test(
            name,
          ),
        )
      : [],
  );
  const backups = new Set(backupRoot ? await readdir(backupRoot) : []);

  async function size(path: string): Promise<number> {
    const st = await lstat(path);
    if (st.isSymbolicLink()) return 0;
    if (!st.isDirectory()) return st.size;
    let total = 0;
    for (const name of await readdir(path))
      total += await size(join(path, name)).catch(() => 0);
    return total;
  }

  async function cache(clear: boolean) {
    let total = 0;
    for (const [root, names] of [
      [temporaryRoot, stale],
      [backupRoot, backups],
    ] as const) {
      if (!root) continue;
      for (const name of names) {
        const path = join(root, name);
        const removable = await lstat(path)
          .then((stat) => !stat.isSymbolicLink())
          .catch(() => false);
        if (!removable) continue;
        const amount = await size(path);
        if (clear) {
          await rm(path, { recursive: true, force: true });
          names.delete(name);
        }
        total += amount;
      }
    }
    return total;
  }

  return {
    snapshot: async (root: string) => {
      const applicationBytes = await size(data),
        cacheBytes = await cache(false);
      return {
        root,
        data,
        applicationBytes: Math.max(0, applicationBytes - cacheBytes),
        cacheBytes,
      };
    },
    clear: () => cache(true),
  };
}
