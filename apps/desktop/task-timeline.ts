import { isPendingTask, type Entry, type Run } from "../../packages/contracts";
import type { WorkSearchEvent } from "../../packages/agent-engine/work-tools";

type TurnItem = { kind: "progress" | "card" | "draft-check"; event: Entry };

export type DraftCheckAttempt = {
  started: Entry;
  scope?: Entry;
  testing?: Entry;
  tested?: Entry;
  saved?: Entry;
  outcome?: Entry;
};

function collectDraftChecks(events: readonly Entry[]) {
  const patchTool = "expert_draft_patch";
  const attempts: DraftCheckAttempt[] = [];
  const byCall = new Map<string, DraftCheckAttempt>();
  const folded = new Set<Entry>();
  let anchor: Entry | undefined;
  for (const event of events) {
    if (event.type === "tool.started" && event.text === patchTool) {
      const attempt = { started: event };
      attempts.push(attempt);
      if (event.callId) byCall.set(event.callId, attempt);
      anchor = event;
      continue;
    }
    const attemptEvent = ["expert.scope", "interaction.expert-scope", "expert.scope-result",
      "expert.actions-testing", "expert.actions-tested", "expert.draft-saved"].includes(event.type);
    const outcome = (event.type === "tool.finished" && event.text === patchTool) ||
      (event.type === "tool.failed" && event.text.startsWith(patchTool + " · "));
    if (!attemptEvent && !outcome) continue;
    // 旧版核对和样例事件没有 callId，按同回合尚未结束的草稿提交归属。
    const attempt = event.callId ? byCall.get(event.callId) : attempts.findLast(item => !item.outcome);
    if (!attempt) continue;
    anchor = event;
    if (event.type !== "interaction.expert-scope") folded.add(event);
    if (outcome) attempt.outcome = event;
    else if (event.type === "expert.scope" || event.type === "interaction.expert-scope") attempt.scope = event;
    else if (event.type === "expert.actions-testing") attempt.testing = event;
    else if (event.type === "expert.actions-tested") attempt.tested = event;
    else if (event.type === "expert.draft-saved") attempt.saved = event;
  }
  const lastSaved = attempts.reduce<DraftCheckAttempt | undefined>((latest, attempt) => {
    const savedAt = attempt.saved?.seq ?? (attempt.outcome?.type === "tool.finished" ? attempt.outcome.seq : 0);
    const latestSave = latest?.saved?.seq ?? latest?.outcome?.seq ?? 0;
    return savedAt > latestSave ? attempt : latest;
  }, undefined);
  return { attempts, lastSaved, folded, anchor };
}

export const isLive = isPendingTask;

/** 普通会话中需要移到输入框上方处理的交互类型。 */
export function dockableInteraction(type: string) {
  return type === "interaction.question" || type === "interaction.expert-options" ||
    type === "interaction.options" || type === "interaction.expert-scope" || type === "interaction.approval";
}

const draftConfirmationInstruction = new RegExp(
  "^(?:(?:如果|若)[^，,]{1,40}[，,]\\s*|(?:确认无误|检查无误|核对无误|没问题)后?[，,]?\\s*)?" +
  "(?:请|可以|可)?\\s*(?:(?:在(?:下方)?(?:输入框(?:中|里)?|对话(?:中|里)?|聊天(?:中|里)?))?\\s*(?:输入|回复|发送)|点击|选择)" +
  "\\s*(?:下方的?)?(?:确认安装(?:技能)?|确认启用(?:专家)?)(?:\\s*按钮)?" +
  "(?:[，,]?\\s*(?:然后|即可|以便|来|我(?:会|来|将|就会)|(?:应用|系统)会)?\\s*" +
  "(?:完成(?:注册|启用|安装)|正式(?:注册|启用|安装)|安装(?:该)?技能|启用(?:该)?专家))?" +
  "(?:[—–-]+\\s*(?:注册|安装|启用)前[^。！？!?]*)?[。！？!?]*$",
  "u",
);

// 兼容模型写入历史回复的旧确认指引。草稿内容和存储中的原文可以继续保留。
export function draftReplyText(text: string, run: Run) {
  if (run.trial || (!run.draftId && run.expertVersion !== "builder") || !/确认(?:安装|启用)/.test(text)) return text;
  let fence = "";
  return text.split("\n").map(line => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = "";
      return line;
    }
    if (fence) return line;
    const sentences = line.match(/[^。！？!?]*[。！？!?]+[*_`]*|[^。！？!?]+/gu) ?? [line];
    return sentences.filter(sentence => {
      const plain = sentence.replace(/^\s*(?:[-+*]\s+|\d+[.、]\s*|#{1,6}\s+)/, "")
        .replace(/[*_`「」『』"“”‘’']/g, "").trim();
      return !draftConfirmationInstruction.test(plain);
    }).join("");
  }).join("\n").trim();
}

function showWorkSearch(event: Entry) {
  try {
    const value = JSON.parse(event.text) as WorkSearchEvent | null;
    return value?.purpose !== "supporting" || value.total !== 0 || Boolean(value.error || value.hits?.length);
  } catch {
    return true;
  }
}

export function projectTurn(run: Run, events: readonly Entry[]) {
  const items: TurnItem[] = [];
  const closed = new Map<string, Entry>();
  const artifacts: Entry[] = [];
  const draft = collectDraftChecks(events);
  const confirmation = events.findLast(event => event.type === "expert.enabled");
  for (const event of events) {
    if (draft.folded.has(event)) continue;
    if (event.type === "message.progress" || event.type === "message.delta") {
      if (event.text.trim()) items.push({ kind: "progress", event });
    } else if (event.type === "interaction.closed") {
      closed.set(event.ref, event);
    } else if (event.type === "artifact.created") {
      artifacts.push(event);
    } else if (event.type === "work.search") {
      if (showWorkSearch(event)) items.push({ kind: "card", event });
    } else if (event.type.startsWith("interaction.") || event.type === "expert.scope" ||
      event.type === "citation.added" || ["schedule.draft", "file.batch-preview", "file.batch-result"].includes(event.type) || ["expert.discarded", "expert.scope-result", "expert.actions-tested"].includes(event.type) ||
      (event.type === "expert.answer" && !event.callId)) {
      items.push({ kind: "card", event });
    }
  }
  if (draft.anchor) items.push({ kind: "draft-check", event: draft.anchor });
  items.sort((a, b) => a.event.seq - b.event.seq);

  let final = run.status === "completed" && run.result.trim() ? run.result
    : events.findLast(event => event.type === "word.template-outcome")?.text ?? "";
  let finalEvent: Entry | undefined;
  if (run.status === "completed") {
    const lastText = items.findLast(item => item.kind === "progress")?.event;
    if (final) {
      if (lastText?.text.trim() === final.trim()) {
        if (lastText.type === "message.progress") final = "";
        else finalEvent = lastText;
      }
    } else {
      // Old runs can have their answer in the event only. Text followed by work is progress.
      if (lastText?.type === "message.delta" && !events.some(event => event.seq > lastText.seq &&
          (event.type === "tool.started" || event.type === "artifact.created" || event.type.startsWith("interaction.")))) {
        final = lastText.text;
        finalEvent = lastText;
      }
    }
  }

  const timeline: TurnItem[] = [];
  for (const item of items) {
    if (item.event === finalEvent || (finalEvent && item.event.type === "message.delta" &&
        item.event.text.trim() === final.trim())) continue;
    if (item.kind === "progress") {
      const text = draftReplyText(item.event.text, run);
      const previous = timeline.at(-1);
      if (!text || (previous?.kind === "progress" && text.trim() === previous.event.text.trim())) continue;
      timeline.push(text === item.event.text ? item : { ...item, event: { ...item.event, text } });
    } else timeline.push(item);
  }

  const live = isLive(run.status);
  const awaitingInput = live && timeline.some(({ kind, event }) =>
    kind === "card" && event.type.startsWith("interaction.") && !closed.has(event.ref));
  const phase = events.findLast(event => event.type === "runtime.phase");
  // 已回复但还在等并发名额：显示继续执行的等待状态，而不是重新排队。
  const resumeEvent = events.findLast(event =>
    event.type === "task.resume-waiting" || event.type === "task.resumed");
  const waitingSlot = resumeEvent?.type === "task.resume-waiting";
  const tool = phase && events.findLast(event => event.seq > phase.seq && ["tool.started", "tool.finished", "tool.failed"].includes(event.type));
  const runningMessage = phase?.text || (tool?.type === "tool.started"
    ? (/^create_(?:[a-z]+_)?report$/.test(tool.text) ? "正在生成报告…" : "正在执行工具…")
    : "任务正在执行…");
  const liveStatus = !live ? "" : run.status === "cancelling" ? "正在停止任务…"
    : awaitingInput ? "" : run.status === "queued"
      ? (waitingSlot ? "已收到回复，等待继续执行" : "排队中，有空位后自动开始")
      : run.status === "preparing" ? "正在准备任务…" : run.status === "waiting" ? "等待你的操作…"
        : draft.anchor ? "" : runningMessage;

  return { timeline, artifacts, closed, final: draftReplyText(final, run), confirmation, liveStatus, awaitingInput,
    draftChecks: draft.attempts, lastSavedDraftCheck: draft.lastSaved };
}
