import { context } from "esbuild";
import { watch } from "node:fs";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { builds, copyStatic, prepareFileViewerAssets } from "./build-config.mjs";
import { ensureProtocolLauncher } from "./protocol-launcher.mjs";

ensureProtocolLauncher();
const require = createRequire(import.meta.url);
const electron = require("electron");
const restartNames = new Set(["main", "preload", "web-prompt-preload", "tools"]);
const contexts = [];
const failed = new Set();
const pending = new Set(builds.map(({ name }) => name));
let child;
let restarting = false;
let shuttingDown = false;
let restartRequired = false;
let restartTimer;
let staticTimer;
let staticWatcher;

function describe(result) {
  return result.errors
    .map((error) => {
      const where = error.location
        ? `${error.location.file}:${error.location.line}:${error.location.column}`
        : "";
      return `${where} ${error.text}`.trim();
    })
    .join("\n");
}

function launch() {
  const proc = spawn(electron, [".", ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env },
  });
  child = proc;
  proc.on("error", (error) => {
    console.error("[dev] Electron 启动失败：", error);
    void shutdown(1);
  });
  proc.on("exit", (code) => {
    if (child !== proc || restarting || shuttingDown) return;
    child = undefined;
    console.log("\n[dev] Electron 已退出，停止监听。");
    void shutdown(code ?? 0);
  });
}

async function restart() {
  if (restarting || shuttingDown || pending.size || failed.size) return;
  if (!child) {
    launch();
    return;
  }
  if (!restartRequired) return;
  restarting = true;
  restartRequired = false;
  const old = child;
  child = undefined;
  const exited = once(old, "exit");
  old.kill();
  await exited.catch(() => {});
  restarting = false;
  scheduleRestart();
}

function scheduleRestart() {
  clearTimeout(restartTimer);
  if (restarting || shuttingDown || pending.size || failed.size) return;
  if (child && !restartRequired) return;
  restartTimer = setTimeout(() => void restart(), 300);
}

function onEnd(name, result) {
  pending.delete(name);
  if (result.errors.length) {
    failed.add(name);
    console.error(`\n[dev] ${name} 构建失败：\n${describe(result)}`);
    return;
  }
  failed.delete(name);
  if (child && restartNames.has(name)) restartRequired = true;
  scheduleRestart();
}

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(restartTimer);
  clearTimeout(staticTimer);
  staticWatcher?.close();
  await Promise.all(contexts.map((ctx) => ctx.dispose().catch(() => {})));
  const proc = child;
  child = undefined;
  if (proc?.pid && proc.exitCode === null) {
    const exited = once(proc, "exit");
    proc.kill();
    await exited.catch(() => {});
  }
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

for (const item of builds) {
  const ctx = await context({
    ...item.config,
    plugins: [
      ...(item.config.plugins ?? []),
      {
        name: "steplume-dev-watch",
        setup(build) {
          build.onStart(() => { pending.add(item.name); });
          build.onEnd((result) => onEnd(item.name, result));
        },
      },
    ],
  });
  contexts.push(ctx);
}

await copyStatic();
prepareFileViewerAssets();
staticWatcher = watch(
  resolve("apps/desktop"),
  { recursive: true },
  (_event, file) => {
    const name = String(file ?? "");
    if (name !== "startup.js" && !/\.(html|css|png|ico)$/i.test(name)) return;
    clearTimeout(staticTimer);
    staticTimer = setTimeout(() => {
      void copyStatic().catch((error) =>
        console.error("[dev] 复制静态文件失败：" + String(error)),
      );
    }, 100);
  },
);
await Promise.all(contexts.map((ctx) => ctx.watch()));
console.log(
  "\n[dev] 正在监听。界面改动自动刷新，主进程、预加载和工具改动自动重启。",
);
