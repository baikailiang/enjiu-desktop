// Runs via stdin in the shipped Electron (ELECTRON_RUN_AS_NODE=1), cwd = resources/app.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const root = pathToFileURL(process.cwd() + sep).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    if (result.url.startsWith("file:") && !result.url.startsWith(root))
      throw Error("运行时依赖位于安装包外：" + result.url);
    return result;
  },
});
const { DeepSeekHarness } = await import("@deepseek-ai/dsh-sdk-client");
for (const name of ["web-prompt.html", "web-prompt.js", "web-prompt-preload.cjs", "web-prompt.css"])
  await access(resolve("build", name));
const browserHelp = execFileSync(process.execPath,
  [resolve("node_modules/@playwright/mcp/cli.js"), "--help"],
  { encoding: "utf8", windowsHide: true, timeout: 15000 });
assert.match(browserHelp, /--browser/);
console.log("安装版网页助手组件和登录窗口资源加载通过");
const skillWorker = new Worker(resolve("build/skill-action-worker.mjs"), {
  execArgv: [], env: {},
  workerData: { script: "function run(input) { return {total: input * 2}; }", input: "21" },
});
try {
  const message = await new Promise((resolve, reject) => {
    skillWorker.once("message", resolve);
    skillWorker.once("error", reject);
    skillWorker.once("exit", () => reject(Error("安装版技能动作执行器提前退出")));
  });
  assert.deepEqual(message, { json: '{"total":42}' });
  console.log("安装版 JavaScript 技能动作运行时加载并验证通过");
} finally {
  await skillWorker.terminate();
}
const core = resolve("..", "memorycore");
for (const path of ["runtime.json", "LICENSE", "tdai-gateway.standalone.yaml", "src/gateway/server.ts"])
  await access(join(core, path));
execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-"], {
  cwd: core, windowsHide: true, timeout: 45000,
  stdio: ["pipe", "inherit", "inherit"],
  input: `import { DatabaseSync } from "node:sqlite";
    import * as jieba from "@node-rs/jieba";
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE VIRTUAL TABLE probe USING fts5(content)");
    if (typeof jieba.Jieba !== "function") throw Error("MemoryCore 的中文分词依赖未加载");
    db.close();`,
});
console.log("安装版 MemoryCore 资源、中文分词和 SQLite FTS5 验证通过");
const home = await mkdtemp(join(tmpdir(), "steplume-packaged-sdk-"));
try {
  const harness = new DeepSeekHarness({
    cwd: home, processCwd: home, dshHome: home,
    profile: "sdk-minimal", initializeTimeoutMs: 60000,
  });
  try {
    await harness.start();
    assert.equal(resolve(await harness.session(randomUUID()).getWorkingDirectory()), resolve(home));
    console.log("安装版 DSH SDK 加载、初始化和会话握手通过");
  } finally {
    await harness.close();
  }

  const patch = join(home, "pi-ai.patch.yml");
  await writeFile(
    patch,
    JSON.stringify([
      {
        insert: [
          {
            id: "llm-pi-ai",
            name: "@deepseek-ai/dsh-llm-pi-ai",
            config: {
              providers: {
                openai: { apiKeyEnv: "STEPLUME_PI_AI_KEY" },
              },
            },
          },
        ],
      },
    ]),
  );
  const piAi = new DeepSeekHarness({
    cwd: home,
    processCwd: home,
    dshHome: home,
    profile: "sdk-minimal",
    patches: [patch],
    provider: "openai",
    model: "gpt-4.1",
    initializeTimeoutMs: 60000,
    env: { ...process.env, STEPLUME_PI_AI_KEY: "fixture" },
  });
  try {
    await piAi.start();
    console.log("安装版 pi-ai 多模型路由加载通过");
  } finally {
    await piAi.close();
  }
} finally {
  await rm(home, { recursive: true, force: true });
}
