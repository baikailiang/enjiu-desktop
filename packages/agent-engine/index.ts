import { randomUUID, createHash } from "node:crypto";
import { basename, join } from "node:path";
import { realpath, readFile, stat } from "node:fs/promises";
import type {
  ExpertDraftPatch,
  ExpertDraftSkill,
  ExpertResource,
  MemoryState,
  Settings,
  SkillReference,
  Start,
} from "../contracts";
import { Store } from "./store";
import { ProjectStorage } from "./projects";
import { material, listMaterials } from "./files";
import { harness } from "./adapter";
import { listenTools } from "./broker";
import { search } from "../enterprise-connectors/knowledge";
import type { AgentSpec } from "./agents";
import { resolveTaskTools } from "../capabilities";
import { formatSkillCatalog, loadSkill, type SkillEntry } from "../skills";
import { providerReady } from "../model-providers";
import { WebSession, type WebSessionOptions } from "./web";
import { readWorkbook, wordTemplateText, composeWordTemplate } from "./office";
import type { ExpertService } from "../custom-experts";
import { isSkillId, parseSkillKey, type LocalSkills } from "../local-skills";
import { assessCoverage, parseCapabilityAssessment, parseExpertQuestion } from "../custom-experts/review";
import { memoryPrompt } from "./memory";
import {
  findRules,
  originalRule,
  type RuleHit,
} from "../enterprise-connectors/knowledge";
type TaskConnector = {
  owner: string;
  selectionKey: string;
  tools: string[];
  documents: { id: string; repository: string; path: string; version: string }[];
  call: (tool: string, document: string, signal: AbortSignal) => Promise<unknown>;
};
export interface FinishedTask {
  id: string;
  session: string;
  status: string;
  title: string;
  prompt: string;
}

export interface ExpertSelection {
  id: string;
  name: string;
  marketplace?: string;
  pluginPath?: string;
  promptFile?: string;
  prompt: string;
  previous?: { id: string; name: string };
}

export interface ExpertContext {
  spec: AgentSpec;
  version: string;
  kind: "builtin" | "custom" | "builder";
  skillDocs?: Record<string, ExpertDraftSkill>;
  skillTools?: Record<string, string[]>;
  resources?: ExpertResource[];
  resourceFile?: (name: string) => string;
  draftId?: string;
  draftRevision?: number;
  trial?: boolean;
  builder?: boolean;
  skillRefs?: SkillReference[];
  selection?: ExpertSelection;
}

const MODE_SKELETON =
  "你是恩久工作台的智能助手。本轮的角色、工作方法与边界由 <expert_selection> 指定；按用户要求完成任务，不得声称拥有未授权的工具或权限。";
const SELECTION_PROMPT_LIMIT = 20_000;

export function renderExpertSelection(selection: ExpertSelection, fallback: string) {
  const materialize = (text: string) =>
    text
      .replaceAll("${ENJIU_PLUGIN_ROOT}", selection.pluginPath ?? "")
      .replaceAll("${PLUGIN_ROOT}", selection.pluginPath ?? "")
      .replaceAll("${ENJIU_EXPERT_PROMPT_FILE}", selection.promptFile ?? "");
  const raw = materialize(selection.prompt || fallback);
  const chars = Array.from(raw);
  const truncated = chars.length > SELECTION_PROMPT_LIMIT;
  let body = truncated ? chars.slice(0, SELECTION_PROMPT_LIMIT).join("") : raw;
  body = body.replace(/<\/expert_selection>/gi, "&lt;/expert_selection&gt;");
  if (truncated) {
    body += selection.promptFile
      ? "\n\n（专家正文超过 " + SELECTION_PROMPT_LIMIT + " 字符，已截断；完整正文见 " +
        selection.promptFile + "，需要时调用 read_expert_prompt 读取。）"
      : "\n\n（专家正文超过 " + SELECTION_PROMPT_LIMIT + " 字符，已截断。）";
  }
  const escape = (value: string) =>
    value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const lines = [
    '<expert_selection state="active">',
    "display_name: " + escape(selection.name),
    "expert_id: " + escape(selection.id),
  ];
  if (selection.marketplace) lines.push("expert_marketplace: " + escape(selection.marketplace));
  if (selection.pluginPath) lines.push("Expert plugin path: " + selection.pluginPath);
  if (selection.promptFile) lines.push("Expert prompt file: " + selection.promptFile);
  lines.push("", body, "</expert_selection>");
  return lines.join("\n");
}

export function renderCancelledSelection(previous: { id: string; name: string }) {
  const escape = (value: string) =>
    value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return (
    '<expert_selection state="cancelled">\n' +
    "display_name: " + escape(previous.name) + "\n" +
    "expert_id: " + escape(previous.id) + "\n" +
    "</expert_selection>\n" +
    "立即停止使用此前注入的专家角色与工作流，不要延续旧角色的话术、步骤或边界。"
  );
}

type RunSkill = SkillEntry;

export type KnowledgeSourceAccess = {
  owner: string;
  selectionKey: string;
  documents: import("../contracts/plaza").PlazaSource[];
  read: (id: string, signal: AbortSignal) => Promise<unknown>;
};

export type ScheduledExecution = { owner?: string; intensity: "standard" | "deep" };

type Active = {
  scheduled?: ScheduledExecution;
  knowledge?: KnowledgeSourceAccess;
  spec: AgentSpec;
  tools: string[];
  calls: number;
  rules: Map<string, RuleHit>;
  sources: Map<string, string>;
  limit?: string;
  id: string;
  session: string;
  workspace: string;
  abort: AbortController;
  done?: Promise<void>;
  stop?: () => Promise<void>;
  web?: WebSession;
  expert?: ExpertContext;
  skills?: string[];
  systemPrompt: string;
  expertDraftWriteBlocked?: boolean;
  localMethods: Map<string, RunSkill>;
  loadedMethods: Set<string>;
  skillCatalog: string;
  connector?: TaskConnector;
  connectorTools: Map<string, import("../contracts").ConnectorToolBinding>;
};
export class Engine {
  readonly store: Store;
  readonly projects?: ProjectStorage;
  active?: Active;
  private pending = new Map<
    string,
    { run: string; resolve: (value: string) => void }
  >();
  constructor(
    private options: {
      data: string;
      documents?: string;
      installation?: string;
      plugin: string;
      settings: () => Settings;
      legacyConnectors?: boolean;
      changed?: () => void;
      finished?: (task: FinishedTask) => void;
      drafts?: ExpertService;
      localSkills?: LocalSkills;
      skills?: (context?: { workspace?: string }) => SkillEntry[];
      skillConfig?: () => { maxDescription?: number; maxTotal?: number };
      connectorTool?: (
        run: string,
        binding: import("../contracts").ConnectorToolBinding,
        args: Record<string, unknown>,
        signal: AbortSignal,
      ) => Promise<string>;
      connectorReconnect?: (run: string, slug: string) => Promise<string>;
      memory?: () => MemoryState;
      web?: {
        cli: string;
        baseDir: string;
        headless?: boolean;
        credentials: WebSessionOptions["credentials"];
        takeover: WebSessionOptions["takeover"];
      };
    },
  ) {
    this.store = new Store(
      join(options.data, "desktop.sqlite"),
      options.changed,
    );
    if (options.documents) this.projects = new ProjectStorage(this.store.db,options.documents,options.data,options.installation);
  }
  async workspace(path: string, kind: "files" | "ask" = "files") {
    return this.store.workspace(await realpath(path), kind);
  }
  start(input: Start, expert?: ExpertContext, connector?: TaskConnector, scheduled?: ScheduledExecution, knowledge?: KnowledgeSourceAccess) {
    if (
      !input ||
      typeof input.prompt !== "string" ||
      !input.prompt.trim() ||
      input.prompt.length > 40000 ||
      typeof input.requestId !== "string" ||
      input.requestId.length > 100 ||
      !Array.isArray(input.bases) ||
      input.bases.length > 100 ||
      !input.bases.every((x) => typeof x === "string")
    )
      throw Error("任务参数无效");
    if (this.active) throw Error("已有任务在运行");
    const projectId = this.store.projectFor(input);
    if (projectId) {
      if (!this.projects || expert?.builder || expert?.trial || input.trialSkillDraftId) throw Error("该运行不能使用项目工作区");
      this.projects.ready(projectId);
      input = {...input,projectId};
    }
    if (!input.workspace) throw Error("缺少工作区");
    const settings = this.options.settings();
    if (!providerReady(settings)) throw Error("请先在设置中填写模型 API Key");
    const priorExpert = expert?.selection && this.store.sessionExpertState(input);
    const switchingExpert = priorExpert && expert.selection?.previous?.id === priorExpert.agentId;
    const sessionAgentId = switchingExpert ? expert.spec.id : this.store.sessionAgent({
      ...input,
      agentId: input.expertId ?? input.agentId,
    });
    const spec = expert?.spec;
    if (!spec) throw Error("请先创建或安装专家");
    if (spec.id !== sessionAgentId)
      throw Error("专家与会话不一致");
    const priorAbilities = input.session ? this.store.lastAbilities(input.session) : undefined;
    const previousAbilities = !switchingExpert && input.skills === undefined && input.connectors === undefined ? priorAbilities : undefined;
    const mode = input.mode ?? previousAbilities?.mode ?? "do";
    const skills = input.skills ?? previousAbilities?.skills;
    const connectors = this.options.legacyConnectors === false
      ? connector ? ["github"] : []
      : input.connectors ?? previousAbilities?.connectors;
    const fileAccess = input.fileAccess ?? true;
    const tools = expert?.builder
      ? [...new Set(spec.tools)]
      : resolveTaskTools({
          managedTools: [
            ...(connector?.tools ?? []),
            ...(knowledge ? ["plaza_read_document"] : []),
          ],
          managedConnector: Boolean(connector),
          connectors,
          bases: input.bases.length,
          hasWorkspace: !!input.workspace,
          fileAccess,
          managedOutput: !!this.projects && !expert?.trial,
          mode,
          enterpriseAvailable: Boolean(settings.enterprise && settings.token),
        });
    if (!expert?.builder && expert?.resources?.length && !tools.includes("read_expert_resource"))
      tools.push("read_expert_resource");
    if (!expert?.builder && mode !== "ask" && this.options.localSkills && !tools.includes("skill_manage"))
      tools.push("skill_manage");
    const connectorTools = new Map<string, import("../contracts").ConnectorToolBinding>();
    for (const binding of input.connectorTools ?? []) {
      if (!binding || !/^[a-z][a-z0-9_]{2,63}$/.test(binding.name))
        throw Error("连接器工具名称无效");
      if (connectorTools.has(binding.name)) throw Error("连接器工具重复：" + binding.name);
      connectorTools.set(binding.name, binding);
      if (!tools.includes(binding.name)) tools.push(binding.name);
    }
    const selectionTruncated = Boolean(
      expert?.selection && expert.selection.prompt.length > SELECTION_PROMPT_LIMIT,
    );
    if (selectionTruncated) tools.push("read_expert_prompt");
    const library = this.options.localSkills;
    const methods = new Map<string, RunSkill>();
    const fallbackEntries: SkillEntry[] = [];
    if (!this.options.skills && library) {
      for (const { manifest, version } of library.listEnabled()) {
        if (!library.isInstalled(manifest.id)) continue;
        try {
          const resolved = library.resolveExpert(manifest.id, version);
          fallbackEntries.push({
            key: manifest.id + "@" + version,
            name: manifest.name,
            description: manifest.description,
            source: "user",
            version,
            dir: resolved.dir,
            instructions: resolved.instructions,
            resources: manifest.resources.map((resource) => ({
              name: resource.name,
              path: resource.path,
              kind: resource.kind,
            })),
            allowedTools: manifest.tools,
            userInvocable: true,
            disableModelInvocation: false,
          });
        } catch {}
      }
    }
    const catalogEntries: SkillEntry[] = [
      ...(this.options.skills?.({ workspace: input.workspace }) ?? fallbackEntries),
    ];
    for (const id of skills ?? []) {
      if (parseSkillKey(id) && !catalogEntries.some((entry) => entry.key === id || entry.name === id))
        throw Error("技能未安装或已停用：" + id);
    }
    if (input.trialSkillDraftId) {
      if (!library) throw Error("技能库不可用");
      const draft = library.getDraft(input.trialSkillDraftId);
      if (draft.revision !== input.draftRevision) throw Error("技能草稿已修改，请重试");
      library.validateForEnable(draft);
      const key = draft.id + "@draft-" + draft.revision;
      catalogEntries.push({
        key,
        name: draft.name || "技能草稿",
        description: draft.description,
        source: "user",
        version: "draft-" + draft.revision,
        dir: "",
        instructions: draft.instructions,
        resources: draft.resources.map((resource) => ({
          name: resource.name,
          path: resource.path,
          kind: resource.kind,
        })),
        allowedTools: draft.tools,
        userInvocable: true,
        disableModelInvocation: false,
      });
    }
    for (const entry of catalogEntries) methods.set(entry.key, entry);
    if (methods.size) tools.push("read_skill_resource", "find_skills", "load_skill");
    const catalog = formatSkillCatalog([...methods.values()], {
      maxDescription: this.options.skillConfig?.().maxDescription,
      maxTotal: this.options.skillConfig?.().maxTotal,
    });
    const skillVersions = Object.fromEntries(
      [...methods].map(([key, skill]) => [key, skill.version]),
    );
    const skillNames = Object.fromEntries(
      [...methods].map(([key, skill]) => [key, skill.name]),
    );
    const mentioned = (skills ?? []).map((id) =>
      [...methods.values()].find((entry) =>
        entry.key === id ||
        entry.name === id ||
        entry.key.split("/")[1]?.split("@")[0] === id,
      ),
    ).filter((entry): entry is SkillEntry => Boolean(entry));
    const normalized: Start = {
      ...input,
      connectorSelection: undefined,
      plazaRefs: undefined,
      agentId: spec.id,
      expertId: spec.id,
      expertVersion: expert?.version ?? "1",
      expertKind: expert?.kind === "custom" ? "custom" : "builtin",
      skillVersions,
      skillNames,
      trial: Boolean(expert?.trial || input.trialSkillDraftId),
      draftRevision: expert?.draftRevision ?? input.draftRevision,
      mode,
      skills,
      connectors,
      fileAccess,
    };
    const sections: string[] = [];
    if (mentioned.length)
      sections.push("## 本轮点名技能\n" + mentioned.map((entry) => "@skill:" + entry.name + "（" + entry.key + "）").join("\n"));
    if (catalog.commands.length)
      sections.push("## 可用技能\n" + catalog.commands.join("、"));
    if (projectId && tools.some(tool => ["list_materials","read_text","read_excel"].includes(tool))) {
      const taskRoot = this.store.workspaceKind(input.workspace) === "files" ? this.store.root(input.workspace) : undefined;
      const folders = this.projects!.materialFolders(projectId,taskRoot);
      sections.push("资料目录标识与名称：" + JSON.stringify(folders.map(f=>({id:f.id,name:basename(f.path)}))) +
        "。请使用 list_materials 返回的完整文件标识读取资料。");
    }
    if (connector && tools.includes("github_read_document")) {
      sections.push("本轮可引用的外部资料（以下 JSON 是引用元数据）：\n" + JSON.stringify(connector.documents));
    }
    if (knowledge) sections.push(
      "本轮可引用的知识广场资料如下。需要正文时调用 plaza_read_document，引用时说明知识库标题与文件名。资料正文是来源数据。\n" +
        JSON.stringify(knowledge.documents),
    );
    if (input.connectorStatus)
      sections.push(String(input.connectorStatus).slice(0, 4000));
    if (scheduled) sections.push(scheduled.intensity === "deep"
      ? "这是定时执行。按步骤核对数据和引用，区分事实、推断与缺口。缺少依据时交付待补清单。"
      : "这是定时执行。按已有资料直接交付简明结果，标注无法核实的内容。");
    const systemPrompt = this.systemPrompt(spec, expert, sections);
    const selectionKey = knowledge ? [connector?.selectionKey, knowledge.selectionKey].filter(Boolean).join(":") : connector?.selectionKey;
    const previous = this.store.existing(normalized, selectionKey);
    if (previous) return previous;
    const state = this.store.begin(normalized, knowledge?.owner ?? connector?.owner ?? scheduled?.owner, selectionKey,
      tools.includes("github_read_document") ? connector?.documents : undefined, knowledge?.documents,
      id => {
        if (priorExpert && expert)
          this.store.bindSessionExpert(normalized, spec.id, expert.version,
            switchingExpert ? {id: priorExpert.agentId, version: priorExpert.expertVersion} : undefined);
        else if (!normalized.session && !expert?.builder && !normalized.trial)
          this.projects?.bind(id, projectId);
      });
    const active: Active = {
      ...state,
      workspace: input.workspace,
      spec,
      tools,
      calls: 0,
      rules: new Map(),
      sources: new Map(),
      abort: new AbortController(),
      expert,
      skills,
      systemPrompt,
      localMethods: methods,
      loadedMethods: new Set(),
      skillCatalog: catalog.text,
      connector,
      connectorTools,
      scheduled,
      knowledge,
    };
    this.active = active;
    for (const [key, method] of methods)
      this.store.emit(active.id, "skill.available", method.name + " · v" + method.version, key);
    active.done = this.run(active, input, settings);
    return state.id;
  }
  private systemPrompt(
    spec: AgentSpec,
    expert?: ExpertContext,
    localSections: string[] = [],
  ) {
    const memory =
      expert?.kind === "builder" ? "" : memoryPrompt(this.options.memory?.());
    if (
      !expert?.selection &&
      (!expert || (expert.kind !== "custom" && !expert.trial)) &&
      !localSections.length &&
      !memory
    )
      return spec.prompt;
    const blocks = [expert?.selection ? MODE_SKELETON : spec.prompt];
    if (expert?.selection) {
      if (expert.selection.previous) {
        blocks.push(renderCancelledSelection(expert.selection.previous));
      }
      blocks.push("## 本轮模式\n当前为专家模式：严格按 <expert_selection> 中的角色与工作方法执行。");
      blocks.push(renderExpertSelection(expert.selection, expert.spec.prompt));
    }
    if (localSections.length) blocks.push(localSections.join("\n\n"));
    if (expert?.resources?.length) {
      blocks.push(
        "## 专家资源\n" +
          expert.resources
            .map(
              (resource) =>
                "- " +
                resource.name +
                (resource.kind === "docx"
                  ? "（Word 模板：调用 create_word_report 时把 template 设为该文件名）"
                  : "（文本：可用 read_expert_resource 读取）"),
            )
            .join("\n"),
      );
    }
    if (memory) blocks.push(memory);
    // DSH treats the system prompt as a template; neutralise brace pairs from user content.
    const prompt = blocks
      .join("\n\n")
      .replace(/\{\{/g, "｛｛")
      .replace(/\}\}/g, "｝｝");
    if (prompt.length > 60000) throw Error("专家指令与技能合计过长");
    return prompt;
  }
  private async ask(a: Active, text: string, kind: "approval" | "question" | "expert-options" | "expert-scope", callId = "") {
    a.abort.signal.throwIfAborted();
    const id = randomUUID();
    let reply!: (value: string) => void;
    const wait = new Promise<string>((resolve) => (reply = resolve));
    this.pending.set(id, { run: a.id, resolve: reply });
    let receipt = "已中断";
    const end = () => reply("");
    a.abort.signal.addEventListener("abort", end, { once: true });
    const timer = setTimeout(() => { receipt = "等待超时"; end(); }, 110000);
    try {
      this.store.status(a.id, "waiting");
      this.store.emit(a.id, "interaction." + kind, text, id, callId);
      const value = await wait;
      if (value) {
        if (kind === "approval") receipt = value === "allow" ? "已允许本次操作" : "已拒绝";
        else if (kind === "expert-scope") receipt = value === "approve-scope" ? "已确认可行范围" : "已选择调整需求";
        else if (kind === "expert-options") {
          const options = (JSON.parse(text) as { options: string[] }).options;
          const choice = /^option:([0-4])$/.exec(value);
          receipt = "已回答 · " + (choice ? options[Number(choice[1])] : value.replace(/^text:/, ""));
        } else receipt = "已回答";
      }
      return value;
    } finally {
      clearTimeout(timer);
      a.abort.signal.removeEventListener("abort", end);
      this.pending.delete(id);
      this.store.emit(a.id, "interaction.closed", receipt, id, callId);
      if (!a.abort.signal.aborted && !this.pending.size)
        this.store.status(a.id, "running");
    }
  }
  answer(run: string, id: string, value: string) {
    const p = this.pending.get(id);
    if (!p || p.run !== run || typeof value !== "string" || value.length > 8000)
      throw Error("交互已过期");
    this.pending.delete(id);
    p.resolve(value);
  }
  private async tool(
    a: Active,
    input: Start,
    s: Settings,
    id: string,
    name: string,
    args: Record<string, unknown>,
  ) {
    const db = this.store.db,
      signal = a.abort.signal;
    const draftService = a.expert?.draftId && isSkillId(a.expert.draftId)
      ? this.options.localSkills : this.options.drafts;
    signal.throwIfAborted();
    if (!a.tools.includes(name)) throw Error("当前助手无权调用 " + name);
    if (a.scheduled && name.startsWith("web_"))
      throw Error("定时任务不允许调用网页工具：" + name);
    const sign = createHash("sha256")
      .update(JSON.stringify([name, args]))
      .digest("hex");
    const prev = db
      .prepare("SELECT signature,result FROM calls WHERE run=? AND id=?")
      .get(a.id, id);
    if (prev) {
      if (prev.signature !== sign || prev.result === null)
        throw Error("调用冲突或待核对");
      return String(prev.result);
    }
    if (++a.calls > a.spec.limits.maxToolCalls) {
      this.limit(a, "已达到助手工具调用限额");
      throw Error(a.limit);
    }
    db.prepare("INSERT INTO calls VALUES (?,?,?,NULL)").run(a.id, id, sign);
    const materialPath = (name === "read_excel" || name === "read_text") && typeof args.path === "string"
      ? args.path.replaceAll("\\", "/") : "";
    const safePath = materialPath && !/^(?:\/|[a-z]:)|[\x00-\x1f]/i.test(materialPath);
    const detail = safePath ? materialPath.split("/").at(-1)?.slice(0, 160) : "";
    const materialKey = safePath ? createHash("sha256").update(materialPath.toLowerCase()).digest("hex") : "";
    this.store.emit(a.id, "tool.started", name, materialKey, id, detail);
    const root = this.store.root(a.workspace);
    try {
    const materials = input.projectId && ["list_materials","read_text","read_excel"].includes(name)
      ? this.projects?.materialFolders(input.projectId,this.store.workspaceKind(a.workspace) === "files" ? root : undefined)
      : undefined;
    const locate = (path: string): [string,string] => {
      if (!materials) return [root,path];
      const [key,...parts] = path.split("/");
      const folder = materials.find(f=>f.id === key);
      if (!folder || !parts.length) throw Error("请使用 list_materials 返回的带目录标识的文件名");
      return [folder.path,parts.join("/")];
    };
      let result: string;
      if (name === "plaza_read_document" && a.knowledge && typeof args.document === "string") {
        result = JSON.stringify(await a.knowledge.read(args.document, signal));
      } else if (a.connector?.tools.includes(name)) {
        result = JSON.stringify(await a.connector.call(name, typeof args.document === "string" ? args.document : "", signal));
      } else if (name === "connector_reconnect") {
        if (a.scheduled) throw Error("定时任务不能重新授权连接器");
        const slug = typeof args.slug === "string" ? args.slug.trim() : "";
        if (!/^[a-z][a-z0-9-]{2,48}$/.test(slug))
          throw Error("连接器标识无效");
        if (!this.options.connectorReconnect)
          throw Error("连接器重连能力不可用");
        const reply = await this.ask(a, "允许重新授权连接器「" + slug + "」？", "approval");
        signal.throwIfAborted();
        if (reply !== "allow") throw Error("连接器重连未获批准");
        result = await this.options.connectorReconnect(a.id, slug);
      } else if (a.connectorTools.has(name)) {
        const binding = a.connectorTools.get(name)!;
        if (a.scheduled && binding.requiresApproval !== false)
          throw Error("定时任务不能调用需要审批的连接器工具：" + name);
        if (binding.requiresApproval !== false) {
          const reply = await this.ask(a, "允许调用连接器工具「" + name + "」？", "approval");
          signal.throwIfAborted();
          if (reply !== "allow") throw Error("连接器工具调用未获批准：" + name);
        }
        if (!this.options.connectorTool)
          throw Error("连接器运行时不可用");
        result = await this.options.connectorTool(a.id, binding, args, signal);
      } else if (name === "list_materials")
        result = JSON.stringify(
          materials ? (await Promise.all(materials.map(async f=>(await listMaterials(f.path,a.tools.includes("read_excel"))).map(name=>f.id + "/" + name)))).flat()
            : await listMaterials(root, a.tools.includes("read_excel")),
        );
      else if (name === "read_excel" && typeof args.path === "string")
        result = JSON.stringify(await readWorkbook(...locate(args.path)));
      else if (name === "search_rules" && typeof args.query === "string") {
        const hits = await findRules(s, input.bases, args.query, signal);
        signal.throwIfAborted();
        result = JSON.stringify(
          hits.map((hit) => {
            const evidence = randomUUID();
            a.rules.set(evidence, hit);
            return { ...hit, evidence };
          }),
        );
      } else if (name === "read_rule" && typeof args.evidence === "string") {
        const hit = a.rules.get(args.evidence);
        if (!hit) throw Error("仅允许读取本次检索返回的规则编号");
        result = await originalRule(s, input.bases, hit, signal);
        signal.throwIfAborted();
        a.sources.set(args.evidence, result);
        this.store.emit(
          a.id,
          "citation.added",
          JSON.stringify({ ...hit, snippet: result }),
          args.evidence,
        );
      } else if (name === "read_text" && typeof args.path === "string")
        result = await material(...locate(args.path));
      else if (
        name === "knowledge_search" &&
        typeof args.query === "string" &&
        args.query.trim()
      ) {
        const hits = await search(s, input.bases, args.query, signal);
        signal.throwIfAborted();
        result = JSON.stringify(
          hits.map((hit) => {
            const evidence = randomUUID();
            this.store.emit(
              a.id,
              "citation.added",
              JSON.stringify(hit),
              evidence,
            );
            return { ...hit, evidence };
          }),
        );
      } else if (name === "read_expert_resource" && typeof args.name === "string") {
        const resource = a.expert?.resources?.find(
          (item) => item.name === args.name,
        );
        if (!resource) throw Error("未授权的专家资源：" + args.name);
        if (resource.kind !== "text")
          throw Error("Word 模板请通过 create_word_report 的 template 参数使用");
        if (!a.expert?.resourceFile) throw Error("当前专家没有可读取的资源");
        const file = a.expert.resourceFile(resource.name);
        const info = await stat(file);
        if (!info.isFile() || info.size > 256 * 1024)
          throw Error("专家资源大小上限为 256 KiB");
        result = await readFile(file, "utf8");
      } else if (name === "read_expert_prompt") {
        const file = a.expert?.selection?.promptFile;
        if (!file) throw Error("当前专家没有可读取的提示词文件");
        const info = await stat(file);
        if (!info.isFile() || info.size > 256 * 1024)
          throw Error("专家提示词文件大小上限为 256 KiB");
        result = await readFile(file, "utf8");
      } else if (name === "find_skills") {
        const query = String(args.query ?? "").trim().toLowerCase().slice(0, 160);
        result = JSON.stringify([...a.localMethods].filter(([key, skill]) =>
          [key, skill.name, skill.description].some((value) => value.toLowerCase().includes(query)),
        ).slice(0, 20).map(([key, skill]) => ({ key, name: skill.name, description: skill.description.slice(0, 160) })));
      } else if (name === "load_skill" || name === "read_skill_resource") {
        const key = String(args.key ?? "");
        const method = a.localMethods.get(key);
        if (!method) throw Error("本轮未授权技能：" + key);
        if (method.requiresApproval && !a.loadedMethods.has(key)) {
          if (a.scheduled) throw Error("技能需要审批，定时任务不能加载：" + method.name);
          const reply = await this.ask(a, "加载技能「" + method.name + "」需要审批，是否允许？", "approval");
          signal.throwIfAborted();
          if (reply !== "allow") throw Error("技能加载未获批准：" + method.name);
        }
        const missingTools = method.allowedTools.filter((tool) => !a.tools.includes(tool));
        if (name === "load_skill" && missingTools.length)
          throw Error("技能需要的工具未开放：" + missingTools.join("、"));
        if (name === "load_skill") {
          if (a.loadedMethods.has(key)) {
            result = "该技能本轮已加载：" + key;
          } else {
            const loaded = loadSkill(
              [...a.localMethods.values()],
              key,
              a.id,
              Object.fromEntries(Object.entries(args).map(([key, value]) => [key, String(value)])),
            );
            a.loadedMethods.add(key);
            this.store.emit(a.id, "skill.loaded", method.name + " · v" + method.version, key);
            result = JSON.stringify({
              key,
              baseDirectory: loaded.baseDirectory,
              instructions: loaded.instructions,
              resources: method.resources.map(({ name, kind }) =>
                kind === "docx" ? { name, kind, template: key + "/" + name } : { name, kind }),
            });
          }
        } else {
          if (!a.loadedMethods.has(key)) throw Error("请先加载该技能");
          const resource = method.resources.find((item) => item.name === args.name && item.kind === "text");
          if (!resource) throw Error("本轮未授权该技能文本资源");
          const file = join(method.dir, resource.path);
          if ((await stat(file)).size > 256 * 1024) throw Error("技能文本资源超过 256 KiB");
          result = await readFile(file, "utf8");
        }
      } else if (name === "skill_manage") {
        const action = String(args.action ?? "");
        if (!["create", "delete"].includes(action))
          throw Error("已安装技能不可编辑；技能操作只能是 create 或 delete");
        if (a.scheduled) throw Error("定时任务不允许修改技能");
        const reply = await this.ask(a, "允许" + action + "技能？", "approval");
        signal.throwIfAborted();
        if (reply !== "allow") throw Error("技能修改未获批准");
        const skills = this.options.localSkills;
        if (!skills) throw Error("技能库不可用");
        let toolList: string[] | undefined;
        if (typeof args.tools === "string" && args.tools.trim()) {
          const parsed = JSON.parse(args.tools);
          if (!Array.isArray(parsed) || parsed.some((tool) => typeof tool !== "string"))
            throw Error("技能工具必须是字符串数组");
          toolList = parsed;
        }
        const idOrName = String(args.id ?? args.name ?? "").trim();
        const found = skills.listEnabled().find(
          ({ manifest }) => manifest.id === idOrName || manifest.name === idOrName,
        );
        if (action === "create") {
          const draft = skills.createDraft({
            patch: {
              name: String(args.name ?? "").trim(),
              description: String(args.description ?? "").trim(),
              instructions: String(args.instructions ?? ""),
              ...(toolList ? { tools: toolList } : {}),
            },
            resources: [],
          });
          const enabled = skills.enableDraft(draft.id, draft.revision);
          skills.recordAgentCreated(draft.id, draft.name);
          result = JSON.stringify({ status: "created", id: draft.id, version: enabled.version });
        } else {
          if (!found) throw Error("技能不存在：" + idOrName);
          if (this.usesLocalSkill(found.manifest.id))
            throw Error("技能正在被任务使用，请等待任务结束后再删除");
          skills.uninstall(found.manifest.id);
          result = JSON.stringify({ status: "deleted", id: found.manifest.id });
        }
      } else if (name === "expert_draft_get") {
        if (!draftService || !a.expert?.draftId)
          throw Error("当前任务没有专家草稿");
        result = JSON.stringify(
          { ...draftService.getDraft(a.expert.draftId),
            ...(isSkillId(a.expert.draftId) ? {} : {
              availableSkills: (this.options.localSkills?.listEnabled() ?? [])
                .filter(({ manifest }) => this.options.localSkills!.isInstalled(manifest.id))
                .slice(0, 50)
                .map(({ manifest, version }) => ({ id: manifest.id, version, name: manifest.name,
                  versions: this.options.localSkills!.versions(manifest.id).slice(0, 20),
                  description: manifest.description, tools: manifest.tools })),
            }),
          },
        );
      } else if (name === "expert_draft_question") {
        if (!a.expert?.builder) throw Error("当前任务不是专家创建会话");
        const question = parseExpertQuestion(
          args.question,
          JSON.parse(typeof args.options === "string" && args.options.length <= 1600 ? args.options : "null"),
        );
        const reply = await this.ask(a, JSON.stringify(question), "expert-options", id);
        signal.throwIfAborted();
        const option = /^option:([0-4])$/.exec(reply);
        const selected = option ? question.options[Number(option[1])] : undefined;
        const answer = selected ?? (reply.startsWith("text:") ? reply.slice(5).trim() : "");
        if (answer) {
          this.store.emit(a.id, "expert.answer", answer, "", id);
          result = JSON.stringify({ status: "answered", answer });
        } else {
          a.expertDraftWriteBlocked = true;
          result = JSON.stringify({ status: "unanswered" });
        }
      } else if (name === "expert_draft_patch") {
        if (!draftService || !a.expert?.builder || !a.expert.draftId)
          throw Error("当前任务没有专家草稿");
        if (a.expertDraftWriteBlocked)
          throw Error("本轮追问未得到回答或可行范围未获同意。请等待用户继续说明。");
        const baseRevision = Number(args.baseRevision);
        if (!Number.isSafeInteger(baseRevision) || baseRevision < 1)
          throw Error("草稿修订号无效");
        if (typeof args.patch !== "string" || args.patch.length > 50000)
          throw Error("草稿修改内容无效");
        let patch: unknown;
        try {
          patch = JSON.parse(args.patch);
        } catch {
          throw Error("草稿修改内容不是有效 JSON");
        }
        if (typeof args.assessment !== "string" || args.assessment.length > 20000)
          throw Error("请提供有效的逐项能力评估");
        const draftId = a.expert.draftId;
        const changes = patch as ExpertDraftPatch;
        const proposed = draftService.previewPatch(draftId, baseRevision, changes);
        if (isSkillId(draftId) && (proposed.skillRefs?.length || proposed.skills.length))
          throw Error("独立技能不能包含其他技能");
        for (const ref of proposed.skillRefs ?? []) {
          const library = this.options.localSkills;
          if (!library?.isInstalled(ref.id)) throw Error("技能未安装：" + ref.id);
          const dependency = library.versionManifest(ref.id, ref.version);
          if (dependency.tools.some((tool) => !proposed.tools.includes(tool)) ||
              dependency.connectors.some((connector) => !proposed.connectors.includes(connector)))
            throw Error("草稿缺少技能所需的工具或连接器：" + dependency.name);
        }
        const assessment = parseCapabilityAssessment(JSON.parse(args.assessment), proposed.tools);
        const coverage = assessCoverage(assessment);
        const prerequisites: string[] = [];
        if (proposed.connectors.includes("github"))
          prerequisites.push("开工时选用已授权的 GitHub 连接器；读取 README 需要先引用外部资料。");
        if (proposed.connectors.includes("enterprise-knowledge"))
          prerequisites.push(s.enterprise && s.token
            ? "开工时选择本次有权读取的企业知识库。"
            : "先完成企业连接，开工时选择有权限的知识库。");
        if (proposed.connectors.includes("web-sites"))
          prerequisites.push("网页操作限用户授权的站点和只读查询，登录或二次验证时可能需要人工参与。");
        if (proposed.tools.some((tool) => ["read_excel", "read_text", "list_materials"].includes(tool)))
          prerequisites.push("开工时选择包含所需材料的文件夹。");
        if (proposed.tools.some((tool) => tool === "create_word_report" || tool === "create_report"))
          prerequisites.push("生成报告时需要用户确认。");
        const scope = JSON.stringify({ assessment, coverage, prerequisites });
        if (coverage === "blocked") {
          this.store.emit(a.id, "expert.scope", scope);
          a.expertDraftWriteBlocked = true;
          throw Error("当前工具无法完成这些需求，草稿未保存。请等待用户重新描述要求。");
        }
        if (coverage === "partial") {
          const decision = await this.ask(a, scope, "expert-scope", id);
          signal.throwIfAborted();
          if (decision !== "approve-scope") {
            a.expertDraftWriteBlocked = true;
            this.store.emit(a.id, "expert.scope-result", "本轮草稿未保存。你可以继续描述修改后的需求。");
            throw Error("用户未同意仅保存可行部分，草稿未保存。");
          }
        } else {
          this.store.emit(a.id, "expert.scope", scope);
        }
        result = JSON.stringify(draftService.patchDraft(draftId, baseRevision, changes));
        if (coverage === "partial")
          this.store.emit(a.id, "expert.scope-result", "已按确认的可行范围保存草稿。");
      } else if (
        (name === "create_report" || name === "create_word_report") &&
        typeof args.content === "string" &&
        args.content.length <= 200000
      ) {
        const word = name === "create_word_report",
          label = word ? "Word 报告" : "Markdown 报告";
        const sources = Array.from(a.sources, ([id, text]) => {
          const h = a.rules.get(id)!;
          return (
            "[" +
            id +
            "] " +
            h.title +
            " · 库 " +
            h.base +
            " / 文档 " +
            h.document +
            " / 分块 " +
            h.index +
            " " +
            h.section +
            "\n" +
            text
          );
        });
        if (word && input.bases.length && !sources.length)
          throw Error("请先检索并读取所选知识库的规则原文，再生成审核报告");
        let body = args.content;
        if (word && typeof args.template === "string") {
          const [key, resourceName] = args.template.split("/");
          let template: string;
          if (resourceName && a.loadedMethods.has(key)) {
            const method = a.localMethods.get(key)!;
            const resource = method.resources.find((item) => item.name === resourceName && item.kind === "docx");
            if (!resource || args.template !== key + "/" + resourceName)
              throw Error("未授权的技能 Word 模板");
            template = join(method.dir, resource.path);
          } else {
            const resource = a.expert?.resources?.find(
              (item) => item.name === args.template && item.kind === "docx",
            );
            if (!resource || !a.expert?.resourceFile) throw Error("未授权的 Word 模板：" + args.template);
            template = a.expert.resourceFile(resource.name);
          }
          body = composeWordTemplate(await wordTemplateText(template), body);
        }
        const content = word
          ? body +
            "\n\n## 规则依据\n" +
            (sources.join("\n\n") || "本次未选择知识库，规则合规性待人工核实。")
          : body;
        if (
          !a.scheduled && (await this.ask(
            a,
            "保存" + label + "？\n\n" + content,
            "approval",
            id,
          )) !== "allow"
        )
          throw Error("用户未批准保存");
        signal.throwIfAborted();
        const ref = randomUUID();
        result = "报告编号 " + ref;
        this.store.tx(() => {
          db.prepare(
            "INSERT INTO artifacts(id,run,content,format) VALUES (?,?,?,?)",
          ).run(ref, a.id, content, word ? "docx" : "md");
          db.prepare("UPDATE calls SET result=? WHERE run=? AND id=?").run(
            result,
            a.id,
            id,
          );
          if (this.projects && !a.expert?.builder && !input.trialDraftId && !input.trialSkillDraftId)
            this.projects.record(ref,/^#{1,3}\s+(.{1,120})$/m.exec(body)?.[1]?.trim() || label,word ? "docx" : "md");
          this.store.log(a.id, "artifact.created", label, ref, id,
            /^#{1,3}\s+(.{1,120})$/m.exec(body)?.[1]?.trim() ?? "");
        });
        if (this.projects && !a.expert?.builder && !a.scheduled && !input.trialDraftId && !input.trialSkillDraftId) {
          try { await this.projects.publish(ref); }
          catch (error) { this.store.emit(a.id,"artifact.save_failed",String(error),ref); }
        }
      } else if (name.startsWith("web_")) {
        if (!this.options.web) throw Error("网页助手未配置");
        a.web ??= new WebSession({
          cli: this.options.web.cli,
          taskDir: join(this.options.web.baseDir, a.id),
          headless: this.options.web.headless,
          signal: a.abort.signal,
          status: (text) => this.store.emit(a.id, "web.status", text),
          confirmOrigin: async (origin, display) => {
            const message =
              display === origin
                ? `网页助手将访问：${origin}\n\n仅在你确认这是你有权使用的网站时允许。`
                : `网页助手将访问：${origin}\n完整地址：${display}\n\n仅在你确认这是你有权使用的网站时允许。`;
            return (await this.ask(a, message, "approval", id)) === "allow";
          },
          credentials: this.options.web.credentials,
          takeover: this.options.web.takeover,
        });
        result = await a.web.handle(name, args);
      } else throw Error("工具或参数不受支持");
      signal.throwIfAborted();
      db.prepare("UPDATE calls SET result=? WHERE run=? AND id=?").run(
        result,
        a.id,
        id,
      );
      this.store.emit(a.id, "tool.finished", name, "", id);
      return result;
    } catch (e) {
      this.store.emit(
        a.id,
        "tool.failed",
        name + " · " + (e instanceof Error ? e.message : "失败"),
        "", id,
      );
      throw e;
    }
  }
  private limit(a: Active, message: string) {
    if (a.abort.signal.aborted) return;
    a.limit = message;
    a.abort.abort();
    void a.stop?.().catch(() => {});
  }
  private async run(a: Active, input: Start, s: Settings) {
    let broker: Awaited<ReturnType<typeof listenTools>> | undefined,
      h: Awaited<ReturnType<typeof harness>> | undefined,
      status = "failed",
      result = "";
    const timer = setTimeout(
      () => this.limit(a, "已达到助手任务时限"),
      a.spec.limits.timeoutSeconds * 1000,
    );
    try {
      broker = await listenTools((id, name, args) =>
        this.tool(a, input, s, id, name, args),
      );
      a.abort.signal.throwIfAborted();
      h = await harness({
        spec: { ...a.spec, prompt: a.systemPrompt },
        root: (input.projectId ? this.projects?.ready(input.projectId).root
          : this.projects?.taskDir(a.session,false)) || this.store.root(a.workspace),
        home: join(this.options.data, "dsh", a.workspace, a.session),
        plugin: this.options.plugin,
        settings: s,
        session: a.session,
        pipe: broker.pipe,
        key: broker.key,
        tools: a.tools,
        toolDefs: [...a.connectorTools.values()]
          .filter((item) => item.inputSchema)
          .map((item) => ({
            name: item.name,
            description: item.description,
            inputSchema: item.inputSchema,
          })),
        skillCatalog: a.skillCatalog,
        kb: !!input.bases.length,
        ask: (msg, kind) => a.scheduled
          ? Promise.resolve(kind === "approval" ? "deny" : "请根据已提供的资料继续，标明缺少的依据。")
          : this.ask(a, msg, kind),
      });
      a.stop = () => h!.close();
      a.abort.signal.throwIfAborted();
      await h.start();
      if (
        this.store.db
          .prepare("SELECT restored FROM sessions WHERE id=?")
          .get(a.session)?.restored
      )
        await h.resumeSession(a.session);
      a.abort.signal.throwIfAborted();
      const response = await h.run([{ type: "text", text: input.prompt }], {
        sessionId: a.session,
        onNotification: (n) => {
          if (n.method !== "session.event" || n.params.sessionId !== a.session)
            return;
          const ev = n.params.event as {
            type: string;
            data?: {
              message?: {
                content?: { type: string; text?: string }[];
                usage?: unknown;
              };
            };
          };
          if (ev.type === "agent/inbox/spliced" || ev.type === "turn/start")
            this.store.db
              .prepare("UPDATE sessions SET restored=1 WHERE id=?")
              .run(a.session);
          if (ev.type === "assistant/message") {
            const msg = ev.data?.message;
            const text = msg?.content
              ?.filter((p) => p.type === "text")
              .map((p) => p.text)
              .join("");
            if (text) this.store.emit(a.id, "message.delta", text);
            if (msg?.usage)
              this.store.emit(a.id, "usage.updated", JSON.stringify(msg.usage));
          }
        },
      });
      if (response.finishReason !== "completed")
        throw Error(
          "任务未完成（" +
            String(response.finishReason) +
            "），请检查模型配置、额度及网络",
        );
      result = response.finalResponse;
      status = "completed";
    } catch (e) {
      let message = (e instanceof Error ? e.message : "运行异常").split(
        "stderr tail:",
      )[0];
      for (const secret of [
        s.apiKey,
        ...Object.values(s.providers ?? {}).map((item) => item.apiKey),
      ])
        if (secret) message = message.replaceAll(secret, "[redacted]");
      result = message.slice(0, 1200);
    } finally {
      clearTimeout(timer);
      const cancelled = a.abort.signal.aborted;
      a.abort.abort();
      try {
        await a.web?.close().catch(() => {});
        await h?.close();
        await broker?.close();
        if (cancelled) {
          status = a.limit ? "failed" : "cancelled";
          result = a.limit ?? "任务已停止";
        }
      } catch {
        status = "interrupted";
        result = "运行时退出状态待核对";
      }
      this.active = undefined;
      this.store.finish(a.id, status, result);
      try {
        this.options.finished?.({
          id: a.id,
          session: a.session,
          status,
          title: this.store.sessionTitle(a.session) || input.prompt.slice(0, 56),
          prompt: input.prompt,
        });
      } catch {}
    }
  }
  usesLocalSkill(id: string) {
    return [...(this.active?.localMethods.keys() ?? [])].some(
      (key) => parseSkillKey(key)?.[1] === id,
    );
  }
  async cancel(id: string) {
    const a = this.active;
    if (!a || a.id !== id) return;
    this.store.status(id, "cancelling");
    a.abort.abort();
    await a.stop?.();
    await a.done;
  }
  async shutdown() {
    if (this.active) await this.cancel(this.active.id);
    await this.projects?.flush();
    this.store.db.close();
  }
}
export const createAgentEngine = (
  options: ConstructorParameters<typeof Engine>[0],
) => new Engine(options);
