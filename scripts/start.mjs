import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { ensureProtocolLauncher } from "./protocol-launcher.mjs";

ensureProtocolLauncher();
const require = createRequire(import.meta.url);
const child = spawn(require("electron"), [".", ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { ...process.env },
});
child.on("error", error => {
  console.error("[start] Electron 启动失败：", error);
  process.exit(1);
});
child.on("exit", code => process.exit(code ?? 0));
