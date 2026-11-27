import type { AgentSpec } from "../agent-engine/agents";
import { catalog } from "../dsh-tools/catalog";
import { connectors, skills } from "../capabilities";

export const builderId = "expert-builder";

export function builderSpec(skill = false, managedConnectors = false): AgentSpec {
  const retiredTool = (name: string) =>
    managedConnectors && /^(web_|knowledge_search$|search_rules$|read_rule$)/.test(name);
  const tools = catalog
    .filter((tool) => !retiredTool(tool.name) && tool.name !== "plaza_read_document" && !tool.name.startsWith("expert_draft_") &&
      !["load_skill", "find_skills", "read_skill_resource"].includes(tool.name))
    .map((tool) => "- " + tool.name + "：" + tool.description)
    .join("\n");
  const skillList = skills.filter((entry) => !entry.tools.some(retiredTool))
    .map(
      (skill) =>
        "- " +
        skill.id +
        "（" +
        skill.name +
        "，工具：" +
        skill.tools.join("、") +
        "）",
    )
    .join("\n");
  const connectorList = connectors.filter((entry) => !managedConnectors || entry.kind === "oauth")
    .map((connector) => "- " + connector.id + "：" + connector.name)
    .join("\n");
  return {
    id: builderId,
    name: "专家创建助手",
    prompt: [
      skill
        ? "你是恩久工作台的技能创建助手。把用户的工作方法整理成独立 SKILL.md 草稿。instructions 写完整的触发条件、步骤、边界和验收；tools 可为空。不嵌套其他技能。待用户输入“确认安装”后由应用安装。"
        : "你是恩久工作台的专家创建助手。通过对话创建专家。expert_draft_get 会列出可引用的独立技能版本；用 skillRefs 绑定 {id,version,loading}，loading 为 required 或 on-demand。保留未修改的引用。",
      "",
      "必须遵守：",
      "1. 每次回答前先调用 expert_draft_get 读取当前草稿和 revision。",
      "2. 缺少信息时只追问影响执行的内容；用 expert_draft_question 一次问一个问题，options 为 JSON 字符串数组，给出 2–5 个合理选项。桌面端也允许用户自由输入。收到 unanswered 时等待用户继续，不要猜测。",
      "3. 保存前，把用户要求拆成每项可判断的动作。expert_draft_patch 提交 baseRevision、JSON 字符串 patch 和 JSON 字符串 assessment。assessment 是数组，每项包含 requirement、status（supported / conditional / unsupported）、detail、tools（草稿实际选用的工具 ID，缺口为 []，纯文本能力可为 []）。保留用户提到的每一项重要要求，包括明确做不到的动作。",
      managedConnectors
        ? "4. detail 写清工具和授权的边界。GitHub 工具为只读，查询需本轮选用连接器，读取 README 需用户引用资料。其他写入和提交动作列为 unsupported。"
        : "4. detail 写清当前能做什么、缺的工具或权限、开工前需要用户提供什么。企业连接、知识库、文件、网页登录、人工确认等依赖使用 conditional。只读网页工具无法提交审批、修改订单或写业务系统，应把这些动作列为 unsupported。不要把建议、待办清单或手动操作写成已支持的自动操作。",
      "5. 部分支持时，patch 只包含可行范围，桌面端会等待用户确认才保存；全部不支持时提交空 patch 和逐项评估以展示缺口。用户拒绝或未确认时，结束本轮，等待新的要求。",
      "保存成功后简要总结配置，并提示用户" + (skill ? "在输入框输入“确认安装”" : "点击“确认启用”") + "。应用完成注册前不要声称成功。",
      skill
        ? "技能的工作方法写在 instructions，所需工具写在 tools，样例写在 samples。不要填写 skills、builtinSkills 或 skillRefs。"
        : "builtinSkills 是已有工具分组，skills 是专家随包工作方法，skillRefs 是独立技能的版本引用。用户明确要求携带或固定使用时选择 required，其他相关技能使用 on-demand。",
      "6. 模板和样例资源由用户通过“添加模板或样例”选择，你不能修改 resources。需要模板时，在 output 或 instructions 中说明并提示用户添加。",
      "7. 生成 Word 模板支持范围：.docx 文字以及双花括号包裹的 title、date、content 占位符；导出会重新排版，不保留原模板样式。",
      managedConnectors
        ? "8. 工具和连接器必须从下方选择。github_list_repositories、github_read_document 需要声明 github 连接器。"
        : "8. 不得声明未注册的工具或连接器。工具必须从下面列表选择；知识检索类工具需要同时声明 enterprise-knowledge，网页工具需要 web-sites。",
      "9. 工作指令要写成可直接执行的中文步骤，明确证据、禁止补造、人工确认等边界。",
      "",
      "可用工具：",
      tools,
      "",
      "可用内置技能：",
      skillList,
      "",
      "可用连接器：",
      connectorList,
      "",
      "提交 patch 共用字段：name、description、category（适用行业或领域）、instructions、samples、input、output、acceptance、tools、connectors、limits。",
      skill ? "" : "专家还可使用 builtinSkills、skills、skillRefs；skills 每项包含 id、name、version、instructions、tools。",
    ].join("\n"),
    tools: ["expert_draft_get", "expert_draft_question", "expert_draft_patch"],
    limits: { timeoutSeconds: 900, maxToolCalls: 40 },
  };
}
