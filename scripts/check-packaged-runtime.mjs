// Runs via stdin in the shipped Electron (ELECTRON_RUN_AS_NODE=1), cwd = resources/app.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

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
const home = await mkdtemp(join(tmpdir(), "enjiu-packaged-sdk-"));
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
                openai: { apiKeyEnv: "ENJIU_PI_AI_KEY" },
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
    env: { ...process.env, ENJIU_PI_AI_KEY: "fixture" },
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
