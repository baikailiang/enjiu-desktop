import type { SkillInfo, ConnectorInfo, TaskMode } from "../contracts";

export interface ExpertMeta {
  id: string;
  name: string;
  domain: string;
  description: string;
  version: string;
  skills: string[];
  connectors: string[];
  samples: string[];
  input: string;
  output: string;
  acceptance: string;
}

export const builtInExperts: ExpertMeta[] = [
  {
    id: "general",
    name: "通用助手",
    domain: "通用办公",
    description: "整理材料、回答问题、生成可导出的工作文稿。",
    version: "v1",
    skills: ["material-read", "knowledge-search", "markdown-report"],
    connectors: ["enterprise-knowledge"],
    samples: [
      "帮我整理这份工作说明，按背景、事项和待确认问题输出。",
      "基于已选资料生成一份分析报告，并列出依据。",
      "这份材料的关键结论和风险是什么？",
    ],
    input: "工作区资料、本轮问题或要求",
    output: "文字答复、Markdown 报告",
    acceptance: "结论可回到材料原文；缺少依据时标明待核实。",
  },
  {
    id: "research",
    name: "资料查询助手",
    domain: "资料研究",
    description: "只读查询材料和知识库，回答问题时列出依据。",
    version: "v1",
    skills: ["material-read", "knowledge-search"],
    connectors: ["enterprise-knowledge"],
    samples: [
      "这份材料的核心结论是什么？",
      "按知识库检索相关校本规定并列出出处。",
      "把这个问题对应的原文依据列出来。",
    ],
    input: "工作区资料、问题、可选企业知识库",
    output: "带引用的只读答复",
    acceptance: "每个结论标注来源；找不到依据时不补造。",
  },
  {
    id: "quote-review",
    name: "报价审核助手",
    domain: "采购与报价",
    description: "读取两份报价，检索校本采购规则，生成可导出的审核报告。",
    version: "v1",
    skills: ["excel-read", "rule-retrieval", "word-report"],
    connectors: ["enterprise-knowledge"],
    samples: [
      "对比这两份报价的金额、交期和币种，生成审核报告。",
      "引用采购规则原文，标出违反项和待核实项。",
      "核对两家供应商的报价差异并导出 Word。",
    ],
    input: "两份 .xlsx 报价、可选企业知识库",
    output: "Word 报价审核报告、计算表",
    acceptance: "金额、交期和规则原文可核对；缺证项单列。",
  },
  {
    id: "web",
    name: "网页助手",
    domain: "网页查询",
    description: "登录已授权网站，完成登录后的只读查询。",
    version: "v1",
    skills: ["web-browse", "web-login"],
    connectors: ["web-sites"],
    samples: [
      "登录公司供应商门户，查一下待审核报价有多少条。",
      "打开这个网址，读取登录后页面的关键信息。",
    ],
    input: "已授权网址、可选网页连接器",
    output: "带来源页面的只读查询结果",
    acceptance: "登录由本地凭据窗口完成；结果注明来源页面。",
  },
];

const skillRows = [
  {
    id: "material-read",
    name: "本地资料读取",
    category: "通用办公",
    description: "列出并读取工作区中的文本材料。",
    tools: ["list_materials", "read_text"],
    applicableTo: ["general", "research", "quote-review"],
  },
  {
    id: "excel-read",
    name: "表格读取与核对",
    category: "数据统计",
    description: "读取 XLSX 工作簿，保留工作表与单元格地址。",
    tools: ["list_materials", "read_text", "read_excel"],
    applicableTo: ["quote-review"],
  },
  {
    id: "knowledge-search",
    name: "企业知识检索",
    category: "资料研究",
    description: "在已选企业知识库中检索证据。",
    tools: ["knowledge_search"],
    applicableTo: ["general", "research"],
  },
  {
    id: "rule-retrieval",
    name: "规则原文检索",
    category: "采购与报价",
    description: "检索并再次读取采购规则原文，返回证据编号。",
    tools: ["search_rules", "read_rule"],
    applicableTo: ["quote-review"],
  },
  {
    id: "markdown-report",
    name: "Markdown 报告",
    category: "通用办公",
    description: "经用户批准后保存 Markdown 工作文稿。",
    tools: ["create_report"],
    applicableTo: ["general"],
  },
  {
    id: "word-report",
    name: "Word 报告",
    category: "通用办公",
    description: "经用户批准后生成可导出的 Word 审核报告。",
    tools: ["create_word_report"],
    applicableTo: ["quote-review"],
  },
  {
    id: "web-browse",
    name: "网页读取与点击",
    category: "网页查询",
    description: "读取授权页面并点击查询控件，不提交修改操作。",
    tools: ["web_open", "web_read", "web_click", "web_type"],
    applicableTo: ["web"],
  },
  {
    id: "web-login",
    name: "网页登录与人工接管",
    category: "网页查询",
    description: "通过本地凭据窗口登录，支持短信和扫码人工继续。",
    tools: ["web_login", "web_wait_for_user", "web_close"],
    applicableTo: ["web"],
  },
] as const;

export const skills: SkillInfo[] = skillRows.map((row) => ({
  ...row,
  tools: [...row.tools],
  applicableTo: [...row.applicableTo],
  installed: true,
}));

export const connectors: ConnectorInfo[] = [
  { id: "github", name: "GitHub", system: "GitHub", description: "读取本轮授权的 GitHub 资料",
    scope: "只读", kind: "oauth", bound: false, available: false },
  {
    id: "enterprise-knowledge",
    name: "企业知识库",
    system: "恩久知识库",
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

const fileTools = new Set(["list_materials", "read_text", "read_excel"]);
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
const reportTools = new Set(["create_report", "create_word_report"]);

export function skillById(id: string) {
  return skills.find((skill) => skill.id === id);
}

export function connectorById(id: string) {
  return connectors.find((connector) => connector.id === id);
}

export function defaultSkills(expertId: string) {
  return skills
    .filter((skill) => skill.applicableTo.includes(expertId))
    .map((skill) => skill.id);
}

export function skillsForExpert(
  expertId: string,
  expertTools: string[],
  custom = false,
) {
  return custom
    ? skills.filter((skill) =>
        skill.tools.some((tool) => expertTools.includes(tool)),
      )
    : skills.filter((skill) => skill.applicableTo.includes(expertId));
}

export function resolveTaskTools(options: {
  expertId: string;
  expertTools: string[];
  skills?: string[];
  connectors?: string[];
  bases: number;
  hasWorkspace: boolean;
  fileAccess: boolean;
  managedOutput?: boolean;
  mode: TaskMode;
  enterpriseAvailable: boolean;
  managedConnector?: boolean;
  managedTools?: string[];
  custom?: boolean;
  packageSkills?: Record<string, string[]>;
}): string[] {
  const expertTools = new Set([
    ...options.expertTools.filter((tool) => !tool.startsWith("github_") && tool !== "plaza_read_document"),
    ...(options.managedTools ?? []),
  ]);
  let allowed = new Set(expertTools);
  if (options.skills !== undefined && options.skills.length) {
    const selected = new Set<string>();
    let narrowed = false;
    for (const id of options.skills) {
      const skill = skillById(id);
      if (skill) {
        if (!options.custom && !skill.applicableTo.includes(options.expertId))
          throw Error("技能不适用于该专家：" + skill.name);
        const applicable = skill.tools.filter((tool) => expertTools.has(tool));
        if (!applicable.length)
          throw Error("技能与专家工具不匹配：" + skill.name);
        for (const tool of applicable) selected.add(tool);
        narrowed = true;
        continue;
      }
      const declared = options.packageSkills?.[id];
      if (!declared) throw Error("技能不存在：" + id);
      if (!declared.length) continue;
      const applicable = declared.filter((tool) => expertTools.has(tool));
      if (!applicable.length) throw Error("技能与专家工具不匹配：" + id);
      for (const tool of applicable) selected.add(tool);
      narrowed = true;
    }
    if (narrowed)
      allowed = new Set([...allowed].filter((tool) => selected.has(tool)));
  }
  if (options.connectors !== undefined) {
    for (const id of options.connectors) {
      const connector = connectorById(id);
      if (!connector) throw Error("连接器不存在：" + id);
      if (connector.kind === "oauth" && !options.managedConnector)
        throw Error("请重新选择已授权的 " + connector.name + " 连接器");
      if (id === "enterprise-knowledge" && !options.enterpriseAvailable)
        throw Error("企业知识库尚未连接，请先在连接设置中完成企业连接");
      if (id === "web-sites" && !options.expertTools.some((tool) => webTools.has(tool)))
        throw Error("该专家不使用网页连接器");
    }
    if (!options.connectors.includes("enterprise-knowledge"))
      for (const tool of knowledgeTools) allowed.delete(tool);
    if (!options.connectors.includes("web-sites"))
      for (const tool of webTools) allowed.delete(tool);
  }
  if (!options.bases) for (const tool of knowledgeTools) allowed.delete(tool);
  if (!options.hasWorkspace || !options.fileAccess)
    for (const tool of fileTools) allowed.delete(tool);
  if (options.mode === "ask" && !options.fileAccess && !options.managedOutput)
    for (const tool of reportTools) allowed.delete(tool);
  for (const tool of options.managedTools ?? []) allowed.add(tool);
  if (!allowed.size && options.mode === "do")
    throw Error("本次选择没有可执行工具");
  return [...allowed];
}

export function toolGroup(tool: string) {
  if (fileTools.has(tool)) return "files";
  if (knowledgeTools.has(tool)) return "knowledge";
  if (webTools.has(tool)) return "web";
  if (reportTools.has(tool)) return "report";
  return "other";
}