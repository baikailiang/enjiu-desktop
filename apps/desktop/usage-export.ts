import type { UsageEntry } from "../../packages/contracts";

export const usageCsvHeader = "时间,服务商,模型,来源,状态,任务,输入 Token,输出 Token,缓存读 Token,缓存写 Token,总 Token,任务 ID,会话 ID\r\n";

function csvCell(value: string | number | null) {
  if (typeof value === "number") return String(value);
  const text = value ?? "";
  const safe = /^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function usageCsvRow(item: UsageEntry) {
  const tokens = item.breakdown ? [item.inputTokens, item.outputTokens, item.cacheRead, item.cacheWrite]
    : [null, null, null, null];
  return [new Date(item.at).toISOString(), item.provider, item.model, item.source, item.outcome, item.title,
    ...tokens, item.measured ? item.totalTokens : null, item.run, item.session].map(csvCell).join(",") + "\r\n";
}
