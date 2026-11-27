import definitions from "./agents.json";
import { catalog } from "../dsh-tools/catalog";
export interface AgentSpec {
  id: string;
  name: string;
  prompt: string;
  tools: string[];
  limits: { timeoutSeconds: number; maxToolCalls: number };
}
const registry = new Map<string, AgentSpec>();
for (const spec of definitions) {
  if (
    !/^[a-z][a-z0-9-]*$/.test(spec.id) ||
    registry.has(spec.id) ||
    !spec.name.trim() ||
    !spec.prompt.trim() ||
    !spec.tools.length ||
    spec.tools.some((n) => !catalog.some((t) => t.name === n)) ||
    Object.values(spec.limits).some((v) => !Number.isSafeInteger(v) || v <= 0)
  )
    throw Error("助手配置无效 " + spec.id);
  registry.set(spec.id, spec);
}
export const summaries = definitions.map(({ id, name, tools }) => ({
  id,
  name,
  tools,
}));
export function agent(id: string) {
  const spec = registry.get(id);
  if (!spec) throw Error("助手不存在：" + id);
  return spec;
}
export function allowedTools(spec: AgentSpec, hasBases: boolean) {
  return spec.tools.filter(
    (n) =>
      hasBases ||
      !["knowledge_search", "search_rules", "read_rule"].includes(n),
  );
}
