import type { TaskReferenceCandidate, TaskReferenceChoices } from "../../packages/contracts/task-references";

type Intent = {
  when: "latest" | "earlier";
  target: "any" | "reply" | "file" | "table" | "document";
};

const commandStart = "(?:^|[，,。；;！？!?\\n])\\s*(?:(?:请|麻烦|帮我|给我|再)\\s*)*";
const action = "(?:改|做|转|整理|处理|生成|写|重写|重做|复用|继续|优化|修改|调整|分析|翻译|更新|提取|总结|导出|来|参考|沿用)";
const object = "(?:报告|文档|模板|表格|文件|产物|成果|结果|答复|回答|回复)";
const latest = "(?:(?:刚才|刚刚)(?:的)?(?:这个|那个|这一份|那一份|这份|那份)?|这个|那个|这份|那份|这一份|那一份)";
const earlier = "(?:上次|上一次|上一轮|上回|之前)(?:的)?(?:这个|那个|这一份|那一份|这份|那份)?";
const referUsing = "(?:按(?:照)?|照(?:着)?|沿用|参考|参照|复用|用)";

const mention = (time: string) => new RegExp(
  `${commandStart}(?:(?:把|将|拿)\\s*${time}\\s*(${object})?\\s*(?:再)?${action}` +
  `|${referUsing}\\s*${time}\\s*(${object}|格式|排版|结构|样式)?\\s*(?:来|继续|做|生成|处理|改|重做|写|[,，。；;！？!?]|$)` +
  `|${time}\\s*(${object})?\\s*(?:再)?${action})`,
);
const earlierMention = mention(earlier);
const latestMention = mention(latest);

export function taskReferenceIntent(message: string): Intent | undefined {
  const text = message.replace(/[\t \u3000]+/g, " ");
  const prior = earlierMention.exec(text);
  const match = prior ?? latestMention.exec(text);
  if (!match) return;
  const noun = match[1] ?? match[2] ?? match[3];
  const target = noun === "表格" ? "table"
    : noun && /答复|回答|回复/.test(noun) ? "reply"
    : noun && /报告|文档|模板/.test(noun) ? "document"
    : noun && /文件|产物|成果/.test(noun) ? "file" : "any";
  const distal = !/刚才|刚刚/.test(match[0]) && /那个|那份|那一份/.test(match[0]);
  return { when: prior || distal ? "earlier" : "latest", target };
}

function matches(candidate: TaskReferenceCandidate, target: Intent["target"]) {
  if (target === "any") return true;
  if (target === "reply") return candidate.kind === "reply";
  if (candidate.kind !== "artifact") return false;
  if (target === "table") return /^(xlsx|csv)$/.test(candidate.format ?? "") || /表格|电子表/.test(candidate.title);
  if (target === "document") return /^(docx|md|pdf|txt)$/.test(candidate.format ?? "") || /报告|文档|模板/.test(candidate.title);
  return true;
}

export function taskReferenceSuggestion(choices: TaskReferenceChoices, intent: Intent | undefined, sessionId?: string) {
  if (!intent) return { choices: choices.candidates };
  const matching = choices.candidates.filter(candidate => matches(candidate, intent.target));
  if (!sessionId) return { choices: matching.length ? matching : choices.candidates };

  const near = matching.filter(candidate => candidate.sessionId === sessionId &&
    (intent.when === "earlier" || candidate.runId === choices.latestRunId));
  const eligible = intent.target === "reply" ? near : near.filter(candidate => candidate.kind === "artifact");
  const auto = eligible.length === 1 && eligible[0].availability === "ready" ? eligible[0] : undefined;
  const shortlist = near.length ? near : matching.length ? matching : choices.candidates;
  return { choices: shortlist, auto };
}
