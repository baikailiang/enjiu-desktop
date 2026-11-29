import { lstat, readdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";

// Only temporary package operations left by a previous process are eligible.
// Recognize our own names; never traverse a linked folder or clear live work.
export async function storageUsage(data: string) {
  const temporary = join(data, "plugins", "cache", "tmp");
  const cacheRoot = async () => {
    try {
      const info = await lstat(temporary);
      if (!info.isDirectory() || info.isSymbolicLink()) return "";
      return await realpath(temporary);
    } catch {
      return "";
    }
  };
  const root = await cacheRoot();
  const names = root ? await readdir(root) : [];
  const stale = new Set(
    names.filter((n) =>
      /^(?:publish-)?[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}(?:\.tar\.gz)?$/i.test(
        n,
      ),
    ),
  );
  async function size(path: string): Promise<number> {
    const st = await lstat(path);
    if (st.isSymbolicLink()) return 0;
    if (!st.isDirectory()) return st.isFile() ? st.size : 0;
    let total = 0;
    for (const name of await readdir(path))
      total += await size(join(path, name)).catch(() => 0);
    return total;
  }
  async function cache(clear: boolean) {
    let total = 0;
    if (!stale.size) return 0;
    const base = await cacheRoot();
    if (!base) return 0;
    for (const name of stale) {
      const path = join(base, name);
      if (
        !(await lstat(path)
          .then((s) => !s.isSymbolicLink())
          .catch(() => false))
      )
        continue;
      const amount = await size(path);
      if (clear) {
        await rm(path, { recursive: true, force: true });
        stale.delete(name);
      }
      total += amount;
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
