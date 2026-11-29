import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import {
  parseConnectorDirectory,
  type ConnectorPlugin,
  type ConnectorPluginOptions,
} from "../../packages/connector-plugins";

const MAX_PACKAGE = 24 * 1024 * 1024;
const MAX_FILE = 10 * 1024 * 1024;
const MAX_FILES = 400;

export interface InstalledConnector {
  slug: string;
  version: string;
  enabled: boolean;
  installedAt: number;
  dir: string;
  plugin: ConnectorPlugin;
}

interface RegistryEntry {
  version: string;
  enabled: boolean;
  installedAt: number;
}

interface Registry {
  version: 1;
  items: Record<string, RegistryEntry>;
}

function registryFile(root: string) {
  return join(root, "installed.json");
}

function readRegistry(root: string): Registry {
  try {
    const value = JSON.parse(readFileSync(registryFile(root), "utf8")) as Registry;
    if (value?.version === 1 && value.items && typeof value.items === "object")
      return value;
  } catch {}
  return { version: 1, items: {} };
}

function writeRegistry(root: string, value: Registry) {
  mkdirSync(root, { recursive: true });
  const target = registryFile(root);
  const temp = target + "." + randomUUID() + ".tmp";
  writeFileSync(temp, JSON.stringify(value, null, 2));
  renameSync(temp, target);
}

function safeName(name: string) {
  const value = name.replace(/\\/g, "/");
  if (
    !value ||
    value.startsWith("/") ||
    value.split("/").some((part) => part === ".." || part === ".") ||
    /^[a-zA-Z]:/.test(value)
  )
    throw Error("连接器包包含非法路径");
  return value;
}

export function createConnectorInstaller(root: string, options: ConnectorPluginOptions = {}) {
  function pathOf(slug: string, version: string) {
    return join(root, "packages", slug, version);
  }

  function list(): InstalledConnector[] {
    const registry = readRegistry(root);
    const rows: InstalledConnector[] = [];
    for (const [slug, entry] of Object.entries(registry.items)) {
      try {
        const dir = pathOf(slug, entry.version);
        const plugin = parseConnectorDirectory(dir, entry.version, options);
        if (plugin.slug !== slug) continue;
        rows.push({
          slug,
          version: entry.version,
          enabled: entry.enabled !== false,
          installedAt: entry.installedAt,
          dir,
          plugin,
        });
      } catch {}
    }
    return rows.sort((a, b) => a.plugin.displayName.localeCompare(b.plugin.displayName));
  }

  async function install(optionsValue: {
    bytes: Uint8Array;
    expectedSha256?: string;
    allowInsecureLocalhost?: boolean;
  }): Promise<InstalledConnector> {
    const bytes = optionsValue.bytes;
    if (bytes.length > MAX_PACKAGE) throw Error("连接器包超过 24 MiB");
    if (optionsValue.expectedSha256) {
      const actual = createHash("sha256").update(bytes).digest("hex");
      if (actual !== optionsValue.expectedSha256)
        throw Error("连接器包校验失败，请重新下载");
    }
    const zip = await JSZip.loadAsync(bytes);
    const files = Object.values(zip.files).filter((file) => !file.dir);
    if (!files.length || files.length > MAX_FILES)
      throw Error("连接器包文件数无效");
    const contents = new Map<string, Buffer>();
    let total = 0;
    for (const file of files) {
      const name = safeName(file.name);
      if ((Number(file.unixPermissions ?? 0) & 0o170000) === 0o120000)
        throw Error("连接器包不能包含符号链接");
      const content = await file.async("nodebuffer");
      if (content.length > MAX_FILE)
        throw Error("连接器包单文件不能超过 10 MiB");
      total += content.length;
      if (total > MAX_PACKAGE) throw Error("连接器包解压后超过 24 MiB");
      contents.set(name, content);
    }
    if (!contents.has("plugin.json") || !contents.has("mcp.json"))
      throw Error("连接器包根目录必须包含 plugin.json 和 mcp.json");
    const temp = join(root, "packages", ".tmp-" + randomUUID());
    await mkdir(temp, { recursive: true });
    try {
      for (const [name, content] of contents) {
        const path = join(temp, ...name.split("/"));
        await mkdir(join(path, ".."), { recursive: true });
        await writeFile(path, content);
      }
      const preview = parseConnectorDirectory(temp, "0.0.0", {
        ...options,
        allowInsecureLocalhost:
          optionsValue.allowInsecureLocalhost ?? options.allowInsecureLocalhost,
      });
      const target = pathOf(preview.slug, preview.version);
      await rm(target, { recursive: true, force: true });
      await mkdir(join(root, "packages", preview.slug), { recursive: true });
      await rename(temp, target);
      const plugin = parseConnectorDirectory(target, preview.version, {
        ...options,
        allowInsecureLocalhost:
          optionsValue.allowInsecureLocalhost ?? options.allowInsecureLocalhost,
      });
      const registry = readRegistry(root);
      registry.items[plugin.slug] = {
        version: plugin.version,
        enabled: registry.items[plugin.slug]?.enabled !== false,
        installedAt: Date.now(),
      };
      writeRegistry(root, registry);
      return {
        slug: plugin.slug,
        version: plugin.version,
        enabled: registry.items[plugin.slug].enabled,
        installedAt: registry.items[plugin.slug].installedAt,
        dir: target,
        plugin,
      };
    } catch (error) {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  function setEnabled(slug: string, enabled: boolean) {
    const registry = readRegistry(root);
    const entry = registry.items[slug];
    if (!entry) throw Error("连接器未安装");
    registry.items[slug] = { ...entry, enabled };
    writeRegistry(root, registry);
  }

  async function remove(slug: string) {
    const registry = readRegistry(root);
    const entry = registry.items[slug];
    if (!entry) return;
    await rm(join(root, "packages", slug), { recursive: true, force: true });
    delete registry.items[slug];
    writeRegistry(root, registry);
  }

  function get(slug: string) {
    return list().find((item) => item.slug === slug);
  }

  return { list, install, setEnabled, remove, get, root };
}

export type ConnectorInstaller = ReturnType<typeof createConnectorInstaller>;
