import type { ConnectorInfo, TaskMode } from "../contracts";
import { catalog, workToolCatalog } from "../dsh-tools/catalog";

export const connectors: ConnectorInfo[] = [
  {
    id: "enterprise-knowledge",
    name: "企业知识库",
    system: "Steplume 知识库",
    description: "按登录用户检索发布至知识广场的成功导入文档。",
    scope: "只读 · 当前账号可见范围",
    kind: "enterprise",
    bound: false,
    available: false,
  },
  {
    id: "web-sites",
    name: "授权网页",
    system: "浏览器会话",
    description: "在任务中打开并登录用户确认的网站，仅做只读查询。",
    scope: "按任务授权 · 不跨任务保存",
    kind: "web",
    bound: false,
    available: true,
  },
];

const fileTools = new Set([
  "list_materials",
  "read_text",
  "read_excel",
  "search_materials",
  "transform_table",
]);
const knowledgeTools = new Set([
  "knowledge_search",
  "search_rules",
  "read_rule",
]);
const webTools = new Set([
  "web_open",
  "web_read",
  "web_click",
  "web_type",
  "web_login",
  "web_wait_for_user",
  "web_close",
]);
const reportTools = new Set([
  "create_report",
  "create_word_report",
  "create_excel_report",
  "create_csv_report",
  "create_pdf_report",
  "create_pptx_report",
]);
const nonGlobalTools = new Set([
  ...workToolCatalog.map(tool => tool.name),
  "task_command",
  "task_file",
  "expert_draft_get",
  "expert_draft_question",
  "ask_trial_question",
  "expert_draft_patch",
  "plaza_read_document",
  "media_search",
  "media_read",
  "load_skill",
  "find_skills",
  "read_skill_resource",
  "run_skill_action",
  "read_expert_resource",
  "read_expert_prompt",
  "skill_manage",
  "connector_reconnect",
]);
export const globalToolNames = catalog
  .map((tool) => tool.name)
  .filter((name) => !nonGlobalTools.has(name));

export function connectorById(id: string) {
  return connectors.find((connector) => connector.id === id);
}

export function resolveTaskTools(options: {
  expertId?: string;
  expertTools?: string[];
  skills?: string[];
  connectors?: string[];
  bases: number;
  hasWorkspace: boolean;
  fileAccess: boolean;
  managedOutput?: boolean;
  mode: TaskMode;
  enterpriseAvailable: boolean;
  browserAccess?: boolean;
  managedTools?: string[];
  custom?: boolean;
  packageSkills?: Record<string, string[]>;
}): string[] {
  const managedTools = new Set(options.managedTools ?? []);
  const base = new Set([...globalToolNames, ...managedTools]);
  let allowed = new Set(base);
  const selectedConnectors = options.connectors ?? [];
  for (const id of selectedConnectors) {
    const connector = connectorById(id);
    if (!connector) throw Error("连接器不存在：" + id);
    if (id === "enterprise-knowledge" && !options.enterpriseAvailable)
      throw Error("企业知识库尚未连接，请先在连接设置中完成企业连接");
    if (id === "web-sites" && !globalToolNames.some((tool) => webTools.has(tool)))
      throw Error("当前环境没有网页工具");
  }
  if (!selectedConnectors.includes("enterprise-knowledge"))
    for (const tool of knowledgeTools) allowed.delete(tool);
  if (!selectedConnectors.includes("web-sites")) {
    for (const tool of webTools)
      if (!options.browserAccess || tool === "web_type") allowed.delete(tool);
  }
  if (!options.bases) for (const tool of knowledgeTools) allowed.delete(tool);
  if (!options.hasWorkspace || !options.fileAccess)
    for (const tool of fileTools) allowed.delete(tool);
  if (options.mode === "ask" && !options.fileAccess && !options.managedOutput)
    for (const tool of reportTools) allowed.delete(tool);
  for (const tool of managedTools) allowed.add(tool);
  if (!allowed.size && options.mode === "do")
    throw Error("本次选择没有可执行工具");
  return [...allowed];
}

export function toolGroup(tool: string) {
  if (fileTools.has(tool) || /^(?:preview_file_operations|apply_file_operations|undo_file_operations|open_work_reference|convert_files)$/.test(tool)) return "files";
  if (knowledgeTools.has(tool)) return "knowledge";
  if (webTools.has(tool)) return "web";
  if (reportTools.has(tool) || tool === "inspect_artifact" || tool === "edit_artifact") return "report";
  return "other";
}
