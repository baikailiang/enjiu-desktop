import { createWriteStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import tar from "tar";

const repo = fileURLToPath(new URL("../", import.meta.url));
const dependencies = join(repo, "scripts", "memorycore");
export const memoryCoreDirectory = join(repo, ".memorycore-runtime");
export const memoryCoreCommit = "b388ad7da4080b0edf1ea26276b0b3727b0ead49";
const integration = 3;
const marker = { commit: memoryCoreCommit, integration, platform: process.platform, arch: process.arch };

async function ready() {
  try {
    const existing = JSON.parse(await readFile(join(memoryCoreDirectory, "runtime.json"), "utf8"));
    return Object.entries(marker).every(([key, value]) => existing[key] === value) &&
      ["LICENSE", "src/gateway/server.ts", "node_modules/tsx/package.json", "node_modules/@node-rs/jieba/package.json"]
        .every(path => existsSync(join(memoryCoreDirectory, path)));
  } catch { return false; }
}

export async function finalizeMemoryCore(directory) {
  const records = join(directory, "src", "core", "record");
  async function change(file, before, after) {
    const path = join(records, file);
    const source = (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
    if (source.includes(after)) return;
    if (source.split(before).length !== 2) throw Error("MemoryCore 接口已变化，请重新验证跨会话更正：" + file);
    await writeFile(path, source.replace(before, () => after));
  }
  // Retrieve dedup candidates across conversations with the same tenant, owner and project.
  await change("l1-extractor.ts",
    "filter: { teamId, userId, agentId, sessionId, taskId }",
    "filter: { teamId, userId, agentId, taskId }");
  // Once replacement spans conversations, their writes must share the same scope lock.
  await change("../../services/pipeline-worker.ts",
    "    // L1 + flush 仍是 session 级\n    return `pipeline:${ns}:s:${task.sessionId}`;",
    "    // Desktop memory can update another conversation in this scope.\n    return `pipeline:${ns}`;");
  // The model may only replace records from the candidate pool for this particular item.
  const parseDecisions = "    const decisions = parseBatchResult(result, memories, logger);";
  await change("l1-dedup.ts",
    parseDecisions + "\n    return decisions;\n  } catch (err) {",
    `${parseDecisions}
    const candidates = new Map(matches.map(match => [
      match.newMemory.record_id, new Set(match.candidates.map(candidate => candidate.id)),
    ]));
    return decisions.map(decision => {
      const allowed = candidates.get(decision.record_id);
      const target_ids = decision.target_ids.filter(id => allowed?.has(id));
      if (((decision.action === "update" || decision.action === "merge") && !target_ids.length) ||
          (decision.action === "skip" && !allowed?.size))
        return { record_id: decision.record_id, action: "store" as const, target_ids: [] };
      return { ...decision, target_ids };
    });
  } catch (err) {`);
  const writer = join(records, "l1-writer.ts");
  const source = (await readFile(writer, "utf8")).replace(/\r\n/g, "\n");
  const oldStart = source.indexOf("    // Remove target records from VectorStore");
  const oldEnd = source.indexOf("    try {\n      await appendRecord", oldStart);
  const upsert = "      const upsertOk = await vectorStore.upsertL1(record, embedding);";
  const deleteAfterUpsert = `${upsert}
      if (upsertOk && (decision.action === "update" || decision.action === "merge")) {
        const targets = decision.target_ids.filter(id => id !== record.id);
        await vectorStore.deleteL1Batch(targets, { teamId, userId, agentId, taskId });
      }`;
  if (!source.includes(deleteAfterUpsert)) {
    if (oldStart < 0 || oldEnd < 0 || source.split(upsert).length !== 2)
      throw Error("MemoryCore 写入接口已变化，请重新验证跨会话更正");
    await writeFile(writer, (source.slice(0, oldStart) + source.slice(oldEnd)).replace(upsert, deleteAfterUpsert));
  }
  await change("../../adapters/standalone/llm-runner.ts",
    "const TAG = \"[memory-tdai] [standalone-runner]\";",
    `const TAG = "[memory-tdai] [standalone-runner]";

function desktopUsage(model: string, usage: unknown, outcome: "completed" | "failed") {
  if (process.connected) process.send?.({ type: "steplume.memory.usage", model, usage, outcome }, () => {});
}`);
  await change("../../adapters/standalone/llm-runner.ts",
    "      const callParams = {\n        model: provider.chat(this.model),",
    `      const callParams = {
        model: provider.chat(this.model),
        onStepFinish: ({ usage, finishReason }: {
          usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number;
            inputTokenDetails?: { noCacheTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } };
          finishReason: string;
        }) => {
          const read = usage.inputTokenDetails?.cacheReadTokens ?? 0;
          const write = usage.inputTokenDetails?.cacheWriteTokens ?? 0;
          desktopUsage(this.model, {
            inputTokens: usage.inputTokenDetails?.noCacheTokens ??
              (usage.inputTokens === undefined ? undefined : Math.max(0, usage.inputTokens - read - write)),
            outputTokens: usage.outputTokens, totalTokens: usage.totalTokens,
            cacheReadTokens: read, cacheWriteTokens: write,
          }, finishReason === "error" ? "failed" : "completed");
        },`);
  await change("../../adapters/standalone/llm-runner.ts",
    "      if (APICallError.isInstance(err)) {",
    `      if (APICallError.isInstance(err)) {
        desktopUsage(this.model, undefined, "failed");`);
  await writeFile(join(directory, "runtime.json"), JSON.stringify(marker));
}

async function removeStage(directory) {
  const parent = await realpath(repo);
  const actual = await realpath(directory);
  const local = relative(parent, actual);
  if (!local.startsWith(".memorycore-runtime-") || basename(local) !== local || relative(parent, dirname(actual)))
    throw Error("无法核验 MemoryCore 构建目录");
  await rm(actual, { recursive: true, force: true });
}

export async function prepareMemoryCore() {
  if (await ready()) return memoryCoreDirectory;
  console.log("[memorycore] 正在准备固定版本的记忆运行组件");
  const stage = await mkdtemp(join(repo, ".memorycore-runtime-"));
  try {
    const archive = join(stage, "upstream.tar.gz");
    const source = "https://codeload.github.com/TencentCloud/TencentDB-Agent-Memory/tar.gz/" + memoryCoreCommit;
    const response = await fetch(source, { redirect: "error", signal: AbortSignal.timeout(600_000) });
    if (!response.ok || !response.body) throw Error("下载 MemoryCore 源码失败 HTTP " + response.status);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(archive));
    const code = join(stage, "MemoryCore");
    await mkdir(code, { recursive: true });
    await tar.x({
      file: archive,
      cwd: stage,
      strip: 1,
      strict: true,
      filter: path => {
        const name = path.split("/").slice(1).join("/");
        return name === "LICENSE" || name === "MemoryCore/tdai-gateway.standalone.yaml" ||
          (name.startsWith("MemoryCore/src/") && !/(?:__tests__\/|\.(?:test|spec)\.ts$)/.test(name));
      },
    });
    await Promise.all([
      copyFile(join(dependencies, "package.json"), join(code, "package.json")),
      copyFile(join(dependencies, "package-lock.json"), join(code, "package-lock.json")),
      copyFile(join(stage, "LICENSE"), join(code, "LICENSE")),
    ]);
    const install = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm",
      ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
        cwd: code, stdio: "inherit", shell: process.platform === "win32", timeout: 900_000,
      });
    if (install.error || install.status !== 0) throw Error("MemoryCore 运行依赖安装失败", { cause: install.error });
    await finalizeMemoryCore(code);
    const previous = join(stage, "previous");
    if (existsSync(memoryCoreDirectory)) await rename(memoryCoreDirectory, previous);
    try {
      await rename(code, memoryCoreDirectory);
    } catch (error) {
      if (existsSync(previous) && !existsSync(memoryCoreDirectory)) await rename(previous, memoryCoreDirectory);
      throw error;
    }
    return memoryCoreDirectory;
  } finally {
    await removeStage(stage);
  }
}

if (process.argv[1] && !relative(process.argv[1], fileURLToPath(import.meta.url))) await prepareMemoryCore();
