import type { Settings, UsageOutcome } from "../contracts";
import { activeProvider } from "../model-providers";

export function usageObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function tokenCounters(value: unknown) {
  const data = usageObject(value);
  const inputTokens = count(data.inputTokens);
  const outputTokens = count(data.outputTokens);
  const cacheRead = count(data.cacheReadTokens) ?? 0;
  const cacheWrite = count(data.cacheWriteTokens) ?? 0;
  const total = count(data.totalTokens);
  if (total === undefined && inputTokens === undefined && outputTokens === undefined && !cacheRead && !cacheWrite) return;
  const input = inputTokens ?? 0;
  const output = outputTokens ?? 0;
  const totalTokens = total ?? input + output + cacheRead + cacheWrite;
  const breakdown = inputTokens !== undefined && outputTokens !== undefined && totalTokens === input + output + cacheRead + cacheWrite;
  return { input, output, cacheRead, cacheWrite, totalTokens, breakdown };
}

/** OpenAI-compatible input includes cached input. The desktop counters keep these categories disjoint. */
export function compatibleTokenUsage(value: unknown) {
  const data = usageObject(value);
  const details = usageObject(data.prompt_tokens_details);
  const aggregate = count(data.prompt_tokens);
  const uncached = count(data.prompt_cache_miss_tokens);
  const cacheRead = count(data.prompt_cache_hit_tokens) ?? count(details.cached_tokens) ?? 0;
  const cacheWrite = count(details.cache_write_tokens) ?? 0;
  return {
    inputTokens: uncached ?? (aggregate === undefined ? undefined : Math.max(0, aggregate - cacheRead - cacheWrite)),
    outputTokens: count(data.completion_tokens),
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    totalTokens: count(data.total_tokens),
  };
}

function dshReportedUsage(usage: unknown) {
  // Some DSH providers return default zero counters when the upstream omits usage entirely.
  const counters = tokenCounters(usage);
  return counters && (counters.totalTokens || counters.input || counters.output || counters.cacheRead || counters.cacheWrite)
    ? usage : undefined;
}

/** DSH emits one durable settlement per attempt. Stream usage chunks are cumulative. */
export function dshModelUsage(event: unknown, fallback: { provider: string; model: string }) {
  const { type, seq, data: raw } = usageObject(event);
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return;
  const data = usageObject(raw);
  if (type === "compaction/summary") {
    if (!data.usage && data.llmStreamCall !== true) return;
    return {
      seq, compaction: true, usage: dshReportedUsage(data.usage), outcome: "completed" as const,
      provider: typeof data.provider === "string" ? data.provider : fallback.provider,
      model: typeof data.model === "string" ? data.model : fallback.model,
    };
  }
  if (type !== "assistant/message" && type !== "assistant/attempt") return;
  const source = usageObject(usageObject(data.message).source);
  if (type === "assistant/message" && source.kind !== "model") return;
  let usage = data.usage;
  let outcome: UsageOutcome = type === "assistant/attempt" ? "failed" : "completed";
  if (data.interrupted === true) outcome = "interrupted";
  else if (type === "assistant/attempt" && Array.isArray(data.stream)) outcome = "unknown";
  if (Array.isArray(data.stream)) {
    for (const record of data.stream) {
      const packed = usageObject(record);
      if (packed.type !== "chunk") continue;
      const chunk = usageObject(packed.chunk);
      if (chunk.type === "usage" && !data.usage) usage = chunk.usage;
      if (chunk.type === "finish") {
        const kind = usageObject(chunk.reason).kind;
        if (kind === "aborted") outcome = "interrupted";
        if (kind === "error") outcome = "failed";
      }
    }
  }
  return {
    seq, compaction: false, outcome, usage: dshReportedUsage(usage),
    provider: typeof source.provider === "string" ? source.provider : fallback.provider,
    model: typeof source.model === "string" ? source.model : fallback.model,
  };
}

export type UsageObserver = (value: NonNullable<ReturnType<typeof dshModelUsage>>, session: string) => void;

export function observeDshUsage(settings: Settings, session: string, observe: UsageObserver, team = false) {
  const route = { provider: activeProvider(settings), model: settings.model };
  return (notification: { method: string; params?: unknown }) => {
    if (notification.method !== "session.event") return;
    const { sessionId, event } = usageObject(notification.params);
    if (typeof sessionId !== "string" || (!team && sessionId !== session)) return;
    const measurement = dshModelUsage(event, route);
    if (measurement) observe(measurement, sessionId);
  };
}
