import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Worker } from "node:worker_threads";
import { skillActionLanguage, type SkillAction } from "../contracts";
import { skillActionJson } from "../skills/actions";
import { withRestrictedPowerShell } from "./windows-appcontainer";

const command = [
  "$ErrorActionPreference = 'Stop'",
  "$data = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText((Join-Path $workspace 'input.json')))",
  "try {",
  "$action = [ScriptBlock]::Create($data.source)",
  "$result = & $action -InputData $data.value",
  "ConvertTo-Json -InputObject @{ result = $result } -Depth 32 -Compress",
  "} catch { ConvertTo-Json -InputObject @{ error = $_.Exception.Message } -Compress }",
].join("; ");

function runJavaScript(script: string, input: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./skill-action-worker.mjs", import.meta.url), {
    workerData: { script, input }, env: {}, execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 48 },
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  return new Promise<string>((resolve, reject) => {
    timeout = setTimeout(() => reject(Error("JavaScript 技能动作执行超时")), 8000);
    cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    worker.once("message", (message: { json?: unknown; error?: unknown }) => {
      if (typeof message.json === "string") resolve(message.json);
      else reject(Error(typeof message.error === "string" ? message.error : "JavaScript 技能动作返回无效"));
    });
    worker.once("error", error => reject(error));
    worker.once("exit", () => reject(Error("JavaScript 技能动作执行进程已退出")));
  }).finally(async () => {
    clearTimeout(timeout);
    if (cancel) signal.removeEventListener("abort", cancel);
    await worker.terminate();
  });
}

async function runPowerShell(script: string, input: string, signal: AbortSignal): Promise<unknown> {
  if (process.platform !== "win32") throw Error("此 PowerShell 技能动作需要 Windows 受限运行环境");
  const payload = '{"value":' + input + ',"source":' + JSON.stringify(script) + '}';
  const output = await mkdtemp(join(tmpdir(), "steplume-skill-action-"));
  try {
    return await withRestrictedPowerShell(command, output, signal,
      (sandbox) => writeFile(join(sandbox, "input.json"), payload, { flag: "wx" }),
      async ({ exitCode, stdout }) => {
        if (exitCode !== 0) throw Error("PowerShell 脚本执行失败");
        let outcome: unknown;
        try { outcome = JSON.parse(stdout.trim()); } catch {}
        if (outcome && typeof outcome === "object") {
          if ("error" in outcome && typeof outcome.error === "string") throw Error(outcome.error.slice(0, 600));
          if ("result" in outcome) return outcome.result;
        }
        throw Error("脚本必须只返回一个可转换为 JSON 的结果");
      }, 20_000);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}

export async function runSkillAction(action: SkillAction, input: unknown, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const json = skillActionJson(input);
  switch (skillActionLanguage(action)) {
    case "javascript": {
      const output = await runJavaScript(action.script, json, signal);
      signal.throwIfAborted();
      return JSON.parse(skillActionJson(JSON.parse(output))) as unknown;
    }
    case "powershell": {
      const result = await runPowerShell(action.script, json, signal);
      signal.throwIfAborted();
      return JSON.parse(skillActionJson(result)) as unknown;
    }
    default:
      throw Error("当前桌面端不支持此技能动作语言");
  }
}

export async function testSkillAction(action: SkillAction, signal: AbortSignal) {
  for (const [index, sample] of action.cases.entries()) {
    let actual: unknown;
    try {
      actual = await runSkillAction(action, sample.input, signal);
    } catch (error) {
      signal.throwIfAborted();
      throw Error("脚本动作 " + action.id + " 的样例 " + (index + 1) + " 执行失败：" + String(error));
    }
    if (!isDeepStrictEqual(actual, sample.expected)) {
      throw Error("脚本动作 " + action.id + " 的样例 " + (index + 1) + " 未通过，实际结果：" +
        skillActionJson(actual).slice(0, 1500));
    }
  }
}
