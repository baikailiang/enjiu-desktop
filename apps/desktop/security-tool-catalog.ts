import { catalog } from "../../packages/dsh-tools/catalog";
import {
  connectorToolRuleId, isConnectorToolIdentity,
  type ConnectorToolIdentity, type SecurityAuditEntry, type SecurityToolOption,
} from "../../packages/contracts/security";

type Group = SecurityToolOption["group"];
const display: Record<string, readonly [string, Group, string]> = {
  list_materials: ["浏览资料目录", "文件", "列出已授权目录中的文件"],
  search_materials: ["搜索任务资料", "文件", "在已授权的材料中查找关键词"],
  read_text: ["读取文档内容", "表格与文档", "读取文本、Word、PDF 或 CSV 的内容"],
  read_excel: ["读取 Excel", "表格与文档", "读取工作表和指定范围"],
  transform_table: ["处理表格", "表格与文档", "筛选、排序、合并或汇总表格数据"],
  create_report: ["生成 Markdown 报告", "表格与文档", "生成 Markdown 格式的任务成果"],
  create_word_report: ["生成 Word 报告", "表格与文档", "生成 Word 文档，可使用模板"],
  create_excel_report: ["生成 Excel", "表格与文档", "生成带有工作表的 Excel 文件"],
  create_csv_report: ["生成 CSV", "表格与文档", "将表格数据保存为 CSV 文件"],
  create_pdf_report: ["生成 PDF 报告", "表格与文档", "排版并保存 PDF 文档"],
  create_pptx_report: ["生成 PowerPoint", "表格与文档", "生成 PowerPoint 幻灯片"],
  inspect_artifact: ["读取成果结构", "表格与文档", "查看 Word 段落、Excel 单元格或 PowerPoint 幻灯片"],
  edit_artifact: ["修改已有成果", "表格与文档", "按位置修改文档并保存新版本"],
  task_file: ["操作本地文件", "文件", "列出、读取、写入或删除已授权文件"],
  preview_file_operations: ["预览批量文件操作", "文件", "核对建目录、改名、复制和移动的清单"],
  apply_file_operations: ["执行批量文件操作", "文件", "确认后执行已预览的文件变更"],
  undo_file_operations: ["撤销批量文件操作", "文件", "核对目标后恢复已完成的文件变更"],
  search_work: ["查找资料与历史成果", "文件", "按关键词、日期或类型查找已有资料"],
  open_work_reference: ["引用查找结果", "文件", "将已授权的历史成果或资料加入任务"],
  convert_files: ["转换文件", "文件", "处理 PDF 和图片，或从 Excel 导出 CSV"],
  draft_schedule: ["起草定时计划", "技能", "在对话中生成可编辑的定时草稿"],
  task_command: ["执行 PowerShell", "终端", "按任务权限运行 PowerShell 命令"],
  web_fetch: ["读取公开网页", "网页", "读取指定公开网址的页面文本"],
  web_open: ["打开网页", "网页", "启动或切换任务浏览器页面"],
  web_read: ["读取浏览器页面", "网页", "查看任务浏览器中的页面内容"],
  web_click: ["点击网页元素", "网页", "操作任务浏览器中的按钮或链接"],
  web_type: ["填写网页表单", "网页", "在已授权的网页中输入内容"],
  web_login: ["登录网页", "网页", "经确认后在任务浏览器中登录网站"],
  web_wait_for_user: ["等待用户操作网页", "网页", "暂停浏览器任务以便用户处理页面"],
  web_close: ["关闭任务浏览器", "网页", "结束本轮的浏览器会话"],
  find_skills: ["查找技能", "技能", "在可用技能目录中查询技能"],
  load_skill: ["加载技能", "技能", "读取已安装技能的操作说明"],
  read_skill_resource: ["读取技能资源", "技能", "读取技能包附带的参考材料"],
  run_skill_action: ["运行技能脚本", "技能", "执行已授权技能包中的脚本动作"],
  skill_manage: ["管理技能", "技能", "查看、创建或维护本地技能"],
  read_expert_resource: ["读取专家资源", "技能", "读取当前专家随包提供的参考材料"],
  read_expert_prompt: ["读取专家指令", "技能", "获取当前专家的完整工作说明"],
  expert_draft_get: ["读取能力草稿", "技能", "查看正在创建的专家或技能草稿"],
  expert_draft_question: ["核对创建要求", "技能", "向用户询问专家或技能的创建要求"],
  ask_trial_question: ["试运行补充信息", "技能", "暂停试运行并等待用户回答或添加资料"],
  expert_draft_patch: ["更新能力草稿", "技能", "保存专家或技能草稿的改动"],
  connector_reconnect: ["重新授权连接器", "连接器", "在任务中发起连接器重新授权"],
  knowledge_search: ["搜索企业知识库", "连接器", "在已连接的企业知识库查找资料"],
  search_rules: ["搜索知识库规则", "连接器", "搜索匹配的知识库规则"],
  read_rule: ["读取知识库规则", "连接器", "查看匹配规则的完整内容"],
  plaza_read_document: ["读取知识广场文档", "连接器", "读取当前账号授权引用的知识广场文档"],
  media_search: ["搜索媒体内容", "文件", "在已解析的图片、音频或视频中找证据"],
  media_read: ["读取媒体证据", "文件", "查看搜索所得的媒体证据与时间点"],
};

export const builtinSecurityTools = catalog.map(({ name: id, description }): SecurityToolOption => {
  const item = display[id];
  return { id, name: item?.[0] ?? id, group: item?.[1] ?? "文件", description: item?.[2] ?? description };
});

type AuditTool = Pick<SecurityAuditEntry, "tool" | "connectorSlug" | "connectorTool" | "target">;

export function auditToolIdentity(entry: AuditTool): ConnectorToolIdentity | undefined {
  const current = { connectorSlug: entry.connectorSlug, toolName: entry.connectorTool };
  if (isConnectorToolIdentity(current)) return current;
  // Early records used the exact connector and raw MCP name in the call approval target.
  if (!entry.tool.startsWith("connector_") || entry.tool === "connector_reconnect") return;
  const [connectorSlug, toolName, extra] = entry.target.split(" / ");
  const legacy = { connectorSlug, toolName };
  if (extra === undefined && isConnectorToolIdentity(legacy)) return legacy;
}

export function connectorSecurityTools(installed: Array<{
  slug: string; name: string; declared?: string[];
  discovered: Array<{ name: string; title?: string; description?: string }>;
}>, audits: AuditTool[]) {
  const options = new Map<string, SecurityToolOption>();
  const names = new Map(installed.map(item => [item.slug, item.name]));
  function add(identity: ConnectorToolIdentity, description?: string, alias?: string, title?: string) {
    const id = connectorToolRuleId(identity);
    const prior = options.get(id);
    const aliases = new Set([identity.toolName, ...(prior?.aliases ?? [])]);
    if (alias) aliases.add(alias);
    options.set(id, { id, name: title || prior?.name || identity.toolName, connector: identity, group: "连接器",
      connectorName: names.get(identity.connectorSlug) ?? identity.connectorSlug,
      description: description?.trim().slice(0, 320) || prior?.description || "连接器提供的 MCP 操作",
      aliases: [...aliases] });
  }
  for (const item of installed) {
    for (const toolName of item.declared ?? []) add({ connectorSlug: item.slug, toolName });
    for (const tool of item.discovered) add({ connectorSlug: item.slug, toolName: tool.name }, tool.description, undefined, tool.title);
  }
  for (const entry of audits) {
    const identity = auditToolIdentity(entry);
    if (identity) add(identity, undefined, entry.tool);
  }
  return [...options.values()];
}
