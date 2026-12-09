import { execSync, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { build } from "esbuild";
import { builds, copyStatic } from "./build-config.mjs";

await Promise.all(builds.map(({ config }) => build(config)));
await copyStatic();

// File Viewer 的 Workers / WASM / 字体必须随应用一起部署，缺失会导致对应格式不可用。
// 资产约 190MB，已存在时跳过，避免每次增量构建都重复复制。
if (!existsSync("build/file-viewer/flyfish-viewer-assets.json")) {
  console.log("[build] copying file-viewer runtime assets…");
  execSync("npx --no-install file-viewer-copy-assets ./build/file-viewer", { stdio: "inherit" });
}

// 开发模式下运行的是 node_modules/electron/dist/electron.exe。
// 若该 exe 的版本资源仍是旧品牌，Windows 任务管理器会显示旧名称。
// 这里按 brand.config.json 同步一次，让开发模式的进程名/描述与产品名一致。
if (process.platform === "win32") {
  const exe = "node_modules/electron/dist/electron.exe";
  const rcedit = "scripts/tools/rcedit-x64.exe";
  try {
    if (existsSync(exe) && existsSync(rcedit) && existsSync("brand.config.json")) {
      const brand = JSON.parse(readFileSync("brand.config.json", "utf8"));
      execFileSync(
        rcedit,
        [
          exe,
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
