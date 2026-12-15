import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import type {
  ExpertDraft,
  ExpertDraftPatch,
  ExpertDraftSkill,
  ExpertDraftSummary,
  ExpertResource,
  SkillReference,
} from "../contracts";
import { catalog } from "../dsh-tools/catalog";
import { connectors } from "../capabilities";
import { parseSkillActions, readSkillActions, writeSkillActions } from "../skills/actions";

const taskTools = new Set(
  catalog
    .filter((tool) => !tool.name.startsWith("expert_draft_") &&
      !["load_skill", "find_skills", "read_skill_resource", "run_skill_action"].includes(tool.name))
    .map((tool) => tool.name),
);
const connectorIds = new Set(connectors.map((connector) => connector.id));
const MAX_RESOURCE = 10 * 1024 * 1024;
const MAX_PROMPT = 60000;

interface DraftState {
  revision: number;
  generation: string;
  createdAt: string;
  updatedAt: string;
  baseVersion?: string;
  enabledVersion?: string;
  enabledRevision?: number;
  sessionId?: string;
  hostSessionId?: string;
}

interface ManifestSkill {
  id: string;
  name: string;
  version: string;
  tools: string[];
  file: string;
}

interface ManifestResource {
  name: string;
  path: string;
  size: number;
  kind: "docx" | "text";
  required: boolean;
}

export interface ExpertManifest {
  format: 1;
  id: string;
  version: string;
  name: string;
  description: string;
  category?: string;
  samples: string[];
  input: string;
  output: string;
  acceptance: string;
  wordTemplate?: ExpertDraft["wordTemplate"];
  tools: string[];
  connectors: string[];
  limits: { timeoutSeconds: number; maxToolCalls: number };
  skills: ManifestSkill[];
  skillRefs?: SkillReference[];
  resources: ManifestResource[];
}

export interface ResolvedExpert {
  id: string;
  version: string;
  manifest: ExpertManifest;
  instructions: string;
  skills: Record<string, ExpertDraftSkill>;
  skillTools: Record<string, string[]>;
  actions?: ExpertDraft["actions"];
  resources: ExpertResource[];
  resourcesDir: string;
  dir: string;
  promptPath: string;
}

const now = () => new Date().toISOString();

const random = () => randomBytes(6).toString("hex");

function safeId(value: string) {
  if (!/^[a-z][a-z0-9-]{2,48}$/.test(value) || value.includes(".."))
    throw Error("专家编号无效");
  return value;
}

function safeSkillId(value: string) {
  if (!/^[a-z][a-z0-9-]{1,47}$/.test(value) || value.includes(".."))
    throw Error("技能编号无效");
  return value;
}

function safeVersion(value: string) {
  if (!/^[1-9][0-9]{0,4}$/.test(value)) throw Error("专家版本无效");
  return value;
}

function safeName(value: string) {
  if (
    !value ||
    value.length > 100 ||
    value === "." ||
    value === ".." ||
    /[\\/:*?"<>|\x00-\x1f]/.test(value) ||
    /[. ]$/.test(value) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)
  )
    throw Error("资源文件名无效");
  return value;
}

function text(value: unknown, label: string, limit: number, required = false) {
  if (typeof value !== "string") throw Error(label + "格式无效");
  const trimmed = value.trim();
  if (required && !trimmed) throw Error("请填写" + label);
  if (trimmed.length > limit) throw Error(label + "过长");
  return trimmed;
}

function stringList(
  value: unknown,
  label: string,
  limit: number,
  allowed?: Set<string>,
) {
  if (!Array.isArray(value) || value.length > limit)
    throw Error(label + "格式无效");
  const rows = value.map((item) => {
    if (typeof item !== "string" || !item.trim()) throw Error(label + "格式无效");
    const itemValue = item.trim();
    if (allowed && !allowed.has(itemValue))
      throw Error(label + "包含未注册项：" + itemValue);
    return itemValue;
  });
  return [...new Set(rows)];
}

function limits(value: unknown, base?: { timeoutSeconds: number; maxToolCalls: number }) {
  if (!value || typeof value !== "object") throw Error("执行限额格式无效");
  const row = value as { timeoutSeconds?: unknown; maxToolCalls?: unknown };
  const timeoutSeconds =
    row.timeoutSeconds === undefined
      ? base?.timeoutSeconds
      : Number(row.timeoutSeconds);
  const maxToolCalls =
    row.maxToolCalls === undefined ? base?.maxToolCalls : Number(row.maxToolCalls);
  if (
    !Number.isSafeInteger(timeoutSeconds) ||
    timeoutSeconds! < 30 ||
    timeoutSeconds! > 3600 ||
    !Number.isSafeInteger(maxToolCalls) ||
    maxToolCalls! < 1 ||
    maxToolCalls! > 500
  )
    throw Error("执行限额需在 30–3600 秒、1–500 次之间");
  return {
    timeoutSeconds: timeoutSeconds!,
    maxToolCalls: maxToolCalls!,
  };
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

function writeJson(file: string, value: unknown) {
  const temp = file + ".tmp-" + random();
  writeFileSync(temp, JSON.stringify(value, null, 2));
  renameSync(temp, file);
}

function replaceDir(temp: string, target: string) {
  const previous = target + ".old-" + random();
  if (existsSync(target)) renameSync(target, previous);
  try {
    renameSync(temp, target);
    if (existsSync(previous)) rmSync(previous, { recursive: true, force: true });
  } catch (error) {
    if (!existsSync(target) && existsSync(previous)) renameSync(previous, target);
    throw error;
  }
}

function ensure(dir: string) {
  mkdirSync(dir, { recursive: true });
}

function defaultDraft(id: string): ExpertDraft {
  const stamp = now();
  return {
    id,
    revision: 1,
    createdAt: stamp,
    updatedAt: stamp,
    name: "",
    description: "",
    instructions: "",
    samples: [],
    input: "",
    output: "",
    acceptance: "",
    tools: ["list_materials", "read_text", "create_report"],
    connectors: [],
    limits: { timeoutSeconds: 900, maxToolCalls: 48 },
    skills: [],
    resources: [],
  };
}

function sanitizeSkills(value: unknown): ExpertDraftSkill[] {
  if (!Array.isArray(value) || value.length > 8) throw Error("技能最多 8 个");
  const ids = new Set<string>();
  return value.map((item) => {
    if (!item || typeof item !== "object") throw Error("技能格式无效");
    const row = item as Record<string, unknown>;
    const id = safeSkillId(String(row.id ?? ""));
    if (ids.has(id)) throw Error("技能编号重复：" + id);
    ids.add(id);
    const tools = stringList(row.tools ?? [], "技能工具", 20, taskTools);
    const version = text(row.version ?? "1", "技能版本", 20) || "1";
    if (!/^[0-9]+(?:\.[0-9]+){0,2}$/.test(version))
      throw Error("技能版本格式无效");
    return {
      id,
      name: text(row.name, "技能名称", 60, true),
      version,
      instructions: text(row.instructions, "技能指令", 20000, true),
      tools,
      ...(row.actions === undefined ? {} : { actions: parseSkillActions(row.actions) }),
    };
  });
}

function sanitizePatch(patch: ExpertDraftPatch, current: ExpertDraft): ExpertDraft {
  if (!patch || typeof patch !== "object" || Array.isArray(patch))
    throw Error("草稿修改格式无效");
  const allowed = new Set([
    "name",
    "description",
    "category",
    "instructions",
    "samples",
    "input",
    "output",
    "acceptance",
    "wordTemplate",
    "tools",
    "connectors",
    "limits",
    "skills",
    "skillRefs",
    "actions",
  ]);
  for (const key of Object.keys(patch))
    if (!allowed.has(key)) throw Error("不支持的草稿字段：" + key);
  const next: ExpertDraft = { ...current };
  if (patch.skillRefs !== undefined) next.skillRefs = validateSkillReferences(patch.skillRefs);
  if (patch.actions !== undefined) next.actions = parseSkillActions(patch.actions);

  if (patch.name !== undefined) next.name = text(patch.name, "专家名称", 60);
  if (patch.description !== undefined)
    next.description = text(patch.description, "专家简介", 500);
  if (patch.category !== undefined)
    next.category = text(patch.category, "分类", 40);
  if (patch.instructions !== undefined)
    next.instructions = text(patch.instructions, "工作指令", 20000);
  if (patch.samples !== undefined) {
    if (!Array.isArray(patch.samples) || patch.samples.length > 5)
      throw Error("示例最多 5 条");
    next.samples = patch.samples.map((item) => text(item, "示例", 200));
  }
  if (patch.input !== undefined) next.input = text(patch.input, "典型输入", 300);
  if (patch.output !== undefined) next.output = text(patch.output, "交付物", 300);
  if (patch.acceptance !== undefined)
    next.acceptance = text(patch.acceptance, "验收规则", 500);
  if (patch.wordTemplate !== undefined) {
    const name = patch.wordTemplate === null ? null : safeName(text(patch.wordTemplate, "Word 模板文件名", 100, true));
    if (name && resourceKind(name) !== "docx") throw Error("Word 报告模板必须是 .docx 文件");
    next.wordTemplate = name;
  }
  if (patch.tools !== undefined)
    next.tools = stringList(patch.tools, "工具", 30, taskTools);
  if (patch.connectors !== undefined)
    next.connectors = stringList(patch.connectors, "连接器", 10, connectorIds);
  if (patch.limits !== undefined) next.limits = limits(patch.limits, current.limits);
  if (patch.skills !== undefined) {
    next.skills = sanitizeSkills(patch.skills).map((skill) => {
      const existing = current.skills.find((item) => item.id === skill.id);
      return skill.actions === undefined && existing?.actions ? { ...skill, actions: existing.actions } : skill;
    });
  }
  return next;
}

function validateSkillReferences(value: SkillReference[]) {
  if (!Array.isArray(value) || value.length > 20) throw Error("独立技能引用无效");
  const ids = new Set<string>();
  return value.map((row) => {
    if (!row || !/^skill-[a-f0-9]{8}$/.test(row.id) ||
        !/^[1-9][0-9]{0,4}$/.test(row.version) ||
        (row.loading !== "required" && row.loading !== "on-demand") || ids.has(row.id))
      throw Error("独立技能引用无效或重复");
    ids.add(row.id);
    return { id: row.id, version: row.version, loading: row.loading };
  });
}

function validateManifest(manifest: ExpertManifest) {
  if (manifest.format !== 1) throw Error("专家包格式版本不支持");
  safeId(manifest.id);
  if (manifest.skillRefs) validateSkillReferences(manifest.skillRefs);
  safeVersion(manifest.version);
  text(manifest.name, "专家名称", 60, true);
  if (manifest.category !== undefined) text(manifest.category, "分类", 40);
  stringList(manifest.tools, "工具", 30, taskTools);
  stringList(manifest.connectors, "连接器", 10, connectorIds);
  limits(manifest.limits);
  const skillIds = new Set<string>();
  for (const skill of manifest.skills) {
    const id = safeSkillId(skill.id);
    if (skillIds.has(id)) throw Error("专家技能编号重复");
    skillIds.add(id);
    stringList(skill.tools, "技能工具", 20, taskTools);
    if (!/^skills\/[a-z0-9-]+\/SKILL\.md$/.test(skill.file))
      throw Error("专家技能路径无效");
  }
  for (const resource of manifest.resources) {
    safeName(resource.name);
    if (resource.path !== "resources/" + resource.name)
      throw Error("专家资源路径无效");
    if (!["docx", "text"].includes(resource.kind))
      throw Error("专家资源类型无效");
  }
}

/** 指令要求加载并执行随包技能动作，但草稿没有任何可执行的脚本动作时提前拦截。 */
function validateSkillScripts(draft: ExpertDraft) {
  if (!/(?:^|[^a-z_])(?:load_skill|run_skill_action)(?:[^a-z_]|$)/i.test(draft.instructions)) return;
  const actions = [
    ...(draft.actions ?? []),
    ...draft.skills.flatMap((skill) => skill.actions ?? []),
  ];
  if (actions.length || (draft.skillRefs?.length ?? 0)) return;
  throw Error("工作指令要求执行随包技能的脚本动作，但草稿里没有保存任何脚本动作。请补充技能动作，或调整指令不依赖随包技能。");
}

function validateForEnable(draft: ExpertDraft, skillPackage = false) {
  if (!skillPackage && draft.actions?.length) throw Error("专家的脚本动作必须放在随包技能中");
  if (!draft.name) throw Error("请填写专家名称");
  if (!draft.description) throw Error("请填写专家简介");
  if (!draft.instructions) throw Error("请填写工作指令");
  validateSkillScripts(draft);
  if (draft.wordTemplate && !draft.resources.some(item => item.kind === "docx" && item.name === draft.wordTemplate && item.size > 0))
    throw Error("请添加 Word 报告模板「" + draft.wordTemplate + "」，或选择默认排版");
  const promptSize =
    draft.instructions.length +
    draft.skills.reduce((sum, skill) => sum + skill.instructions.length, 0);
  if (promptSize > MAX_PROMPT) throw Error("专家指令与技能合计过长");
  for (const resource of draft.resources) {
    if (resource.required && !resource.size) throw Error("必需资源缺失：" + resource.name);
  }
}

function manifestOf(draft: ExpertDraft, version: string): ExpertManifest {
  return {
    format: 1,
    id: draft.id,
    version,
    name: draft.name,
    description: draft.description,
    category: draft.category,
    samples: draft.samples,
    input: draft.input,
    output: draft.output,
    acceptance: draft.acceptance,
    wordTemplate: draft.wordTemplate,
    tools: draft.tools,
    connectors: draft.connectors,
    limits: draft.limits,
    skillRefs: draft.skillRefs,
    skills: draft.skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      version: skill.version,
      tools: skill.tools,
      file: "skills/" + skill.id + "/SKILL.md",
    })),
    resources: draft.resources.map((resource) => ({
      name: resource.name,
      path: "resources/" + resource.name,
      size: resource.size,
      kind: resource.kind,
      required: resource.required,
    })),
  };
}

function resourcesOf(manifest: ExpertManifest, dir: string): ExpertResource[] {
  return manifest.resources.map((resource) => {
    const file = join(dir, "resources", resource.name);
    const size = existsSync(file) ? statSync(file).size : 0;
    if (resource.required && !size) throw Error("必需资源缺失：" + resource.name);
    return {
      name: resource.name,
      path: resource.path,
      size,
      kind: resource.kind,
      required: resource.required,
    };
  });
}

function draftFromManifest(
  id: string,
  manifest: ExpertManifest,
  instructions: string,
  skills: ExpertDraftSkill[],
  resources: ExpertResource[],
  state: DraftState,
): ExpertDraft {
  return {
    id,
    revision: state.revision,
    generation: state.generation,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    baseVersion: state.baseVersion,
    enabledVersion: state.enabledVersion,
    enabledRevision: state.enabledRevision,
    sessionId: state.sessionId,
    hostSessionId: state.hostSessionId,
    name: manifest.name,
    description: manifest.description,
    category: manifest.category,
    instructions,
    samples: manifest.samples,
    input: manifest.input,
    output: manifest.output,
    acceptance: manifest.acceptance,
    wordTemplate: manifest.wordTemplate,
    tools: manifest.tools,
    connectors: manifest.connectors,
    limits: manifest.limits,
    skillRefs: manifest.skillRefs,
    skills,
    resources,
  };
}

function resourceKind(name: string): "docx" | "text" {
  return /\.docx$/i.test(name) ? "docx" : "text";
}

function resourceName(file: string) {
  const raw = basename(file).replace(/[\x00-\x1f]/g, "").trim();
  if (!/\.(md|txt|docx)$/i.test(raw)) throw Error("仅支持 Markdown、TXT 或 Word 模板");
  const ext = extname(raw);
  const stem = raw.slice(0, raw.length - ext.length).slice(0, 80);
  return safeName(stem + ext);
}

function uniqueName(name: string, used: Set<string>) {
  if (!used.has(name)) return name;
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 2; n < 100; n++) {
    const next = stem + "-" + n + ext;
    if (!used.has(next)) return next;
  }
  throw Error("资源重名过多");
}

export function createExpertService(root: string, skillPackage = false) {
  const newId = () => (skillPackage ? "skill-" : "custom-") + randomBytes(4).toString("hex");
  const entryFile = skillPackage ? "SKILL.md" : "agent.md";
  const drafts = join(root, "drafts");
  const library = join(root, "library");
  ensure(drafts);
  ensure(library);

  const draftDir = (id: string) => join(drafts, safeId(id));
  const currentFile = (id: string) => join(library, safeId(id), "current.json");
  const versionDir = (id: string, version: string) =>
    join(library, safeId(id), "versions", "v" + safeVersion(version));

  function readState(id: string): DraftState {
    return readJson<DraftState>(join(draftDir(id), "state.json"));
  }

  function writeState(id: string, state: DraftState) {
    writeJson(join(draftDir(id), "state.json"), state);
  }

  function getDraft(id: string): ExpertDraft {
    const dir = draftDir(id);
    if (!existsSync(join(dir, "state.json"))) throw Error("创建草稿不存在");
    const state = readState(id);
    const manifest = readJson<ExpertManifest>(join(dir, "manifest.json"));
    const instructions = existsSync(join(dir, entryFile))
      ? readFileSync(join(dir, entryFile), "utf8")
      : "";
    const skills = manifest.skills.map((skill) => {
      const file = join(dir, ...skill.file.split("/"));
      const actions = readSkillActions(dirname(file));
      return {
        id: skill.id,
        name: skill.name,
        version: skill.version,
        tools: skill.tools,
        instructions: existsSync(file) ? readFileSync(file, "utf8") : "",
        ...(actions ? { actions } : {}),
      };
    });
    const draft = draftFromManifest(
      id,
      manifest,
      instructions,
      skills,
      resourcesOf(manifest, dir),
      state,
    );
    const actions = skillPackage ? readSkillActions(dir) : undefined;
    return actions ? { ...draft, actions } : draft;
  }

  function resourceSources(id: string) {
    const draft = getDraft(id);
    const dir = draftDir(id);
    return draft.resources
      .map((resource) => ({
        name: resource.name,
        source: join(dir, "resources", resource.name),
      }))
      .filter((row) => existsSync(row.source));
  }

  function writeDraft(
    draft: ExpertDraft,
    state: DraftState,
    resources: { name: string; source: string }[],
  ) {
    const target = draftDir(draft.id);
    ensure(drafts);
    const temp = join(drafts, ".tmp-" + draft.id + "-" + random());
    ensure(join(temp, "skills"));
    ensure(join(temp, "resources"));
    const manifest = manifestOf(draft, "draft");
    manifest.resources = resources.map((resource) => {
      const size = statSync(resource.source).size;
      return {
        name: resource.name,
        path: "resources/" + resource.name,
        size,
        kind: resourceKind(resource.name),
        required:
          draft.resources.find((item) => item.name === resource.name)?.required ??
          false,
      };
    });
    writeJson(join(temp, "manifest.json"), manifest);
    writeFileSync(join(temp, entryFile), draft.instructions);
    if (skillPackage) writeSkillActions(temp, draft.actions);
    for (const skill of draft.skills) {
      const dir = join(temp, "skills", skill.id);
      ensure(dir);
      writeFileSync(join(dir, "SKILL.md"), skill.instructions);
      writeSkillActions(dir, skill.actions);
    }
    for (const resource of resources) {
      safeName(resource.name);
      copyFileSync(resource.source, join(temp, "resources", resource.name));
    }
    writeJson(join(temp, "state.json"), state);
    replaceDir(temp, target);
    return getDraft(draft.id);
  }

  function persistDraft(draft: ExpertDraft, resources = resourceSources(draft.id)) {
    const previous = readState(draft.id);
    const state: DraftState = {
      revision: draft.revision,
      generation: previous.generation ?? random(),
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
      baseVersion: draft.baseVersion,
      enabledVersion: draft.enabledVersion,
      enabledRevision: draft.enabledRevision,
      sessionId: draft.sessionId,
      hostSessionId: draft.hostSessionId ?? previous.hostSessionId,
    };
    return writeDraft(draft, state, resources);
  }

  function draftRows(): ExpertDraft[] {
    return readdirSync(drafts, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => {
        try {
          return getDraft(entry.name);
        } catch {
          return undefined;
        }
      })
      .filter((draft): draft is ExpertDraft => Boolean(draft));
  }

  function assertSkillNameAvailable(name: string, id: string) {
    if (!skillPackage) return;
    const normalized = name.trim().toLocaleLowerCase();
    if (!normalized) return;
    const conflict = [
      ...listEnabled().map(({ manifest }) => ({ id: manifest.id, name: manifest.name })),
      ...draftRows().map((draft) => ({ id: draft.id, name: draft.name })),
    ].find(
      (row) =>
        row.id !== id &&
        row.name.trim().toLocaleLowerCase() === normalized,
    );
    if (conflict)
      throw Error("技能名称「" + name.trim() + "」已存在，请换一个名称");
  }

  function listDrafts(): ExpertDraftSummary[] {
    return draftRows()
      .filter(
        (draft) =>
          !(
            draft.enabledVersion &&
            draft.enabledRevision !== undefined &&
            draft.enabledRevision === draft.revision
          ),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((draft) => ({
        id: draft.id,
        name: draft.name || "未命名专家",
        description: draft.description,
        revision: draft.revision,
        updatedAt: draft.updatedAt,
        baseVersion: draft.baseVersion,
        enabledVersion: draft.enabledVersion,
        sessionId: draft.sessionId,
      }));
  }

  function createDraft(initial?: { patch: ExpertDraftPatch; resources: { name: string; source: string }[] }): ExpertDraft {
    let id = newId();
    while (existsSync(draftDir(id))) id = newId();
    const blank = defaultDraft(id);
    if (skillPackage) blank.tools = [];
    const draft = initial ? sanitizePatch(initial.patch, blank) : blank;
    if (initial) {
      draft.resources = initial.resources.map(({ name, source }) => ({
        name: safeName(name), path: "resources/" + name, size: statSync(source).size, kind: resourceKind(name), required: false,
      }));
      validateForEnable(draft, skillPackage);
      assertSkillNameAvailable(draft.name, draft.id);
    }
    const state: DraftState = {
      revision: draft.revision,
      generation: random(),
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
    };
    writeDraft(draft, state, initial?.resources ?? []);
    return getDraft(id);
  }

  function publishedExpert(id: string, state: Pick<DraftState, "enabledVersion" | "baseVersion">) {
    return !skillPackage && Boolean(state.enabledVersion || state.baseVersion || existsSync(currentFile(id)));
  }

  function getOpenDraft(id: string) {
    const draft = getDraft(id);
    if (publishedExpert(id, draft))
      throw Error("已启用的专家仅供查看和使用");
    return draft;
  }

  function previewPatch(
    id: string,
    baseRevision: number,
    patch: ExpertDraftPatch,
    manual = false,
  ) {
    const current = getOpenDraft(id);
    if (current.revision !== baseRevision)
      throw Error(
        manual
          ? "草稿已在别处修改，请刷新草稿后重试"
          : "草稿已被手动修改（当前修订 r" +
              current.revision +
              "），请重新读取后再提交",
      );
    const next = sanitizePatch(patch, current);
    if (!skillPackage && next.actions?.length) throw Error("专家的脚本动作必须放在随包技能中");
    return next;
  }

  function patchDraft(id: string, baseRevision: number, patch: ExpertDraftPatch, manual = false) {
    const next = previewPatch(id, baseRevision, patch, manual);
    assertSkillNameAvailable(next.name, next.id);
    next.revision = baseRevision + 1;
    next.updatedAt = now();
    return persistDraft(next);
  }

  function readCurrent(id: string): {
    version: string;
    draftId: string;
    revision: number;
    generation?: string;
    enabledAt?: string;
  } | undefined {
    const file = currentFile(id);
    if (!existsSync(file)) return undefined;
    const value = readJson<{
      version?: unknown;
      draftId?: unknown;
      revision?: unknown;
      generation?: unknown;
      enabledAt?: unknown;
    }>(file);
    const version = String(value.version ?? "");
    safeVersion(version);
    if (typeof value.draftId !== "string" || !Number.isSafeInteger(value.revision))
      throw Error("专家版本记录无效");
    return {
      version,
      draftId: value.draftId,
      revision: Number(value.revision),
      generation:
        typeof value.generation === "string" ? value.generation : undefined,
      enabledAt: typeof value.enabledAt === "string" ? value.enabledAt : undefined,
    };
  }

  function readManifest(id: string, version: string) {
    const dir = versionDir(id, version);
    const manifest = readJson<ExpertManifest>(join(dir, "manifest.json"));
    if (manifest.id !== id || manifest.version !== version)
      throw Error("专家包版本信息不一致");
    validateManifest(manifest);
    return { manifest, dir };
  }

  function resolveExpert(id: string, version?: string): ResolvedExpert {
    const current = readCurrent(id);
    if (!current) throw Error("专家尚未启用");
    const selected = version ?? current.version;
    const { manifest, dir } = readManifest(id, selected);
    const instructions = readFileSync(join(dir, entryFile), "utf8");
    const skillMap: Record<string, ExpertDraftSkill> = {};
    for (const skill of manifest.skills) {
      const file = join(dir, ...skill.file.split("/"));
      if (!existsSync(file)) throw Error("专家技能文件缺失：" + skill.name);
      const actions = readSkillActions(dirname(file));
      skillMap[skill.id] = {
        id: skill.id,
        name: skill.name,
        version: skill.version,
        tools: skill.tools,
        instructions: readFileSync(file, "utf8"),
        ...(actions ? { actions } : {}),
      };
    }
    const resources = resourcesOf(manifest, dir);
    return {
      id,
      version: selected,
      manifest,
      instructions,
      skills: skillMap,
      actions: skillPackage ? readSkillActions(dir) : undefined,
      skillTools: Object.fromEntries(
        Object.entries(skillMap).map(([key, skill]) => [key, skill.tools]),
      ),
      resources,
      resourcesDir: join(dir, "resources"),
      dir,
      promptPath: join(dir, entryFile),
    };
  }

  function resolveDraft(id: string) {
    const draft = getOpenDraft(id);
    return {
      instructions: draft.instructions,
      skills: Object.fromEntries(
        draft.skills.map((skill) => [skill.id, skill]),
      ),
      skillTools: Object.fromEntries(
        draft.skills.map((skill) => [skill.id, skill.tools]),
      ),
      resources: draft.resources,
    };
  }

  function listEnabled() {
    return readdirSync(library, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => {
        try {
          const current = readCurrent(entry.name);
          if (!current) return undefined;
          const { manifest } = readManifest(entry.name, current.version);
          return { manifest, version: current.version };
        } catch {
          return undefined;
        }
      })
      .filter(
        (row): row is { manifest: ExpertManifest; version: string } => Boolean(row),
      )
      .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  function createDraftFromVersion(id: string) {
    if (!skillPackage) throw Error("已启用的专家仅供查看和使用");
    safeId(id);
    const existing = existsSync(join(draftDir(id), "state.json"));
    if (existing) {
      const draft = getDraft(id);
      if (
        !(
          draft.enabledVersion &&
          draft.enabledRevision !== undefined &&
          draft.enabledRevision === draft.revision
        )
      )
        return draft;
    }
    const resolved = resolveExpert(id);
    const stamp = now();
    const draft: ExpertDraft = {
      id,
      revision: 1,
      createdAt: stamp,
      updatedAt: stamp,
      baseVersion: resolved.version,
      name: resolved.manifest.name,
      description: resolved.manifest.description,
      category: resolved.manifest.category,
      instructions: resolved.instructions,
      samples: resolved.manifest.samples,
      input: resolved.manifest.input,
      output: resolved.manifest.output,
      acceptance: resolved.manifest.acceptance,
      wordTemplate: resolved.manifest.wordTemplate,
      tools: resolved.manifest.tools,
      connectors: resolved.manifest.connectors,
      limits: resolved.manifest.limits,
      skillRefs: resolved.manifest.skillRefs,
      actions: resolved.actions,
      skills: resolved.manifest.skills.map((skill) => ({
        ...resolved.skills[skill.id],
      })),
      resources: resolved.resources,
    };
    const state: DraftState = {
      revision: draft.revision,
      generation: random(),
      createdAt: stamp,
      updatedAt: stamp,
      baseVersion: resolved.version,
    };
    const sources = draft.resources.map((resource) => ({
      name: resource.name,
      source: join(resolved.resourcesDir, resource.name),
    }));
    writeDraft(draft, state, sources);
    return getDraft(id);
  }

  function enableDraft(id: string, revision: number) {
    const draft = getDraft(id);
    if (draft.revision !== revision) throw Error("草稿已更新，请刷新后再启用");
    const current = readCurrent(id);
    const currentState = readState(id);
    if (
      current &&
      current.draftId === id &&
      current.revision === revision &&
      current.generation === currentState.generation
    ) {
      const next = { ...draft, enabledVersion: current.version, enabledRevision: revision };
      writeState(id, {
        ...currentState,
        revision: draft.revision,
        updatedAt: draft.updatedAt,
        enabledVersion: current.version,
        enabledRevision: revision,
        sessionId: draft.sessionId,
      });
      return { draft: next, version: current.version };
    }
    if (publishedExpert(id, draft))
      throw Error("已启用的专家仅供查看和使用");
    validateForEnable(draft, skillPackage);
    assertSkillNameAvailable(draft.name, draft.id);
    const versionsRoot = join(library, id, "versions");
    ensure(versionsRoot);
    const versions = readdirSync(versionsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^v[1-9][0-9]{0,4}$/.test(entry.name))
      .map((entry) => Number(entry.name.slice(1)));
    const version = String((versions.length ? Math.max(...versions) : 0) + 1);
    const temp = join(library, id, ".tmp-v" + version + "-" + random());
    ensure(join(temp, "skills"));
    ensure(join(temp, "resources"));
    const manifest = manifestOf(draft, version);
    writeJson(join(temp, "manifest.json"), manifest);
    writeFileSync(join(temp, entryFile), draft.instructions);
    if (skillPackage) writeSkillActions(temp, draft.actions);
    for (const skill of draft.skills) {
      const dir = join(temp, "skills", skill.id);
      ensure(dir);
      writeFileSync(join(dir, "SKILL.md"), skill.instructions);
      writeSkillActions(dir, skill.actions);
    }
    for (const resource of draft.resources) {
      const source = join(draftDir(id), "resources", resource.name);
      if (!existsSync(source)) throw Error("资源文件缺失：" + resource.name);
      copyFileSync(source, join(temp, "resources", resource.name));
    }
    replaceDir(temp, versionDir(id, version));
    writeJson(currentFile(id), {
      version,
      draftId: id,
      revision,
      generation: currentState.generation,
      enabledAt: now(),
    });
    writeState(id, {
      ...currentState,
      revision: draft.revision,
      updatedAt: draft.updatedAt,
      enabledVersion: version,
      enabledRevision: revision,
      sessionId: draft.sessionId,
    });
    return {
      draft: { ...draft, enabledVersion: version, enabledRevision: revision },
      version,
    };
  }

  function addResource(id: string, source: string) {
    const draft = getOpenDraft(id);
    if (!existsSync(source)) throw Error("所选文件不存在");
    const stat = statSync(source);
    if (!stat.isFile() || stat.size > MAX_RESOURCE)
      throw Error("模板或样例大小上限为 10 MiB");
    const name = uniqueName(
      resourceName(source),
      new Set(draft.resources.map((resource) => resource.name)),
    );
    const resources = [
      ...resourceSources(id).filter((row) => row.name !== name),
      { name, source },
    ];
    const next: ExpertDraft = {
      ...draft,
      revision: draft.revision + 1,
      updatedAt: now(),
      resources: [
        ...draft.resources.filter((resource) => resource.name !== name),
        {
          name,
          path: "resources/" + name,
          size: stat.size,
          kind: resourceKind(name),
          required: false,
        },
      ],
    };
    return persistDraft(next, resources);
  }

  function removeResource(id: string, name: string) {
    safeName(name);
    const draft = getOpenDraft(id);
    const resources = resourceSources(id).filter((row) => row.name !== name);
    const next: ExpertDraft = {
      ...draft,
      revision: draft.revision + 1,
      updatedAt: now(),
      resources: draft.resources.filter((resource) => resource.name !== name),
    };
    return persistDraft(next, resources);
  }

  function bindSession(id: string, session: string) {
    const state = readState(id);
    if (state.sessionId === session) return;
    writeState(id, { ...state, sessionId: session });
  }

  /** 记录草稿挂载的可见会话；创建回合仍然跑在独立会话里。 */
  function bindHostSession(id: string, session: string) {
    const state = readState(id);
    if (state.hostSessionId === session) return;
    writeState(id, { ...state, hostSessionId: session });
  }

  /** 按可见会话找回内联在这里的草稿；优先未启用的那份，包含已启用的版本。 */
  function hostDraft(session: string) {
    const rows = draftRows().filter((draft) => draft.hostSessionId === session);
    return rows.find((draft) =>
      !(draft.enabledVersion && draft.enabledRevision === draft.revision)) ?? rows[0];
  }

  function discardCreation(expected: Pick<ExpertDraft, "id" | "generation" | "revision" | "sessionId">) {
    const { id } = expected;
    const state = readState(id);
    if (state.enabledVersion && state.enabledRevision === state.revision)
      throw Error("该版本已启用");
    if (publishedExpert(id, state))
      throw Error("已启用的专家仅供查看和使用");
    if (state.revision !== expected.revision || state.generation !== expected.generation ||
        state.sessionId !== expected.sessionId)
      throw Error("创建进度已更新，请重新打开后操作");
    const target = draftDir(id);
    const real = realpathSync(target);
    if (relative(realpathSync(drafts), real) !== id) throw Error("专家创建目录无效");
    rmSync(target, { recursive: true });
  }

  function resourceFile(id: string, name: string, version?: string) {
    safeName(name);
    let root: string;
    if (version) root = join(versionDir(id, version), "resources");
    else root = join(draftDir(id), "resources");
    const target = join(root, name);
    // Word 模板需要保留实路径读取的错误码，以区分文件消失与访问被拒绝。
    if (!/\.docx$/i.test(name) && !existsSync(target)) throw Error("专家资源不存在：" + name);
    const base = realpathSync(root);
    const real = realpathSync(target);
    const rel = relative(base, real);
    if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
      throw Error("专家资源路径越界");
    return { path: real, size: statSync(real).size, kind: resourceKind(name) };
  }

  return {
    createDraft,
    listDrafts,
    getDraft,
    getOpenDraft,
    patchDraft,
    previewPatch,
    saveDraft: (id: string, revision: number, patch: ExpertDraftPatch) =>
      patchDraft(id, revision, patch, true),
    addResource,
    removeResource,
    enableDraft,
    createDraftFromVersion,
    resolveExpert,
    resolveDraft,
    listEnabled,
    readCurrent,
    versionManifest: (id: string, version: string) => readManifest(id, version).manifest,
    bindSession,
    bindHostSession,
    hostDraft,
    discardCreation,
    sessionDraft(id: string, session: string) {
      if (!existsSync(join(draftDir(id), "state.json")) || readState(id).sessionId !== session)
        return undefined;
      const draft = getDraft(id);
      if (publishedExpert(id, draft) &&
          (draft.baseVersion || !draft.enabledVersion || draft.enabledRevision !== draft.revision))
        return undefined;
      return draft;
    },
    resourceFile,
    validateForEnable: (draft: ExpertDraft) => validateForEnable(draft, skillPackage),
    validateSkillScripts: (draft: ExpertDraft) => validateSkillScripts(draft),
    versions(id: string) {
      const dir = join(library, safeId(id), "versions");
      return existsSync(dir) ? readdirSync(dir).filter((name) => /^v[1-9][0-9]{0,4}$/.test(name))
        .map((name) => name.slice(1)).sort((a, b) => Number(b) - Number(a)) : [];
    },
  };
}

export type ExpertService = ReturnType<typeof createExpertService>;
