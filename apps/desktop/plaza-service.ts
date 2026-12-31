import { createHash } from "node:crypto";
import type { PlazaApi, PlazaReference, PlazaSource } from "../../packages/contracts/plaza";
import type { KnowledgeSourceAccess } from "../../packages/agent-engine";

type Request = <T>(path: string, options?: RequestInit) => Promise<T>;
type BinaryRequest = (path: string) => Promise<{ bytes: Uint8Array; type: string }>;

function numeric(id: number) {
  if (!Number.isSafeInteger(id) || id < 1) throw Error("无效的广场编号");
  return String(id);
}

function fileId(id: string) {
  if (typeof id !== "string" || !/^[a-z0-9_-]{1,32}$/i.test(id)) throw Error("文件编号无效");
  return id;
}

function filePath(id: number, file: string) {
  return "/" + numeric(id) + "/files/" + fileId(file);
}

function pageNumber(page: number) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000) throw Error("页码无效");
  return String(page);
}

function body(method: string, value?: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" },
    body: value === undefined ? undefined : JSON.stringify(value) };
}

export function createPlazaService(options: {
  request: Request;
  binary: BinaryRequest;
  owner: () => string | undefined;
  endpoint: () => string | undefined;
  saveFile: (filename: string, load: () => Promise<Uint8Array>) => Promise<boolean>;
  selectFile: () => Promise<{ filename: string; bytes: Uint8Array<ArrayBuffer> } | undefined>;
  copy: (text: string) => void;
}): PlazaApi & { prepare(refs: string[], signal?: AbortSignal): Promise<KnowledgeSourceAccess> } {
  const apiPath = "/desktop-plaza";
  const request: Request = (path, init) => options.request(apiPath + path, init);
  return {
    list(mode, q, page, authorId, category, sort) {
      if (!["all", "course", "experience", "following", "favorites", "mine"].includes(mode))
        throw Error("无效的广场分类");
      const params = new URLSearchParams({ mode, q: q.trim().slice(0, 100), page: pageNumber(page) });
      if (authorId) params.set("author_id", numeric(authorId));
      if (category) params.set("category", category);
      if (sort && sort !== "latest") params.set("sort", sort);
      return request("?" + params);
    },
    detail: (id) => request("/" + numeric(id)),
    files: (id, page) => request("/" + numeric(id) + "/files?page=" + pageNumber(page)),
    preview: (id, file) => request(filePath(id, file) + "/preview"),
    media: (id, file) => options.binary(apiPath + filePath(id, file) + "/source?preview_media=true"),
    source: (id, file) => options.binary(apiPath + filePath(id, file) + "/source"),
    download: (id, file, filename) => options.saveFile(filename, async () =>
      (await options.binary(apiPath + filePath(id, file) + "/source")).bytes),
    follow: (author, following) => request("/authors/" + numeric(author) + "/follow", body(following ? "PUT" : "DELETE")),
    favorite: (id) => request("/" + numeric(id) + "/favorite", body("POST")),
    candidates: (q, page) => request("/publishable?" + new URLSearchParams({ q: q.trim().slice(0, 100), page: pageNumber(page) })),
    publish: (id, publication) => request("/" + numeric(id) + "/publication", body("PUT", publication)),
    unpublish: (id) => request("/" + numeric(id) + "/publication", body("DELETE")),
    async upload(id) {
      const target = "/knowledge/" + numeric(id) + "/documents";
      const owner = options.owner();
      if (!owner) throw Error("请先登录 Steplume 账号");
      const file = await options.selectFile();
      if (!file) return false;
      if (owner !== options.owner()) throw Error("Steplume 账号已变化，请重新选择文件");
      const form = new FormData();
      form.append("files", new Blob([file.bytes]), file.filename);
      const result = await options.request<{ tasks: unknown[]; skipped: { reason: string }[] }>(target,
        { method: "POST", body: form, signal: AbortSignal.timeout(90_000) });
      if (!result.tasks.length) throw Error(result.skipped?.[0]?.reason ?? "未能登记该文件");
      return true;
    },
    replace: (id, prior, fresh) => request(filePath(id, prior) + "/replace", body("POST", { replacement_id: fileId(fresh) })),
    reference: (id, file) => request("/" + numeric(id) + "/references", body("POST", { task_id: file ? fileId(file) : null })),
    async copyLink(id) {
      const endpoint = options.endpoint();
      if (!endpoint) throw Error("请先登录 Steplume 账号");
      options.copy(endpoint.replace(/\/api\/v1$/, "") + "/knowledge/" + numeric(id));
    },
    async prepare(refs, signal) {
      const owner = options.owner();
      if (!owner) throw Error("请先登录 Steplume 账号，以读取引用的知识广场资料");
      if (!Array.isArray(refs) || refs.length < 1 || refs.length > 8 ||
          refs.some((ref) => typeof ref !== "string" || ref.length < 20 || ref.length > 1600))
        throw Error("知识广场引用无效");
      const unique = [...new Set(refs)];
      const metadata = await request<Omit<PlazaReference, "ref">[]>("/references/validate", { ...body("POST", { refs: unique }), signal });
      if (metadata.length !== unique.length || owner !== options.owner()) throw Error("Steplume 账号或引用已变化，请重新提交任务");
      const documents: PlazaSource[] = metadata.map((item, index) => ({ ...item, id: "plaza-" + (index + 1) }));
      return {
        owner, documents,
        selectionKey: createHash("sha256").update(JSON.stringify(unique)).digest("hex"),
        async read(id, signal) {
          if (owner !== options.owner()) throw Error("Steplume 账号已变化，请重新运行任务");
          const index = documents.findIndex((item) => item.id === id);
          if (index < 0) throw Error("本轮未授权此知识广场资料");
          return request("/references/read", { ...body("POST", { ref: unique[index] }), signal });
        },
      };
    },
  };
}
