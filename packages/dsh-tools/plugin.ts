import { connect } from "node:net";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ParameterSchemaSpec } from "@deepseek-ai/dsh-tools";
import { catalog } from "./catalog";
export const inject = ["tools"];
export function apply(ctx: Context) {
  const allowed: unknown = JSON.parse(process.env.ENJIU_TOOLS ?? "[]");
  if (!Array.isArray(allowed) || !allowed.every((name) => typeof name === "string"))
    throw Error("助手工具授权无效");
  const tools = catalog.filter((t) => allowed.includes(t.name));
  for (const tool of tools) {
    const optional = "optionalFields" in tool ? tool.optionalFields : [];
    const parameters: ParameterSchemaSpec = Object.fromEntries([
      ...tool.fields.map((f) => [f, { type: "string", required: true }]),
      ...optional.map((f) => [f, { type: "string" }]),
    ]);
    ctx.tools.register(
      defineTool({
        name: tool.name,
        description: tool.name === "load_skill" && process.env.ENJIU_SKILL_CATALOG
          ? tool.description + "\n" + process.env.ENJIU_SKILL_CATALOG
          : tool.description,
        parameters,
        output: {
          schema: { type: "string" },
          render: (_args, v) => [{ type: "text", text: v }],
        },
        async execute(args, exec) {
          return await new Promise<string>((resolve, reject) => {
            const socket = connect(process.env.ENJIU_PIPE!);
            let data = "";
            const abort = () => socket.destroy(Error("工具已取消"));
            exec.signal.addEventListener("abort", abort, { once: true });
            socket.setTimeout(130000, () => socket.destroy(Error("工具超时")));
            socket.on("connect", () =>
              socket.write(
                JSON.stringify({
                  key: process.env.ENJIU_PIPE_KEY,
                  id: exec.callId,
                  name: tool.name,
                  args,
                }) + "\n",
              ),
            );
            socket.setEncoding("utf8");
            socket.on("data", (chunk) => {
              data += chunk;
              if (data.length > 1500000) socket.destroy(Error("回复过长"));
            });
            socket.on("error", reject);
            socket.on("close", () => {
              exec.signal.removeEventListener("abort", abort);
              try {
                const msg = JSON.parse(data);
                if (msg.error) throw Error(msg.error);
                resolve(String(msg.value));
              } catch (e) {
                reject(e);
              }
            });
            if (exec.signal.aborted) abort();
          });
        },
      }),
    );
  }
  ctx.on("agent/created", ({ agent }): undefined => {
    agent.ctx.tools.restrict({ allow: tools.map((t) => t.name) });
  });
}
