import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readdir, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import { builds, copyStatic, prepareFileViewerAssets } from "./build-config.mjs";

const results = await Promise.all(builds.map(({ name, config }) =>
  build({ ...config, metafile: name === "renderer" })));
await copyStatic();

// Keep chunks from the current build in the packaged build directory.
const renderer = results[builds.findIndex(({ name }) => name === "renderer")];
const outputs = new Set(Object.keys(renderer.metafile.outputs).map(path => resolve(path)));
for (const entry of await readdir("build/chunks", { withFileTypes: true })) {
  const path = resolve("build/chunks", entry.name);
  if (entry.isFile() && /-[A-Z0-9]{8}\.js$/.test(entry.name) && !outputs.has(path)) {
    await unlink(path);
  }
}
prepareFileViewerAssets();

// 开发模式下运行的是 node_modules/electron/dist/electron.exe。
// 若该 exe 的版本资源仍是旧品牌，Windows 任务管理器会显示旧名称。
// 这里按 brand.config.json 同步一次，让开发模式的进程名/描述与产品名一致。
if (process.platform === "win32") {
  const exe = "node_modules/electron/dist/electron.exe";
  const rcedit = "scripts/tools/rcedit-x64.exe";
  const brandIcon = "apps/desktop/assets/brand.ico";
  try {
    if (existsSync(exe) && existsSync(rcedit) && existsSync("brand.config.json")) {
      const brand = JSON.parse(readFileSync("brand.config.json", "utf8"));
      execFileSync(
        rcedit,
        [
          exe,
          // 开发模式任务栏 / 通知左上角图标直接取 exe 内嵌图标，必须一并替换
          ...(existsSync(brandIcon) ? ["--set-icon", brandIcon] : []),
          "--set-version-string", "ProductName", brand.productName,
          "--set-version-string", "FileDescription", brand.productName,
          "--set-version-string", "InternalName", brand.executableName,
          "--set-version-string", "OriginalFilename", brand.executableName + ".exe",
          "--set-version-string", "CompanyName", brand.appName,
        ],
        { stdio: "pipe", windowsHide: true, timeout: 60000 }
      );
      console.log("[build] 已同步 electron.exe 品牌信息为 " + brand.productName);
    }
  } catch (error) {
    // 应用正在运行时 exe 被占用，改不动；这不影响构建，也不影响打包产物。
    console.warn("[build] 跳过同步 electron.exe 品牌信息（可能正在运行）：" + (error.stderr?.toString().trim() || error.message));
  }
}
