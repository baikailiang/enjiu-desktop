import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { lstat, realpath, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { LearnedMemoryState, MemoryEntry, Settings } from "../../packages/contracts";
import { providerSettings } from "../../packages/model-providers";
import { usageObject } from "../../packages/agent-engine/usage-events";
import type { ModelUsage } from "../../packages/agent-engine/usage-store";
import { containWindowsProcessTree } from "../../packages/agent-engine/windows-job";
import type { LongMemoryService, MemoryContext, RecallSection } from "../../packages/agent-engine/memory";

type Status = LearnedMemoryState["status"];
type Endpoint = { port: number; token: string };
type Model = { baseURL: string; key: string; model: string; provider: string };
type Scope = { team_id: string; user_id: string; agent_id: string };
type Guard = { suppressed: string[] };
type Atom = { id: string; content: string; created_at?: string; updated_at?: string };
type Profile = { content?: string; updated_at?: string };
type Scenario = { path: string; summary?: string; updated_at?: string };
type Conversation = { id: string; content: string; role: string; timestamp?: string };

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const fingerprint = (value: string) => digest(value.normalize("NFKC").replace(/\s+/g, "").toLowerCase());
const noGuard: Guard = { suppressed: [] };
const maxText = 8192;
const MEMORY_PAGE_SIZE = 10;
const scopeKey = ({ team_id, agent_id }: Scope) => team_id + "/" + agent_id;

function extractionModel(settings: Settings): Model | undefined {
  const defaults: Record<string, string> = {
    "deepseek-official": "https://api.deepseek.com/v1",
    openai: "https://api.openai.com/v1",
    openrouter: "https://openrouter.ai/api/v1",
    moonshotai: "https://api.moonshot.cn/v1",
    xai: "https://api.x.ai/v1",
  };
  const id = settings.provider || "deepseek-official";
  const connection = providerSettings(settings);
  if ((!Object.hasOwn(defaults, id) && id !== "custom") || !connection.apiKey || !settings.model.trim()) return;
  try {
    const url = new URL(connection.baseURL || defaults[id]);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
        url.username || url.password || url.search || url.hash) return;
    return { baseURL: url.href.replace(/\/+$/, ""), key: connection.apiKey, model: settings.model.trim(), provider: id };
  } catch { return; }
}

async function freePort() {
  const server = createServer();
  return await new Promise<number>((resolvePort, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(error => error || !address || typeof address === "string"
        ? reject(error ?? Error("无法选择记忆服务端口"))
        : resolvePort(address.port));
    });
  });
}

function entry(row: Atom, source: string): MemoryEntry {
  return { id: row.id, text: row.content, createdAt: (row.updated_at || row.created_at || "").slice(0, 10), source };
}

export class MemoryCoreRuntime implements LongMemoryService {
  private endpoint?: Endpoint;
  private process?: ChildProcess;
  private boot?: Promise<void>;
  private cancel?: AbortController;
  private configKey = "";
  private retryAt = 0;
  private status: Status = "off";
  private clearing = false;
  private disposed = false;
  private contextEpoch = 0;
  private revision = 0;
  private pendingCaptures = new Set<string>();
  private submittedCaptures = new Set<string>();
  private guards: Record<string, Guard> = {};
  private readonly root: string;

  constructor(private readonly options: {
    appData: string;
    runtime: string;
    executable: string;
    enabled: () => boolean;
    owner: () => string;
    settings: () => Settings;
    usageOwner?: () => string;
    onUsage?: (entry: ModelUsage) => void;
  }) {
    this.root = join(options.appData, "memorycore");
    try {
      const saved = JSON.parse(readFileSync(join(this.root, "desktop-guards.json"), "utf8")) as Record<string, { suppressed?: unknown }>;
      this.guards = Object.fromEntries(Object.entries(saved).filter(([, guard]) =>
        guard && Array.isArray(guard.suppressed) && guard.suppressed.every(hash => typeof hash === "string"),
      ).map(([key, guard]) => [key, { suppressed: guard.suppressed as string[] }]));
    } catch {}
  }

  context(projectId?: string): MemoryContext {
    return { owner: digest(this.options.owner()), projectId, epoch: this.contextEpoch, startedAt: Date.now() };
  }

  private scope(context: MemoryContext, projectId = context.projectId): Scope {
    return {
      team_id: "desktop-" + context.owner,
      user_id: "owner",
      agent_id: projectId ? "project-" + digest(projectId) : "personal",
    };
  }

  private current(context: MemoryContext) {
    return context.epoch === this.contextEpoch && context.owner === digest(this.options.owner());
  }

  configure() {
    if (this.clearing || this.disposed) return;
    if (!this.options.enabled()) {
      if (this.configKey) this.contextEpoch++;
      this.configKey = "";
      this.status = "off";
      this.stop();
      return;
    }
    if (!existsSync(join(this.options.runtime, "src", "gateway", "server.ts"))) {
      this.status = "unavailable";
      return;
    }
    let model: Model | undefined;
    try { model = extractionModel(this.options.settings()); } catch {}
    if (!model) {
      this.status = "model";
      this.stop();
      return;
    }
    const owner = this.context().owner;
    const key = digest(JSON.stringify([model, owner]));
    if (key !== this.configKey) {
      this.stop();
      this.configKey = key;
      this.retryAt = 0;
    }
    if (this.endpoint || this.boot || this.process || Date.now() < this.retryAt) return;
    const cancel = new AbortController();
    this.cancel = cancel;
    this.status = "starting";
    this.boot = this.start(model, owner, this.options.usageOwner?.() ?? "", cancel.signal).catch(() => {
      if (this.cancel !== cancel) return;
      this.status = "unavailable";
      this.stop();
      this.retryAt = Date.now() + 20_000;
    }).finally(() => {
      if (this.cancel === cancel) this.boot = undefined;
    });
  }

  private async start(model: Model, owner: string, usageOwner: string, signal: AbortSignal) {
    const port = await freePort();
    signal.throwIfAborted();
    const endpoint = { port, token: randomBytes(32).toString("hex") };
    mkdirSync(this.root, { recursive: true });
    const systemEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ALLUSERSPROFILE|PROGRAMFILES|PROCESSOR_ARCHITECTURE|HTTP_PROXY|HTTPS_PROXY|NO_PROXY)$/i.test(name),
    ));
    const child = spawn(this.options.executable, ["--import", "tsx", "src/gateway/server.ts"], {
      cwd: this.options.runtime,
      windowsHide: true,
      stdio: this.options.onUsage ? ["ignore", "ignore", "ignore", "ipc"] : "ignore",
      env: {
        ...systemEnv,
        ELECTRON_RUN_AS_NODE: "1",
        NODE_OPTIONS: "",
        NODE_PATH: "",
        TDAI_GATEWAY_CONFIG: join(this.options.runtime, "tdai-gateway.standalone.yaml"),
        TDAI_GATEWAY_HOST: "127.0.0.1",
        TDAI_GATEWAY_PORT: String(port),
        TDAI_GATEWAY_API_KEY: endpoint.token,
        TDAI_DATA_DIR: join(this.root, owner),
        TDAI_LLM_PROVIDER: "openai",
        TDAI_LLM_BASE_URL: model.baseURL,
        TDAI_LLM_API_KEY: model.key,
        TDAI_LLM_MODEL: model.model,
        TDAI_LLM_TIMEOUT_MS: "45000",
        STORE_MODE: "sqlite",
        STATE_BACKEND: "local",
        V3_STRICT_ISOLATION: "true",
      },
    });
    this.process = child;
    child.on("message", message => {
      const event = usageObject(message);
      if (event.type !== "steplume.memory.usage" || this.disposed) return;
      this.options.onUsage?.({ owner: usageOwner, source: "memory", provider: model.provider,
        model: typeof event.model === "string" ? event.model.slice(0, 300) : model.model, usage: event.usage,
        outcome: event.outcome === "failed" ? "failed" : "completed" });
    });
    let releaseJob: (() => void) | undefined;
    child.on("error", () => {});
    child.once("close", () => {
      releaseJob?.();
      if (this.process !== child) return;
      this.process = undefined;
      this.endpoint = undefined;
      if (!signal.aborted) {
        this.status = "unavailable";
        this.retryAt = Date.now() + 20_000;
      } else this.configure();
    });
    if (process.platform === "win32" && child.pid) {
      try { releaseJob = containWindowsProcessTree(child.pid); } catch {}
    }
    for (let attempt = 0; attempt < 180; attempt++) {
      signal.throwIfAborted();
      if (this.process !== child || !child.pid || child.exitCode !== null) throw Error("记忆服务未启动");
      try {
        const timing = AbortSignal.any([signal, AbortSignal.timeout(1000)]);
        const health = await fetch("http://127.0.0.1:" + port + "/health", { signal: timing, redirect: "error" });
        const result = await health.json() as { stores?: { ftsAvailable?: boolean } };
        if (health.ok && result.stores?.ftsAvailable) {
          await this.request(endpoint, "atomic/count", { team_id: "desktop-status", user_id: "owner", agent_id: "status" }, timing);
          signal.throwIfAborted();
          this.endpoint = endpoint;
          this.status = "ready";
          return;
        }
      } catch {}
      await delay(1000, undefined, { signal });
    }
    throw Error("记忆服务启动超时");
  }

  private stop() {
    this.cancel?.abort();
    this.cancel = undefined;
    this.boot = undefined;
    this.endpoint = undefined;
    const child = this.process;
    this.process = undefined;
    child?.kill();
  }

  dispose() {
    this.disposed = true;
    this.stop();
  }

  private async request<T>(endpoint: Endpoint, path: string, body: Record<string, unknown>, signal = AbortSignal.timeout(3000)): Promise<T> {
    const response = await fetch("http://127.0.0.1:" + endpoint.port + "/v3/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + endpoint.token, "x-tdai-service-id": "default" },
      body: JSON.stringify(body),
      signal,
      redirect: "error",
    });
    if (!response.ok) throw Error("记忆服务操作未完成");
    const parsed = await response.json() as { code: number; data: T };
    if (parsed.code !== 0) throw Error("记忆服务操作未完成");
    return parsed.data;
  }

  remember(context: MemoryContext, run: string, session: string, user: string, assistant: string) {
    if (!this.current(context) || !this.options.enabled() || this.submittedCaptures.has(run) ||
        this.pendingCaptures.has(run) || this.pendingCaptures.size >= 32) return;
    this.pendingCaptures.add(run);
    this.configure();
    void (async () => {
      await this.boot;
      const endpoint = this.endpoint;
      if (!endpoint || !this.current(context) || !this.options.enabled()) return;
      this.submittedCaptures.add(run);
      if (this.submittedCaptures.size > 1024) this.submittedCaptures.delete(this.submittedCaptures.values().next().value!);
      await this.request(endpoint, "conversation/add", {
        ...this.scope(context), session_id: digest(context.owner + "/" + session),
        messages: [
          { role: "user", content: user.slice(0, maxText), timestamp: new Date(context.startedAt).toISOString() },
          { role: "assistant", content: assistant.slice(0, maxText) },
        ],
      }, AbortSignal.timeout(20_000));
    })().catch(() => {
      // The server assigns its own IDs. A lost response must not replay the same turn.
    }).finally(() => this.pendingCaptures.delete(run));
  }

  private guard(scope: Scope) { return this.guards[scopeKey(scope)] ?? noGuard; }

  private visible(scope: Scope, records: Atom[]) {
    const hidden = this.guard(scope).suppressed;
    return records.filter(record => !hidden.includes(fingerprint(record.content)));
  }

  async recall(context: MemoryContext, query: string, taskSignal: AbortSignal): Promise<RecallSection[]> {
    this.configure();
    const endpoint = this.endpoint;
    if (!endpoint || !this.current(context)) return [];
    const revision = this.revision;
    const signal = AbortSignal.any([taskSignal, AbortSignal.timeout(500)]);
    const scopes = [this.scope(context, ""), ...(context.projectId ? [this.scope(context)] : [])];
    const matches = await Promise.all(scopes.map(async (scope, index) => {
      const [search, persona, listing] = await Promise.all([
        this.request<{ items: Atom[] }>(endpoint, "atomic/search", { ...scope, query: query.slice(0, 2048), limit: 5 }, signal).catch(() => ({ items: [] })),
        this.request<Profile>(endpoint, "core/read", scope, signal).catch(() => undefined),
        this.request<{ entries: Scenario[] }>(endpoint, "scenario/ls", scope, signal).catch(() => undefined),
      ]);
      const atoms = this.visible(scope, search.items);
      const name = index === 0 ? "个人记忆" : "当前项目记忆";
      const newest = atoms.reduce((value, item) => Math.max(value, Date.parse(item.updated_at || item.created_at || "") || 0), 0);
      const fresh = (profile?: Profile) => profile?.content && (Date.parse(profile.updated_at || "") || 0) >= newest;
      const lines = atoms.slice(0, 3).map(item => item.content.slice(0, 155));
      if (fresh(persona)) lines.push("长期背景：" + persona!.content!.slice(0, 300));
      const terms = [...new Set([...new Intl.Segmenter("zh", { granularity: "word" }).segment(query.slice(0, 2048))]
        .filter(token => token.isWordLike && token.segment.length > 1)
        .map(token => token.segment.toLowerCase()))];
      const scenes = (listing?.entries ?? [])
        .filter(item => item.path.endsWith(".md"))
        .map(item => ({ item, score: terms.filter(term => (item.path + " " + (item.summary || "")).toLowerCase().includes(term)).length }))
        .sort((a, b) => b.score - a.score || (b.item.updated_at || "").localeCompare(a.item.updated_at || ""));
      const continuation = index > 0 && /继续|接着|上次|接续|沿用|\b(?:resume|continue)\b/i.test(query);
      const relevant = scenes[0];
      if (relevant && (relevant.score > 0 || continuation) && !signal.aborted) {
        const scene = await this.request<Profile>(endpoint, "scenario/read", { ...scope, path: relevant.item.path }, signal).catch(() => undefined);
        if (fresh(scene)) lines.push("相关场景：" + scene!.content!.slice(0, 420));
      }
      return { title: name, lines };
    }));
    return revision === this.revision && endpoint === this.endpoint && this.current(context) ? matches : [];
  }

  async list(projectId?: string, page = 0): Promise<LearnedMemoryState> {
    this.configure();
    const endpoint = this.endpoint;
    const context = this.context(projectId);
    if (!endpoint) return { status: this.status, items: [] };
    const scope = this.scope(context);
    const pageIndex = Number.isSafeInteger(page) && page > 0 ? page : 0;
    const [rows, profile, index] = await Promise.all([
      this.request<{ items: Atom[]; total?: number }>(endpoint, "atomic/query", {
        ...scope, limit: MEMORY_PAGE_SIZE, offset: pageIndex * MEMORY_PAGE_SIZE,
      }),
      this.request<Profile>(endpoint, "core/read", scope).catch(() => undefined),
      this.request<{ entries: Scenario[] }>(endpoint, "scenario/ls", scope).catch(() => undefined),
    ]);
    if (!this.current(context) || endpoint !== this.endpoint) return { status: this.status, items: [] };
    const items = this.visible(scope, rows.items).map(row => entry(row, "自动提取"));
    return {
      status: "ready",
      items,
      total: typeof rows.total === "number" ? rows.total : items.length,
      page: pageIndex,
      pageSize: MEMORY_PAGE_SIZE,
      persona: profile?.content?.slice(0, 3000),
      scenes: index?.entries.filter(item => item.path.endsWith(".md")).slice(0, 15),
    };
  }

  async sources(projectId?: string): Promise<MemoryEntry[]> {
    this.configure();
    const endpoint = this.endpoint;
    if (!endpoint) return [];
    const context = this.context(projectId);
    const scope = this.scope(context);
    const result = await this.request<{ messages: Conversation[] }>(endpoint, "conversation/query", { ...scope, limit: 12 });
    if (!this.current(context) || endpoint !== this.endpoint) return [];
    return result.messages.map(row => entry({ ...row, created_at: row.timestamp }, row.role === "user" ? "用户消息" : "助手回复"));
  }

  async change(projectId: string | undefined, id: string, value?: string) {
    this.configure();
    const endpoint = this.endpoint;
    if (!endpoint) throw Error("记忆服务尚未就绪");
    const context = this.context(projectId);
    const scope = this.scope(context);
    const result = await this.request<{ items: Atom[] }>(endpoint, "atomic/query", { ...scope, limit: 100 });
    const atom = result.items.find(item => item.id === id);
    if (!atom || !this.current(context) || endpoint !== this.endpoint) throw Error("这条记忆已不存在");
    const text = value?.trim();
    if (value !== undefined && (!text || text.length > 8192)) throw Error("请输入 1 至 8192 字的记忆");
    const guard = this.guard(scope);
    const updated = {
      ...this.guards,
      [scopeKey(scope)]: {
        suppressed: text === atom.content ? guard.suppressed : [...new Set([...guard.suppressed, fingerprint(atom.content)])],
      },
    };
    this.saveGuards(updated);
    this.guards = updated;
    this.revision++;
    if (text) await this.request(endpoint, "atomic/update", { ...scope, id, content: text });
    else await this.request(endpoint, "atomic/delete", { ...scope, ids: [id] });
  }

  private saveGuards(guards: Record<string, Guard>) {
    const file = join(this.root, "desktop-guards.json");
    const temp = file + "." + randomUUID() + ".tmp";
    writeFileSync(temp, JSON.stringify(guards));
    renameSync(temp, file);
  }

  async clear() {
    if (this.clearing) throw Error("正在清空自动记忆");
    this.clearing = true;
    this.contextEpoch++;
    this.revision++;
    const owner = this.context().owner;
    const child = this.process;
    const stopped = child ? new Promise<void>(resolveExit => child.once("close", () => resolveExit())) : undefined;
    this.stop();
    try {
      if (stopped) {
        const exited = await Promise.race([stopped.then(() => true), delay(5000).then(() => false)]);
        if (!exited) throw Error("记忆服务未能关闭，暂时无法清空");
      }
      const ownerRoot = join(this.root, owner);
      if (existsSync(ownerRoot)) {
        const parent = await realpath(this.options.appData);
        const expected = resolve(parent, "memorycore", owner);
        if ((await lstat(this.root)).isSymbolicLink() || (await lstat(ownerRoot)).isSymbolicLink() ||
            relative(expected, await realpath(ownerRoot)) || relative(parent, dirname(dirname(expected))) ||
            relative(resolve(parent, "memorycore"), dirname(expected))) throw Error("记忆存储位置无法核验");
        await rm(expected, { recursive: true, force: true });
      }
      const prefix = "desktop-" + owner + "/";
      this.guards = Object.fromEntries(Object.entries(this.guards).filter(([key]) => !key.startsWith(prefix)));
      if (existsSync(this.root)) this.saveGuards(this.guards);
      this.retryAt = 0;
    } finally {
      this.clearing = false;
      this.configure();
    }
  }
}
