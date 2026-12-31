import { connect } from "node:net";
import type { Context } from "@deepseek-ai/cordis";
import {
  defineTool,
  type ParameterSchemaSpec,
  type ValueSchemaSpec,
} from "@deepseek-ai/dsh-tools";
import { catalog } from "./catalog";
import { leadTools, memberTools, memberReadTools } from "../agent-engine/team";

export const inject = ["tools"];

interface DynamicTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

function forwardAssistantText(ctx: Context) {
  const rootSession = process.env.STEPLUME_SESSION;
  if (!rootSession || !process.env.STEPLUME_PIPE) return;
  let attempt: { id: string; turn: number; step: number; text: string } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  const send = (text: string) => {
    timer = undefined;
    if (!attempt) return;
    const { turn, step } = attempt;
    void callBridge(".assistant-text", { turn, step, revision: ++revision, text }, {
      callId: `assistant-text-${revision}`, signal: AbortSignal.timeout(2000), agent: { id: rootSession },
    }).catch(() => {});
  };
  ctx.on("agent/assistant-stream", ({ agent, frame }) => {
    if (agent.session.id !== rootSession) return;
    if (frame.type === "start") {
      clearTimeout(timer);
      timer = undefined;
      attempt = { id: frame.attemptId, turn: frame.turn, step: frame.step, text: "" };
      if (revision) send("");
    } else if (attempt?.id === frame.attemptId) {
      if (frame.type === "end") {
        clearTimeout(timer);
        const handedOff = frame.outcome.kind === "committed" && frame.outcome.eventType === "assistant/message";
        if (attempt.text && !handedOff) send("");
        timer = undefined;
        attempt = undefined;
      } else if (frame.chunk.type === "text-delta" && frame.chunk.text && attempt.text.length < 64000) {
        const first = attempt.text.length === 0;
        attempt.text = (attempt.text + frame.chunk.text).slice(0, 64000);
        if (first) send(attempt.text);
        else if (!timer) timer = setTimeout(() => { if (attempt) send(attempt.text); }, 80);
      }
    }
  }, { global: true });
}

function safeText(value: unknown, max = 4000) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function valueSchema(value: unknown): ValueSchemaSpec {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { type: "json" };
  const row = value as Record<string, unknown>;
  const description = safeText(row.description, 1000);
  const annotations = description ? { description } : {};
  if (row.type === "string") return { type: "string", ...annotations };
  if (row.type === "number") return { type: "number", ...annotations };
  if (row.type === "integer") return { type: "integer", ...annotations };
  if (row.type === "boolean") return { type: "boolean", ...annotations };
  if (row.type === "null") return { type: "null", ...annotations };
  if (row.type === "array")
    return {
      type: "array",
      items: valueSchema(row.items),
      ...annotations,
    };
  if (row.type === "object")
    return {
      type: "object",
      properties: parameterSchema(row),
      additionalProperties: true,
      ...annotations,
    };
  if (Array.isArray(row.oneOf) && row.oneOf.length >= 2) {
    const branches = row.oneOf.slice(0, 4).map(valueSchema);
    if (branches.length >= 2)
      return {
        oneOf: [branches[0], branches[1], ...branches.slice(2)],
        ...annotations,
      } as ValueSchemaSpec;
  }
  return { type: "json", ...annotations };
}

function parameterSchema(schema: Record<string, unknown>): ParameterSchemaSpec {
  const properties =
    schema.properties &&
    typeof schema.properties === "object" &&
    !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, unknown>)
      : {};
  const required = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((item): item is string => typeof item === "string")
      : [],
  );
  return Object.fromEntries(
    Object.entries(properties)
      .slice(0, 80)
      .map(([key, value]) => {
        const converted = valueSchema(value);
        return [
          key,
          required.has(key) ? { ...converted, required: true } : converted,
        ];
      }),
  ) as ParameterSchemaSpec;
}

function dynamicTools(): DynamicTool[] {
  const raw = process.env.STEPLUME_TOOL_DEFS;
  if (!raw) return [];
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) throw Error("连接器工具清单无效");
  return value
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item),
    )
    .slice(0, 80)
    .map((item) => {
      const name = safeText(item.name, 64);
      if (!/^[a-z][a-z0-9_]{2,63}$/.test(name))
        throw Error("连接器工具名称无效");
      const inputSchema =
        item.inputSchema && typeof item.inputSchema === "object"
          ? (item.inputSchema as Record<string, unknown>)
          : { type: "object", properties: {} };
      return {
        name,
        description: safeText(item.description, 4000) || "连接器工具",
        inputSchema,
      };
    });
}

export function apply(ctx: Context) {
  forwardAssistantText(ctx);
  const allowed: unknown = JSON.parse(process.env.STEPLUME_TOOLS ?? "[]");
  if (!Array.isArray(allowed) || !allowed.every((name) => typeof name === "string"))
    throw Error("助手工具授权无效");
  const names = new Set(allowed);
  const staticTools = catalog.filter((t) => names.has(t.name));
  const connectorTools = dynamicTools().filter((t) => names.has(t.name));
  const allNames = [
    ...new Set([
      ...staticTools.map((tool) => tool.name),
      ...connectorTools.map((tool) => tool.name),
    ]),
  ];
  for (const tool of staticTools) {
    const optional = "optionalFields" in tool ? tool.optionalFields ?? [] : [];
    const parameters: ParameterSchemaSpec = Object.fromEntries([
      ...tool.fields.map((f) => [f, { type: "string", required: true }]),
      ...optional.map((f) => [f, { type: "string" }]),
    ]);
    ctx.tools.register(
      defineTool({
        name: tool.name,
        description:
          tool.name === "load_skill" && process.env.STEPLUME_SKILL_CATALOG
            ? tool.description + "\n" + process.env.STEPLUME_SKILL_CATALOG
            : tool.description,
        parameters,
        output: {
          schema: { type: "string" },
          render: (_args, v) => [{ type: "text", text: v }],
        },
        async execute(args, exec) {
          return await callBridge(tool.name, args, exec);
        },
      }),
    );
  }
  for (const tool of connectorTools) {
    ctx.tools.register(
      defineTool({
        name: tool.name,
        description: tool.description,
        parameters: parameterSchema(tool.inputSchema),
        output: {
          schema: { type: "string" },
          render: (_args, v) => [{ type: "text", text: v }],
        },
        async execute(args, exec) {
          return await callBridge(tool.name, args, exec);
        },
      }),
    );
  }
  ctx.on("agent/created", ({ agent }): undefined => {
    const root = process.env.STEPLUME_TEAM_ROOT;
    if (!root) {
      agent.ctx.tools.restrict({ allow: allNames });
      return;
    }
    const isLead = agent.id === root;
    const known = new Set(agent.ctx.tools.definitions().map(tool => tool.name));
    const allowed = isLead ? [...allNames, ...leadTools]
      : [...allNames.filter(name => memberReadTools.includes(name)), ...memberTools];
    agent.ctx.tools.restrict({ allow: allowed.filter(name => known.has(name)) });
  });
}

function callBridge(name: string, args: unknown, exec: { callId: string; signal: AbortSignal; agent?: { id: string } }) {
  return new Promise<string>((resolve, reject) => {
    const socket = connect(process.env.STEPLUME_PIPE!);
    let data = "";
    const abort = () => socket.destroy(Error("工具已取消"));
    exec.signal.addEventListener("abort", abort, { once: true });
    socket.setTimeout(130000, () => socket.destroy(Error("工具超时")));
    socket.on("connect", () =>
      socket.write(
        JSON.stringify({
          key: process.env.STEPLUME_PIPE_KEY,
          id: exec.callId,
          session: exec.agent?.id,
          name,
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
}
