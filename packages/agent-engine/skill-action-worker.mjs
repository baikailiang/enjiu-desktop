import { parentPort, workerData } from "node:worker_threads";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import releaseVariant from "@jitl/quickjs-singlefile-cjs-release-sync";

const maxJsonBytes = 64 * 1024;

async function execute({ script, input }) {
  // Only strings cross this boundary. The guest receives no host functions or module loader.
  const wasm = await newQuickJSWASMModuleFromVariant(releaseVariant);
  const runtime = wasm.newRuntime();
  try {
    runtime.setMemoryLimit(16 * 1024 * 1024);
    runtime.setMaxStackSize(512 * 1024);
    const deadline = performance.now() + 2000;
    let expired = false;
    runtime.setInterruptHandler(() => expired ||= performance.now() >= deadline);
    const context = runtime.newContext();
    try {
      const source = [
        '(() => { "use strict";',
        "const parse = JSON.parse, stringify = JSON.stringify, finite = Number.isFinite;",
        "const method = (() => {",
        script,
        'if (typeof run !== "function") throw Error("请定义 function run(input)");',
        "return run;",
        "})();",
        "const value = method(parse(" + JSON.stringify(input) + "));",
        'if (value && typeof value.then === "function") throw Error("run 必须同步返回一个 JSON 值");',
        "return stringify(value, (_, item) => {",
        'if (item === undefined || typeof item === "function" || typeof item === "symbol" ||',
        '    (typeof item === "number" && !finite(item))) throw Error("动作输出必须是有效的 JSON 数据");',
        "return item;",
        "});",
        "})()",
      ].join("\n");
      const result = context.evalCode(source, "skill-action.js", { type: "global" });
      if (result.error) {
        try {
          if (expired) throw Error("JavaScript 技能动作执行超时");
          throw Error(context.getString(result.error).slice(0, 600) || "JavaScript 技能动作执行失败");
        } finally { result.error.dispose(); }
      }
      try {
        if (context.typeof(result.value) !== "string") throw Error("动作输出必须是有效的 JSON 数据");
        const json = context.getString(result.value);
        if (Buffer.byteLength(json) > maxJsonBytes) throw Error("动作 JSON 数据过大或无效");
        return json;
      } finally { result.value.dispose(); }
    } finally { context.dispose(); }
  } finally { runtime.dispose(); }
}

try {
  parentPort.postMessage({ json: await execute(workerData) });
} catch (error) {
  parentPort.postMessage({ error: error instanceof Error ? error.message.slice(0, 600) : "JavaScript 技能动作执行失败" });
}
