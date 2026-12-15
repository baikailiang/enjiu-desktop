type WordTemplateErrorCode = "template_not_found" | "template_file_missing" | "template_access_denied" |
  "template_invalid" | "template_empty" | "template_too_large" | "template_read_failed";

function templateLabel(name: string) {
  const file = name.split(/[\\/]/).at(-1)?.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 180);
  return file ? `「${file}」` : "Word 模板";
}

export class WordTemplateError extends Error {
  constructor(readonly code: WordTemplateErrorCode, readonly template: string) {
    const label = templateLabel(template);
    super({
      template_not_found: `本次任务中未找到可用的${label}。`,
      template_file_missing: `${label}已移动或删除，请重新提供模板。`,
      template_access_denied: `无法读取${label}，请检查该文件的访问权限。`,
      template_invalid: `${label}无法解析，请重新提供有效的 Word 文档。`,
      template_empty: `${label}没有可读取的正文，请使用包含正文的 Word 文档。`,
      template_too_large: `${label}超过模板的大小或正文长度限制，请缩减后重试。`,
      template_read_failed: `读取${label}时出错，请检查文件后重试。`,
    }[code]);
  }
}

export function wordTemplateReadError(template: string, error: unknown) {
  if (error instanceof WordTemplateError) return error;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return new WordTemplateError("template_file_missing", template);
  if (code === "EACCES" || code === "EPERM") return new WordTemplateError("template_access_denied", template);
  return new WordTemplateError("template_read_failed", template);
}

export type WordReportDelivery = { title: string; template?: string; state: "saved" | "failed" | "pending"; link?: string };

export function wordTemplateOutcome(issues: Iterable<WordTemplateError>, reports: WordReportDelivery[]) {
  const savedTemplates = new Set(reports.filter(report => report.state === "saved").map(report => report.template));
  const messages = [...new Set([...issues].filter(issue => !savedTemplates.has(issue.template)).map(issue => issue.message))];
  const deliveries = reports.map(({ title, template, state, link }) => {
    const layout = template === undefined ? "按默认排版" : `使用${templateLabel(template)}`;
    if (state === "saved") return `已${layout}生成 ${link ?? `「${title}」`}。`;
    return `「${title}」的报告内容已登记，${state === "failed" ? "Word 文件保存失败。" : "Word 文件尚未保存。"}`;
  });
  return [...messages, ...(deliveries.length ? deliveries : ["本轮未生成 Word 报告。"])].join("\n\n");
}
