import type { Settings, Base } from "../contracts";
export function endpoint(origin: string) {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw Error("企业 API 地址无效，请到“连接设置”检查企业 API 根地址。");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error("企业 API 地址需使用 HTTPS，请到“连接设置”检查企业 API 根地址。");
  return url.href.replace(/\/$/, "");
}
async function get(settings: Settings, path: string, signal?: AbortSignal) {
  if (!settings.token) throw Error("企业连接尚未配置，请先在“连接设置”中填写企业访问令牌。");
  const response = await fetch(endpoint(settings.enterprise) + path, {
    redirect: "error",
    headers: { Authorization: "Bearer " + settings.token },
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw Error(
      "企业知识库暂时无法访问（HTTP " +
        response.status +
        "），请检查企业连接和知识库权限后重试。",
    );
  return response.json();
}
export async function listBases(
  s: Settings,
  signal?: AbortSignal,
): Promise<Base[]> {
  const rows: Base[] = [];
  for (let page = 1; page <= 100; page++) {
    const body = await get(s, "/knowledge?page_size=100&page=" + page, signal);
    if (!Array.isArray(body.items)) throw Error("企业知识库返回内容异常，请稍后重试。");
    for (const row of body.items)
      rows.push({ id: String(row.id), name: String(row.name) });
    if (body.items.length < 100 || rows.length >= body.total) break;
  }
  return rows;
}
export async function search(
  s: Settings,
  bases: string[],
  q: string,
  signal: AbortSignal,
) {
  if (!bases.length) throw Error("未选择知识库");
  const data = await get(
    s,
    "/desktop-plaza/documents/search?limit=50&keyword=" +
      encodeURIComponent(q.slice(0, 100)),
    signal,
  );
  if (!Array.isArray(data.items)) throw Error("企业知识库检索结果异常，请稍后重试。");
  return (data.items as Record<string, unknown>[])
    .filter((r: Record<string, unknown>) => bases.includes(String(r.kb_id)))
    .slice(0, 8)
    .map((r: Record<string, unknown>) => ({
      base: String(r.kb_id),
      document: String(r.task_id),
      title: String(r.filename),
      snippet: String(r.snippet ?? "").slice(0, 2500),
      updated: String(r.updated_at ?? ""),
    }));
}
export interface RuleHit {
  base: string;
  document: string;
  title: string;
  index: number;
  section: string;
  snippet: string;
}
function segment(value: string) {
  if (!/^[\w-]{1,160}$/.test(value)) throw Error("知识库资料异常，请重新选择知识库后重试。");
  return encodeURIComponent(value);
}
function documentPath(base: string, doc: string) {
  return "/knowledge/" + segment(base) + "/import-tasks/" + segment(doc);
}
export async function findRules(
  s: Settings,
  bases: string[],
  query: string,
  abort: AbortSignal,
): Promise<RuleHit[]> {
  if (!bases.length || !query.trim() || query.length > 200)
    throw Error("请选择知识库并提供 1–200 字的关键词");
  const signal = AbortSignal.any([abort, AbortSignal.timeout(60000)]),
    hits: RuleHit[] = [];
  for (const base of new Set(bases)) {
    for (let page = 1; ; page++) {
      const docs = await get(
        s,
        "/knowledge/" +
          segment(base) +
          "/import-tasks?status=success&include_parent=false&page_size=100&page=" +
          page,
        signal,
      );
      if (!Array.isArray(docs.items)) throw Error("企业知识库文档列表异常，请稍后重试。");
      for (const doc of docs.items) {
        const document = String(doc.task_id),
          chunks = await get(
            s,
            documentPath(base, document) +
              "/chunks?enabled=true&page_size=8&keyword=" +
              encodeURIComponent(query.trim()),
            signal,
          );
        if (!Array.isArray(chunks.items)) throw Error("企业知识库规则内容异常，请稍后重试。");
        for (const chunk of chunks.items) {
          if (
            chunk.enabled === false ||
            !Number.isSafeInteger(chunk.chunk_index) ||
            typeof chunk.content !== "string"
          )
            continue;
          hits.push({
            base,
            document,
            title: String(doc.filename),
            index: chunk.chunk_index,
            section: String(chunk.section ?? ""),
            snippet: chunk.content.slice(0, 500),
          });
          if (hits.length === 8) return hits;
        }
      }
      if (
        !docs.items.length ||
        page * 100 >= docs.total ||
        docs.items.length < 100
      )
        break;
    }
  }
  return hits;
}
export async function originalRule(
  s: Settings,
  bases: string[],
  hit: RuleHit,
  signal: AbortSignal,
) {
  if (!bases.includes(hit.base)) throw Error("知识库检索结果异常，请重新检索。");
  const chunk = await get(
    s,
    documentPath(hit.base, hit.document) + "/chunks/by-index/" + hit.index,
    signal,
  );
  if (
    chunk.enabled !== true ||
    chunk.chunk_index !== hit.index ||
    typeof chunk.content !== "string" ||
    !chunk.content.trim()
  )
    throw Error("原文已失效，请重新检索");
  if (chunk.content.length > 30000) throw Error("规则原文过长，暂时无法展示。");
  return chunk.content as string;
}
