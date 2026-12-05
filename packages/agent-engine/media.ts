import type { MediaEvidence, TaskMedia } from "../contracts/media";

function tokens(value: string) {
  const terms = value.normalize("NFKC").toLowerCase().match(/[a-z0-9]+|\p{Script=Han}+/gu) ?? [];
  return [...new Set(terms.flatMap(term => {
    if (!/^\p{Script=Han}+$/u.test(term)) return term.length > 1 ? [term] : [];
    return term.length === 1 ? [term] : Array.from({ length: term.length - 1 }, (_, index) => term.slice(index, index + 2));
  }))];
}

function seconds(value: unknown) {
  const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  const parts = text.split(":");
  if (parts.length > 3 || parts.some(part => !/^\d+(?:\.\d+)?$/.test(part))) return undefined;
  return parts.reduce((total, part) => total * 60 + Number(part), 0) * 1000;
}

export function mediaSearch(files: TaskMedia[], args: Record<string, unknown>) {
  const query = typeof args.query === "string" ? args.query.trim().slice(0, 240) : "";
  const terms = tokens(query);
  const start = seconds(args.start);
  const end = seconds(args.end);
  const page = Math.max(1, Math.min(1000, Math.trunc(Number(args.page) || 1)));
  const selected = typeof args.media === "string" && args.media ? files.filter(file => file.id === args.media) : files;
  if (!selected.length) throw Error("请使用本轮媒体附件标识");
  const hits = selected.map(file => (file.analysis?.evidence ?? []).flatMap((evidence, index) => {
    if (start !== undefined && (evidence.endMs === null || evidence.endMs < start)) return [];
    if (end !== undefined && (evidence.startMs === null || evidence.startMs > end)) return [];
    if (args.kind && args.kind !== evidence.kind) return [];
    const normalized = evidence.text.normalize("NFKC").toLowerCase();
    const score = terms.reduce((total, term) => total + Number(normalized.includes(term)), 0);
    if (terms.length && !score) return [];
    return [{
      id: file.id + "/" + (index + 1), name: file.name, kind: evidence.kind,
      startMs: evidence.startMs, endMs: evidence.endMs, speaker: evidence.speaker,
      excerpt: evidence.text.slice(0, 200), score,
    }];
  }).sort((a, b) => b.score - a.score));
  // Interleave files so a long transcript cannot use all result slots in a joint query.
  const combined = [];
  for (let index = 0, count = Math.max(...hits.map(items => items.length)); index < count; index++)
    for (const file of hits) if (file[index]) combined.push(file[index]);
  const pageSize = 10;
  return { hits: combined.slice((page - 1) * pageSize, page * pageSize),
    nextPage: combined.length > page * pageSize ? page + 1 : undefined };
}

export function mediaRead(files: TaskMedia[], id: unknown): MediaEvidence & { mediaId: string; name: string; id: string } {
  const match = typeof id === "string" ? /^([0-9a-f]{32})\/(\d+)$/.exec(id) : null;
  const file = match && files.find(file => file.id === match[1]);
  const item = file && file.analysis?.evidence[Number(match[2]) - 1];
  if (!file || !item || typeof id !== "string") throw Error("本轮媒体证据不存在，请先调用 media_search");
  return { ...item, mediaId: file.id, name: file.name, id };
}
