import { isPendingTask, type Entry, type Run, type TaskLiveTextCommit, type TaskLiveTextUpdate } from "../../packages/contracts";

export type StreamHandoffLive = {
  session: string;
  text: string;
  turn?: number;
  step?: number;
};

export type StreamHandoffPending = {
  session: string;
  runId: string;
  entry: Entry;
};

export type StreamHandoffState = {
  live: Record<string, StreamHandoffLive>;
  pending: StreamHandoffPending[];
};

export const emptyStreamHandoffState: StreamHandoffState = { live: {}, pending: [] };

export const handoffEventKey = (runId: string, seq: number) => runId + ":" + seq;

function validateCommitted(update: TaskLiveTextUpdate): TaskLiveTextCommit | undefined {
  const entry = update.committed;
  if (!entry || typeof entry !== "object") return undefined;
  if (entry.type !== "message.delta" && entry.type !== "message.progress") return undefined;
  if (entry.run !== update.runId) return undefined;
  if (!Number.isSafeInteger(entry.seq) || entry.seq <= 0) return undefined;
  if (typeof entry.text !== "string") return undefined;
  return {
    seq: entry.seq,
    run: entry.run,
    type: entry.type,
    text: entry.text,
    ref: typeof entry.ref === "string" ? entry.ref : "",
    ...(typeof entry.at === "number" ? { at: entry.at } : {}),
  };
}

function isOlderStep(update: TaskLiveTextUpdate, current: StreamHandoffLive) {
  if (current.turn === undefined || current.step === undefined) return false;
  if (typeof update.turn !== "number" || typeof update.step !== "number") return false;
  return update.turn < current.turn || (update.turn === current.turn && update.step < current.step);
}

export function applyLiveTextUpdate(
  state: StreamHandoffState,
  update: TaskLiveTextUpdate,
  knownEventKeys?: ReadonlySet<string>,
): StreamHandoffState {
  const session = typeof update.session === "string" ? update.session : "";
  const runId = typeof update.runId === "string" ? update.runId : "";
  if (!session || !runId) return state;
  const existing = state.live[runId];
  if (existing && existing.session !== session) return state;

  const committed = validateCommitted(update);
  if (committed) {
    let live = state.live;
    const currentNewer = existing && existing.turn !== undefined && existing.step !== undefined &&
      typeof update.turn === "number" && typeof update.step === "number" &&
      (existing.turn > update.turn || (existing.turn === update.turn && existing.step > update.step));
    if (existing && !currentNewer) {
      live = { ...state.live };
      if (typeof update.turn === "number" && typeof update.step === "number")
        live[runId] = { session, text: "", turn: update.turn, step: update.step };
      else delete live[runId];
    }
    const key = handoffEventKey(runId, committed.seq);
    const duplicated = knownEventKeys?.has(key) ||
      state.pending.some((item) => item.session === session && item.runId === runId && item.entry.seq === committed.seq);
    if (duplicated) return live === state.live ? state : { ...state, live };
    const pending = [...state.pending, { session, runId, entry: committed }]
      .sort((a, b) => a.entry.seq - b.entry.seq);
    return { ...state, live, pending };
  }

  if (existing && isOlderStep(update, existing)) return state;
  if (update.text) {
    const next: StreamHandoffLive = {
      session,
      text: update.text,
      ...(typeof update.turn === "number" ? { turn: update.turn } : {}),
      ...(typeof update.step === "number" ? { step: update.step } : {}),
    };
    if (existing && existing.session === session && existing.text === next.text &&
        existing.turn === next.turn && existing.step === next.step) return state;
    return { ...state, live: { ...state.live, [runId]: next } };
  }

  if (!existing) return state;
  const live = { ...state.live };
  if (typeof update.turn === "number" && typeof update.step === "number")
    live[runId] = { session, text: "", turn: update.turn, step: update.step };
  else delete live[runId];
  return { ...state, live };
}

export function reconcileStreamHandoff(
  state: StreamHandoffState,
  events: readonly Entry[],
  runs: readonly Run[],
): StreamHandoffState {
  if (!state.pending.length && !Object.keys(state.live).length) return state;
  const confirmed = new Set(events.map((entry) => handoffEventKey(entry.run, entry.seq)));
  const statusByRun = new Map(runs.map((run) => [run.id, run.status]));
  const pending = state.pending.filter((item) => {
    if (confirmed.has(handoffEventKey(item.runId, item.entry.seq))) return false;
    const status = statusByRun.get(item.runId);
    if (status !== undefined && !isPendingTask(status)) return false;
    return true;
  });
  const live: Record<string, StreamHandoffLive> = {};
  for (const [runId, value] of Object.entries(state.live)) {
    const status = statusByRun.get(runId);
    if (status !== undefined && !isPendingTask(status)) continue;
    live[runId] = value;
  }
  if (pending.length === state.pending.length && Object.keys(live).length === Object.keys(state.live).length) return state;
  return { live, pending };
}

export function applyHandoffToRun(run: Run, state: StreamHandoffState): Run {
  const live = state.live[run.id];
  const liveMatches = Boolean(live && live.session === run.session);
  const hasPending = state.pending.some((item) => item.runId === run.id && item.session === run.session);
  if (!liveMatches && !hasPending) return run;
  if (!isPendingTask(run.status)) {
    return run.liveText === undefined ? run : { ...run, liveText: undefined };
  }
  const liveText = liveMatches ? live.text || undefined : undefined;
  return run.liveText === liveText ? run : { ...run, liveText };
}

export function mergePendingEvents(
  events: readonly Entry[],
  pending: readonly StreamHandoffPending[],
  runId: string,
  session?: string,
): Entry[] {
  const extra = pending.filter((item) =>
    item.runId === runId &&
    (!session || item.session === session) &&
    !events.some((entry) => entry.seq === item.entry.seq)
  ).map((item) => item.entry);
  if (!extra.length) return events as Entry[];
  return [...events, ...extra].sort((a, b) => a.seq - b.seq);
}
