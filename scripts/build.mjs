import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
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
