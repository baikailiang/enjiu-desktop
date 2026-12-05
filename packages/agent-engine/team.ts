import { teamEventTypes } from "../contracts/team";

export const leadTools = [
  "team_task_create", "team_task_list", "team_task_get", "team_task_update",
  "subagent", "send_message", "list_agents", "wait_agent", "interrupt_agent",
];
export const memberTools = ["team_task_list", "team_task_get", "team_task_update", "send_message"];
export const memberReadTools = ["list_materials", "read_text", "read_excel", "search_materials"];

export const teamInstructions = [
  "本轮由你担任 Team Lead。把可并行的分析与复核拆成共享任务，通过 team_task_create 建立任务板。",
  "使用 subagent 派工，给成员提供独立、完整的任务说明及任务编号。成员只读，不得生成项目文件。",
  "通过共享任务板和成员通信收集结果，用 wait_agent 等待仍在工作的成员。核对任务状态后由你统一生成产物和最终答复。",
  "继续已有 Team 会话时，先读取任务板，保留已完成的步骤和产物。只补做尚未完成的工作。",
].join("\n");

export function teamPlugins() {
  return [
    { id: "subagent-service", name: "@deepseek-ai/dsh-subagent", config: { maxDepth: 1, maxActiveSubagents: 2 } },
    { id: "subagent-spawn-in-process", name: "@deepseek-ai/dsh-subagent-spawn-in-process" },
    { id: "tool-subagent", name: "@deepseek-ai/dsh-tool-subagent", config: { provider: "spawn", toolName: "subagent", maxDepth: 1 } },
    { id: "tool-subagent-control", name: "@deepseek-ai/dsh-tool-subagent-control" },
    { id: "agent-team", name: "@deepseek-ai/dsh-agent-team", config: { defaultEnabled: true } },
    { id: "tool-agent-team", name: "@deepseek-ai/dsh-tool-agent-team" },
  ];
}

type TeamEvent = { type: string; data?: unknown };
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export function teamProgress(event: TeamEvent, session: string, root: string, names: Map<string, string>) {
  const data = record(event.data);
  if (event.type === "team/task" && session === root) {
    const task = record(data.task);
    if (typeof task.id !== "string" || typeof task.subject !== "string") return;
    const status = ({ pending: "待处理", in_progress: "进行中", completed: "已完成", deleted: "已移除" } as Record<string, string>)[String(task.status)] ?? "已更新";
    return { type: teamEventTypes[0], key: task.id, text: `${task.subject.slice(0, 180)} · ${status}` };
  }
  if (event.type === "subagent/catalog" && session === root && typeof data.childId === "string") {
    const label = typeof data.name === "string" ? data.name.slice(0, 48) : "成员 " + data.childId.slice(0, 8);
    names.set(data.childId, label);
    return { type: teamEventTypes[1], key: data.childId, text: `${label} · 执行中` };
  }
  if (session === root) return;
  if (event.type === "subagent/descriptor" || event.type === "turn/start" || event.type === "turn/end") {
    const name = names.get(session) ?? "成员 " + session.slice(0, 8);
    return { type: teamEventTypes[1], key: session, text: `${name} · ${event.type === "turn/end" ? "本轮结束" : "执行中"}` };
  }
}
