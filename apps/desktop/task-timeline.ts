import { isPendingTask, type Entry, type Run } from "../../packages/contracts";

type TurnItem = { kind: "progress" | "card"; event: Entry };

export const isLive = isPendingTask;

export function projectTurn(run: Run, events: readonly Entry[]) {
  const items: TurnItem[] = [];
  const closed = new Map<string, Entry>();
  const artifacts: Entry[] = [];
  for (const event of events) {
    if (event.type === "message.progress" || event.type === "message.delta") {
      if (event.text.trim()) items.push({ kind: "progress", event });
    } else if (event.type === "interaction.closed") {
      closed.set(event.ref, event);
    } else if (event.type === "artifact.created") {
      artifacts.push(event);
    } else if (event.type.startsWith("interaction.") || event.type === "expert.scope" ||
      event.type === "citation.added" || ["expert.enabled", "expert.discarded", "expert.scope-result"].includes(event.type) ||
      (event.type === "expert.answer" && !event.callId)) {
      items.push({ kind: "card", event });
    }
  }
  items.sort((a, b) => a.event.seq - b.event.seq);

  let final = run.status === "completed" && run.result.trim() ? run.result : "";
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
    const previous = timeline.at(-1);
    if (item.kind === "progress" && previous?.kind === "progress" &&
        item.event.text.trim() === previous.event.text.trim()) continue;
    timeline.push(item);
  }

  const live = isLive(run.status);
  const awaitingInput = live && timeline.some(({ kind, event }) =>
    kind === "card" && event.type.startsWith("interaction.") && !closed.has(event.ref));
  const liveStatus = !live ? "" : run.status === "cancelling" ? "正在停止任务…"
    : awaitingInput ? "" : run.status === "queued" ? "排队中，有空位后自动开始"
      : run.status === "preparing" ? "正在准备任务…" : run.status === "waiting" ? "等待你的操作…" : "任务正在执行…";

  return { timeline, artifacts, closed, final, liveStatus };
}
