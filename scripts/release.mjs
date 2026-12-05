import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const run = (command, args) => {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
run(npm, ["run", "build"]);
run(process.execPath, ["scripts/package.mjs"]);
run(process.execPath, ["scripts/verify-release.mjs"]);

const pkg = JSON.parse(await readFile("package.json", "utf8"));
const config = JSON.parse(await readFile("update.config.json", "utf8"));
const text = (value, max = 2000) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const version = String(pkg.version);
const channel =
  text(process.env.STEPLUME_UPDATE_CHANNEL, 32) ||
  text(config.channel, 32) ||
  "latest";
const hook = text(process.env.STEPLUME_RELEASE_WEBHOOK, 2000);
if (!hook) {
  console.log(
    "\n未配置发布广播地址（STEPLUME_RELEASE_WEBHOOK）。文件已生成，请在发布后通知在线客户端检查更新。",
  );
  process.exit(0);
}
const target = new URL(hook);
if (
  (target.protocol !== "https:" && target.hostname !== "127.0.0.1") ||
  target.username ||
  target.password
)
  throw Error("发布广播地址必须是 HTTPS");
const token = text(process.env.STEPLUME_RELEASE_TOKEN, 4096);
const response = await fetch(target, {
  method: "POST",
  redirect: "error",
  headers: {
    "content-type": "application/json",
    ...(token ? { authorization: "Bearer " + token } : {}),
  },
  body: JSON.stringify({ version, channel }),
  signal: AbortSignal.timeout(15000),
});
if (!response.ok) {
  console.error("发布广播失败 HTTP " + response.status);
  process.exit(1);
}
const notes = resolve("release-notes", version + ".md");
if (existsSync(notes))
  console.log("\n已广播 v" + version + "，更新说明来自 " + notes);
else console.log("\n已广播 v" + version + "。");