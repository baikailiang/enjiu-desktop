import { build, Platform, Arch } from "electron-builder";
import { basename, dirname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, createReadStream, existsSync } from "node:fs";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { prepareMemoryCore } from "./prepare-memorycore.mjs";

if (process.platform !== "darwin") {
  throw Error("macOS 应用必须在 macOS 构建机或 macOS CI runner 上构建");
}

const text = (value, max = 2000) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const brand = JSON.parse(await readFile("brand.config.json", "utf8"));
const config = JSON.parse(await readFile("update.config.json", "utf8"));
const version = String(pkg.version);
const outDir = text(process.env.STEPLUME_OUTPUT_DIR, 200) || "release-mac";
const url = text(process.env.STEPLUME_UPDATE_URL) || text(config.url);
const channel =
  text(process.env.STEPLUME_UPDATE_CHANNEL, 32) || text(config.channel, 32) || "latest";
const publisher = (Array.isArray(config.publisher) ? config.publisher : [config.publisher])
  .map((value) => text(value, 300))
  .filter(Boolean);
if (url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash)
    throw Error("更新源必须是 HTTPS 根地址，且不能包含凭据、查询或锚点");
}
const archName = text(process.env.STEPLUME_MAC_ARCH, 20) || process.arch;
if (!["x64", "arm64", "universal"].includes(archName))
  throw Error("STEPLUME_MAC_ARCH 只能是 x64 / arm64 / universal");
const arch = archName === "x64" ? Arch.x64 : archName === "arm64" ? Arch.arm64 : Arch.universal;
const publish = url
  ? [{
      provider: "generic",
      url: url.replace(/\/+$/, ""),
      channel,
      ...(publisher.length ? { publisherName: publisher } : {}),
    }]
  : undefined;
const notesFile = resolve("release-notes", version + ".md");
const releaseInfo = existsSync(notesFile) ? { releaseNotes: await readFile(notesFile, "utf8") } : undefined;
const memoryCore = await prepareMemoryCore();
const temporaryRoot = await realpath(tmpdir());
const electronDist = await mkdtemp(join(temporaryRoot, "steplume-electron-dist-"));
const notarize = Boolean(text(process.env.APPLE_ID) || text(process.env.APPLE_API_KEY));

let files;
try {
  await cp(resolve("node_modules/electron/dist"), electronDist, { recursive: true });
  if (process.platform === "darwin") {
    try { chmodSync(join(electronDist, "Electron.app/Contents/MacOS/Electron"), 0o755); } catch {}
  }
  files = await build({
    targets: Platform.MAC.createTarget(["dmg", "zip"], arch),
    config: {
      appId: brand.appId,
      productName: brand.productName,
      asar: false,
      protocols: [{ name: brand.protocolName, schemes: [brand.protocol] }],
      npmRebuild: false,
      electronDist,
      directories: { output: outDir },
      files: ["build/**/*", "package.json"],
      extraResources: [
        { from: memoryCore, to: "memorycore", filter: ["**/*", "!package-lock.json", "!node_modules{,/**}"] },
        { from: join(memoryCore, "node_modules"), to: "memorycore/node_modules" },
      ],
      afterPack: async ({ appOutDir }) => {
        const executable = join(appOutDir, brand.productName + ".app", "Contents", "MacOS", brand.executableName);
        if (!existsSync(executable)) throw Error("打包后未找到 macOS 可执行文件：" + executable);
      },
      mac: {
        category: "public.app-category.productivity",
        hardenedRuntime: true,
        gatekeeperAssess: false,
        entitlements: "apps/desktop/entitlements.mac.plist",
        entitlementsInherit: "apps/desktop/entitlements.mac.plist",
        target: [
          { target: "dmg", arch },
          { target: "zip", arch },
        ],
        notarize,
      },
      dmg: {
        artifactName: brand.productName + "-${version}-${arch}.${ext}",
      },
      compression: "normal",
      ...(publish ? { publish } : {}),
      ...(releaseInfo ? { releaseInfo } : {}),
    },
  });
} finally {
  const actual = await realpath(electronDist).catch(() => electronDist);
  if (!relative(temporaryRoot, dirname(actual)) && basename(actual).startsWith("steplume-electron-dist-"))
    await rm(actual, { recursive: true, force: true });
}

const artifacts = files.filter((file) => /\.(dmg|zip)$/.test(file));
for (const file of artifacts) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  await writeFile(file + ".sha256", hash.digest("hex") + "\n");
}
if (!notarize) {
  console.warn("未配置 Apple 公证凭据（APPLE_ID/APPLE_APP_SPECIFIC_PASSWORD/APPLE_TEAM_ID 或 APPLE_API_KEY 系列），发布包可能无法通过 Gatekeeper。");
}
console.log("macOS 产物：");
for (const file of artifacts) console.log("  " + file);
