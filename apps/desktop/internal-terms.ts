/** 内部工具 ID → 面向用户的业务描述。只用于展示替换，不改动事件数据与回放。 */
const toolLabels: Record<string, string> = {
  list_materials: "查看资料",
  search_materials: "查找资料",
  read_excel: "读取表格",
  read_text: "读取文件",
  transform_table: "处理表格",
  convert_files: "文件转换",
  create_report: "生成报告",
  create_word_report: "生成 Word 报告",
  create_pdf_report: "生成 PDF 文件",
  create_pptx_report: "生成演示文稿",
  edit_artifact: "修改成果",
  inspect_artifact: "查看成果",
  read_expert_resource: "读取专家资料",
  read_expert_prompt: "读取专家设定",
  find_skills: "查找技能",
  load_skill: "加载工作方法",
  read_skill_resource: "读取技能资料",
  run_skill_action: "执行脚本",
  skill_manage: "维护技能",
  ask_trial_question: "向你确认",
  preview_file_operations: "查看文件操作计划",
  apply_file_operations: "执行文件操作",
  undo_file_operations: "撤销文件操作",
  draft_schedule: "起草定时计划",
  search_work: "查找历史成果",
  open_work_reference: "引用历史成果",
  task_file: "文件操作",
  task_command: "终端命令",
  web_fetch: "打开网页",
};

const toolNames = new RegExp(
  "\\b(?:" + Object.keys(toolLabels).sort((a, b) => b.length - a.length).join("|") + ")\\b",
  "g",
);

// 小写字母开头、含连字符字段的标识（脚本动作编号等），只用于能力核对等结构化文案。
const identifierTokens = /\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g;

// 正文里只处理紧跟“技能/动作/编号”字样的标识，避免误伤文件名、链接与 UUID。
const adjacentIdentifier = /((?:随包)?技能|脚本动作|动作|编号)\s*[「"“'`]?[a-z][a-z0-9]*(?:[-_][a-z0-9]+)+[」"”'`]?/g;
// “技能：名称（action-id）”这类括号注记。
const parenthesizedIdentifier = /((?:随包)?技能|脚本动作|动作|编号)([^（）()\n]{0,24})[（(][a-z][a-z0-9]*(?:[-_][a-z0-9]+)+[）)]/g;
// “classify-delivery 动作”这类编号在前的写法。
const identifierBeforeAction = /[a-z][a-z0-9]*(?:[-_][a-z0-9]+)+\s*(?=(?:脚本)?动作)/g;
// 专家/技能/市场条目的内部编号（前缀 + 8 位十六进制）。
const recordIdentifiers: Array<[RegExp, string]> = [
  [/\bskill-[a-f0-9]{8}\b/g, "该技能"],
  [/\bexpert-[a-f0-9]{8}\b/g, "该专家"],
  [/\bmarket-[a-f0-9]{8}\b/g, "该专家"],
];

export function businessToolText(text: string) {
  return text.replace(toolNames, name => toolLabels[name] ?? name);
}

export function businessProseText(text: string) {
  return replaceBusinessProse(text).replace(/ {2,}/g, " ");
}

function replaceBusinessProse(text: string) {
  let next = replaceBusinessTerms(text)
    .replace(parenthesizedIdentifier, (_match, label: string, name: string) => label + name)
    .replace(adjacentIdentifier, (_match, label: string) => label)
    .replace(identifierBeforeAction, "");
  for (const [pattern, label] of recordIdentifiers) next = next.replace(pattern, label);
  return next;
}

function replaceBusinessTerms(text: string) {
  return businessToolText(text);
}

function inlineProtectedRanges(line: string) {
  const ranges: Array<[number, number]> = [];
  let index = 0;
  while (index < line.length) {
    if (line[index] === "`") {
      let count = 1;
      while (line[index + count] === "`") count++;
      const delimiter = line.slice(index, index + count);
      const end = line.indexOf(delimiter, index + count);
      if (end >= 0) {
        ranges.push([index, end + count]);
        index = end + count;
        continue;
      }
      index += count;
      continue;
    }
    if (line[index] === "]" && line[index + 1] === "(") {
      let end = index + 2;
      while (end < line.length && line[end] !== ")") end++;
      if (end < line.length) {
        ranges.push([index, end + 1]);
        index = end + 1;
        continue;
      }
    }
    if (line.startsWith("http://", index) || line.startsWith("https://", index)) {
      let end = index;
      while (end < line.length && !/[\s<>)]/.test(line[end])) end++;
      ranges.push([index, end]);
      index = end;
      continue;
    }
    if (line[index] === "<" && /^<https?:\/\//i.test(line.slice(index))) {
      const end = line.indexOf(">", index + 1);
      if (end >= 0) {
        ranges.push([index, end + 1]);
        index = end + 1;
        continue;
      }
    }
    index++;
  }
  return ranges;
}

function replaceMarkdownLine(line: string) {
  if (/^[ \t]{0,3}\[[^\]]+\]:/.test(line)) return line;
  const ranges = inlineProtectedRanges(line);
  if (!ranges.length) {
    return replaceBusinessProse(line);
  }
  let output = "";
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) output += replaceBusinessProse(line.slice(cursor, start));
    output += line.slice(start, end);
    cursor = end;
  }
  if (cursor < line.length) output += replaceBusinessProse(line.slice(cursor));
  return output;
}

/** Markdown 版正文只替换业务术语，保留缩进、换行、连续空格以及代码/链接目标。 */
export function businessMarkdownText(text: string) {
  const parts = text.split(/(\r?\n)/);
  const output: string[] = [];
  let fence: string | undefined;
  for (let index = 0; index < parts.length; index++) {
    const line = parts[index];
    if (index % 2 === 1) {
      output.push(line);
      continue;
    }
    const marker = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      output.push(line);
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker;
      output.push(line);
      continue;
    }
    output.push(replaceMarkdownLine(line));
  }
  return output.join("");
}

export function businessScopeText(text: string) {
  return businessToolText(text).replace(identifierTokens, "脚本动作");
}
