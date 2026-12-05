import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { harness } from "../packages/agent-engine/adapter";
import { listenTools } from "../packages/agent-engine/broker";
const home = await mkdtemp(join(tmpdir(), "Steplume SDK ")),
  session = crypto.randomUUID();
const broker = await listenTools(async () => {
  throw Error("探针不执行业务工具");
});
const h = await harness({
  home,
  root: home,
  plugin: resolve("build/tools.mjs"),
  session,
  pipe: broker.pipe,
  key: broker.key,
  kb: false,
  spec: {
    id: "probe",
    name: "探针",
    prompt: "你是连接探针。",
    tools: [],
    limits: { timeoutSeconds: 60, maxToolCalls: 1 },
  },
  settings: {
    model: "deepseek-v4-flash",
    apiKey: "",
    enterprise: "",
    token: "",
  },
  ask: async () => "deny",
});
try {
  await h.start();
  console.log(
    "DSH initialized:",
    await h.session(session).getWorkingDirectory(),
  );
} finally {
  await h.close();
  await broker.close();
}
