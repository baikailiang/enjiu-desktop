import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import * as tar from "tar";
import { catalog } from "../dsh-tools/catalog";
import type { SkillAction } from "../contracts";
import { readSkillActions, skillActionsFile } from "../skills/actions";

export const MARKET_ID_PREFIX = "market-";
export const MAX_PACKAGE = 32 * 1024 * 1024;
export const MAX_FILE = 10 * 1024 * 1024;
export const MAX_FILES = 200;
export const MAX_PROMPT = 60_000;
export const MAX_RESOURCES = 20;

const BUNDLE_RE = /^[a-z][a-z0-9-]{2,48}$/;
const AGENT_RE = /^[a-z][a-z0-9-]{1,47}$/;
const SEMVER_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const AGENT_FILE_RE = /^agents\/([a-z][a-z0-9-]{1,47})\.md$/;
const SKILL_FILE_RE = /^skills\/([a-z][a-z0-9-]{1,47})\/SKILL\.md$/;
const ACTION_FILE_RE = /^skills\/([a-z][a-z0-9-]{1,47})\/actions\.json$/;
const RESOURCE_RE = /^resources\/[^\\/:*?"<>|\x00-\x1f]{1,100}\.(md|txt|docx)$/;
const SKILL_RESOURCE_RE = /^skills\/([a-z][a-z0-9-]{1,47})\/resources\/[^\\/:*?"<>|\x00-\x1f]{1,100}\.(md|txt|docx)$/;

export interface MarketPluginSkill {
  id: string;
  name: string;
  version: string;
  tools: string[];
  instructions: string;
  actions?: SkillAction[];
  resources: MarketPluginResource[];
}

export interface MarketPluginResource {
  name: string;
  path: string;
  size: number;
  kind: "text" | "docx";
  required: boolean;
}

export interface MarketPlugin {
  format: "enjiu-expert-1";
  bundle: string;
  version: string;
  displayName: string;
  profession: string;
  displayDescription: string;
  category: string;
  tags: string[];
  quickPrompts: string[];
  defaultInitPrompt: string;
  wordTemplate?: string | null;
  agentName: string;
  agents: string[];
  skills: Array<{ id: string; name?: string; version?: string; tools?: string[] }>;
  skillRefs?: Array<{ id: string; version: string; loading: "required" | "on-demand" }>;
  permissions: {
    tools: string[];
    connectors: string[];
    limits: { timeoutSeconds: number; maxToolCalls: number };
  };
  resourceId?: string;
}

export interface InstalledExpert {
  id: string;
  bundle: string;
  name: string;
  profession: string;
  description: string;
  category: string;
  tags: string[];
  quickPrompts: string[];
  defaultInitPrompt: string;
  wordTemplate?: string | null;
  agentName: string;
  promptPath: string;
  version: string;
  fingerprint: string;
  resourceId: string;
  tools: string[];
  connectors: string[];
  limits: { timeoutSeconds: number; maxToolCalls: number };
  skills: MarketPluginSkill[];
  skillRefs: Array<{ id: string; version: string; loading: "required" | "on-demand" }>;
  resources: MarketPluginResource[];
  dir: string;
  agentMd: string;
  installedAt: string;
}

export interface InstallMeta {
  version: string;
  sha256: string;
  fingerprint: string;
  resourceId?: string;
}

interface StoreState {
  format: "enjiu-expert-market-1";
  installed: Record<string, { version: string; fingerprint: string; resourceId: string; installedAt: string; updatedAt: string }>;
}

export function marketExpertId(bundle: string) {
  return MARKET_ID_PREFIX + bundle;
}

export function bundleOfExpertId(id: string) {
  return id.startsWith(MARKET_ID_PREFIX) ? id.slice(MARKET_ID_PREFIX.length) : "";
}

function fail(message: string): never {
  throw Error(message);
}

function pluginText(value: unknown, field: string, limit: number, required = false) {
  if (typeof value !== "string") {
    if (required) fail(field + " 必须是字符串");
    return "";
  }
  const text = value.trim();
  if (required && !text) fail(field + " 不能为空");
  if (text.length > limit) fail(field + " 超过 " + limit + " 字符");
  return text;
}

function pluginList(value: unknown, field: string, limit: number, itemLimit: number) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > limit) fail(field + " 必须是最多 " + limit + " 项的数组");
  return value.map((item) => {
    if (typeof item !== "string") fail(field + " 只能包含字符串");
    const text = item.trim();
    if (!text || text.length > itemLimit) fail(field + " 含无效值");
    return text;
  });
}

function normalizePlugin(raw: unknown): MarketPlugin {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("plugin.json 必须是对象");
  const value = raw as Record<string, unknown>;
  if (value.format !== "enjiu-expert-1") fail("plugin.json 的 format 必须是 enjiu-expert-1");
  if (value.expertType !== undefined && value.expertType !== "agent") fail("不支持团队型专家");
  for (const key of ["teamInfo", "memberAgents", "leadAgent"])
    if (key in value) fail("不支持团队型专家字段：" + key);
  const bundle = pluginText(value.bundle, "bundle", 49, true);
  if (!BUNDLE_RE.test(bundle) || bundle.endsWith("-")) fail("bundle 无效");
  const version = pluginText(value.version, "version", 32, true);
  if (!SEMVER_RE.test(version)) fail("version 必须是 x.y.z");
  const agentName = pluginText(value.agentName, "agentName", 48, true);
  if (!AGENT_RE.test(agentName)) fail("agentName 无效");
  if (!Array.isArray(value.agents) || value.agents.length !== 1 || value.agents[0] !== agentName)
    fail("agents 必须且只能包含 agentName");
  const permissions = (value.permissions ?? {}) as Record<string, unknown>;
  if (!permissions || typeof permissions !== "object" || Array.isArray(permissions))
    fail("permissions 必须是对象");
  const limits = (permissions.limits ?? {}) as Record<string, unknown>;
  const timeoutSeconds = Number(limits.timeoutSeconds ?? 900);
  const maxToolCalls = Number(limits.maxToolCalls ?? 48);
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 86_400)
    fail("permissions.limits.timeoutSeconds 无效");
  if (!Number.isSafeInteger(maxToolCalls) || maxToolCalls < 1 || maxToolCalls > 10_000)
    fail("permissions.limits.maxToolCalls 无效");
  const skillsRaw = value.skills ?? [];
  if (!Array.isArray(skillsRaw) || skillsRaw.length > 20) fail("skills 必须是最多 20 项的数组");
  const skills = skillsRaw.map((item) => {
    const raw = typeof item === "string" ? { id: item } : item;
    if (!raw || typeof raw !== "object") fail("skills 含无效项");
    const id = pluginText((raw as Record<string, unknown>).id, "skills.id", 48, true);
    if (!AGENT_RE.test(id)) fail("skills.id 无效");
    return {
      id,
      name: pluginText((raw as Record<string, unknown>).name, "skills.name", 60),
      version: pluginText((raw as Record<string, unknown>).version, "skills.version", 32) || "1",
      tools: pluginList((raw as Record<string, unknown>).tools, "skills.tools", 20, 64),
    };
  });
  if (new Set(skills.map((item) => item.id)).size !== skills.length) fail("skills 含重复 id");
  const tools = pluginList(permissions.tools, "permissions.tools", 50, 64);
  const connectors = pluginList(permissions.connectors, "permissions.connectors", 10, 64);
  const knownTools = new Set<string>(catalog.map((tool) => tool.name));
  for (const skill of skills)
    for (const tool of skill.tools)
      if (!knownTools.has(tool)) fail("技能 " + skill.id + " 声明了未知工具：" + tool);
  const resourceId = pluginText(value.resourceId, "resourceId", 64);
  if (resourceId && !/^ex_[A-Za-z0-9_-]{4,64}$/.test(resourceId)) fail("resourceId 无效");
  const skillRefs = Array.isArray(value.skillRefs)
    ? value.skillRefs.map((item) => {
        if (!item || typeof item !== "object") fail("skillRefs 含无效项");
        const ref = item as Record<string, unknown>;
        const id = pluginText(ref.id, "skillRefs.id", 48, true);
        const refVersion = pluginText(ref.version, "skillRefs.version", 32, true);
        const loading = ref.loading;
        if (!AGENT_RE.test(id) || !/^\d{1,4}(\.\d{1,4}){0,2}$/.test(refVersion)) fail("skillRefs 无效");
        if (loading !== undefined && loading !== "required" && loading !== "on-demand")
          fail("skillRefs.loading 无效");
        return { id, version: refVersion, loading: (loading ?? "on-demand") as "required" | "on-demand" };
      })
    : [];
  return {
    format: "enjiu-expert-1",
    bundle,
    version,
    displayName: pluginText(value.displayName, "displayName", 60, true),
    profession: pluginText(value.profession, "profession", 40),
    displayDescription: pluginText(value.displayDescription, "displayDescription", 5000),
    category: pluginText(value.category, "category", 40),
    tags: pluginList(value.tags, "tags", 10, 24),
    quickPrompts: pluginList(value.quickPrompts, "quickPrompts", 10, 200),
    defaultInitPrompt: pluginText(value.defaultInitPrompt, "defaultInitPrompt", 2000),
    wordTemplate: value.wordTemplate == null ? value.wordTemplate : pluginText(value.wordTemplate, "wordTemplate", 100, true),
    agentName,
    agents: [agentName],
    skills,
    skillRefs,
    permissions: { tools, connectors, limits: { timeoutSeconds, maxToolCalls } },
    resourceId: resourceId || undefined,
  };
}

function allowedPath(name: string) {
  return name === "plugin.json" || AGENT_FILE_RE.test(name) || SKILL_FILE_RE.test(name) ||
    ACTION_FILE_RE.test(name) || RESOURCE_RE.test(name) || SKILL_RESOURCE_RE.test(name);
}

function walk(root: string) {
  const files: string[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      if (entry.isSymbolicLink()) fail("专家包不允许符号链接");
      if (entry.isDirectory()) {
        visit(absolute);
        continue;
      }
      if (!entry.isFile()) fail("专家包包含不支持的文件类型");
      const path = relative(root, absolute).split(sep).join("/");
      if (!allowedPath(path)) fail("专家包包含不允许的文件：" + path);
      files.push(path);
    }
  };
  visit(root);
  return files.sort();
}

export function fingerprintFiles(root: string) {
  const digest = createHash("sha256");
  for (const path of walk(root)) {
    digest.update(path, "utf8");
    digest.update(Buffer.from([0]));
    digest.update(createHash("sha256").update(readFileSync(join(root, path))).digest());
  }
  return digest.digest("hex");
}

function readExpert(root: string, state?: StoreState["installed"][string]): InstalledExpert {
  const plugin = normalizePlugin(JSON.parse(readFileSync(join(root, "plugin.json"), "utf8")));
  const agentPath = join(root, "agents", plugin.agentName + ".md");
  if (!existsSync(agentPath)) fail("缺少 agents/" + plugin.agentName + ".md");
  const agentMd = readFileSync(agentPath, "utf8");
  let promptChars = agentMd.length;
  const skills: MarketPluginSkill[] = plugin.skills.map((skill) => {
    const skillDir = join(root, "skills", skill.id);
    const file = join(skillDir, "SKILL.md");
    if (!existsSync(file)) fail("缺少 skills/" + skill.id + "/SKILL.md");
    const instructions = readFileSync(file, "utf8");
    const actions = readSkillActions(skillDir);
    const skillResources: MarketPluginResource[] = [];
    const skillResourceDir = join(skillDir, "resources");
    if (existsSync(skillResourceDir)) {
      for (const entry of readdirSync(skillResourceDir, { withFileTypes: true })) {
        if (!entry.isFile()) fail("技能资源只允许文件");
        const path = "resources/" + entry.name;
        if (!/^resources\/[^\\/:*?"<>|\x00-\x1f]{1,100}\.(md|txt|docx)$/.test(path))
          fail("技能资源文件类型不允许：" + entry.name);
        const info = statSync(join(skillResourceDir, entry.name));
        if (info.size > MAX_FILE) fail("单个技能资源不能超过 10 MiB");
        skillResources.push({
          name: entry.name,
          path,
          size: info.size,
          kind: /\.docx$/i.test(entry.name) ? "docx" : "text",
          required: false,
        });
      }
      if (skillResources.length > MAX_RESOURCES) fail("单个技能资源不能超过 " + MAX_RESOURCES + " 项");
    }
    promptChars += instructions.length;
    return {
      id: skill.id,
      name: skill.name || skill.id,
      version: skill.version || "1",
      tools: skill.tools ?? [],
      instructions,
      ...(actions ? { actions } : {}),
      resources: skillResources,
    };
  });
  if (promptChars > MAX_PROMPT) fail("专家提示词与技能合计不能超过 " + MAX_PROMPT + " 字符");
  const resources: MarketPluginResource[] = [];
  const resourceDir = join(root, "resources");
  if (existsSync(resourceDir)) {
    for (const entry of readdirSync(resourceDir, { withFileTypes: true })) {
      if (!entry.isFile()) fail("resources 只允许文件");
      const path = "resources/" + entry.name;
      if (!RESOURCE_RE.test(path)) fail("资源文件类型不允许：" + entry.name);
      const info = statSync(join(resourceDir, entry.name));
      if (info.size > MAX_FILE) fail("单个资源不能超过 10 MiB");
      resources.push({
        name: entry.name,
        path,
        size: info.size,
        kind: /\.docx$/i.test(entry.name) ? "docx" : "text",
        required: false,
      });
    }
  }
  if (resources.length > MAX_RESOURCES) fail("资源不能超过 " + MAX_RESOURCES + " 项");
  if (plugin.wordTemplate && !resources.some(file => file.name === plugin.wordTemplate && file.kind === "docx" && file.size > 0))
    fail("专家指定的 Word 报告模板缺失：" + plugin.wordTemplate);
  if (state && state.version !== plugin.version)
    fail("安装记录版本与 plugin.json 不一致，请重新安装");
  const skillsRefs = plugin.skillRefs ?? [];
  return {
    id: marketExpertId(plugin.bundle),
    bundle: plugin.bundle,
    name: plugin.displayName,
    profession: plugin.profession,
    description: plugin.displayDescription,
    category: plugin.category,
    tags: plugin.tags,
    quickPrompts: plugin.quickPrompts,
    defaultInitPrompt: plugin.defaultInitPrompt,
    wordTemplate: plugin.wordTemplate,
    agentName: plugin.agentName,
    promptPath: agentPath,
    version: plugin.version,
    fingerprint: state?.fingerprint ?? "",
    resourceId: plugin.resourceId ?? state?.resourceId ?? "",
    tools: plugin.permissions.tools,
    connectors: plugin.permissions.connectors,
    limits: plugin.permissions.limits,
    skills,
    skillRefs: skillsRefs,
    resources,
    dir: root,
    agentMd,
    installedAt: state?.installedAt ?? "",
  };
}

export function createExpertMarketRegistry(pluginsRoot: string) {
  const marketRoot = join(pluginsRoot, "marketplaces", "experts");
  const pluginsDir = join(marketRoot, "plugins");
  const indexDir = join(marketRoot, ".enjiu-plugin");
  const cacheRoot = join(pluginsRoot, "cache", "experts");
  const tmpRoot = join(pluginsRoot, "cache", "tmp");
  const stateFile = join(pluginsRoot, "expert-market.json");
  for (const dir of [pluginsDir, indexDir, cacheRoot, tmpRoot]) mkdirSync(dir, { recursive: true });

  function readState(): StoreState {
    if (!existsSync(stateFile)) return { format: "enjiu-expert-market-1", installed: {} };
    try {
      const raw = JSON.parse(readFileSync(stateFile, "utf8")) as StoreState;
      if (raw?.format !== "enjiu-expert-market-1" || typeof raw.installed !== "object" || !raw.installed)
        throw Error("状态格式无效");
      return raw;
    } catch {
      return { format: "enjiu-expert-market-1", installed: {} };
    }
  }

  function writeState(state: StoreState) {
    const temp = stateFile + "." + process.pid + "." + randomUUID() + ".tmp";
    writeFileSync(temp, JSON.stringify(state, null, 2));
    renameSync(temp, stateFile);
  }

  function writeIndex() {
    const state = readState();
    const plugins = Object.keys(state.installed)
      .map((bundle) => {
        const dir = join(pluginsDir, bundle);
        if (!existsSync(join(dir, "plugin.json"))) return undefined;
        try {
          const expert = readExpert(dir, state.installed[bundle]);
          return {
            bundle,
            path: "plugins/" + bundle,
            version: expert.version,
            displayName: expert.name,
            description: expert.description,
            updatedAt: state.installed[bundle]?.updatedAt ?? "",
          };
        } catch {
          return undefined;
        }
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
    const payload = { format: "enjiu-marketplace-1", description: "auto-generated", plugins };
    const temp = join(indexDir, "marketplace.json." + randomUUID() + ".tmp");
    writeFileSync(temp, JSON.stringify(payload, null, 2));
    renameSync(temp, join(indexDir, "marketplace.json"));
  }

  function bundleDir(bundle: string) {
    if (!BUNDLE_RE.test(bundle) || bundle.endsWith("-")) fail("专家 bundle 无效");
    const dir = join(pluginsDir, bundle);
    const resolved = relative(pluginsDir, dir);
    if (!resolved || resolved.startsWith("..") || resolved.includes("..")) fail("专家目录越界");
    return dir;
  }

  function list() {
    const state = readState();
    const rows: InstalledExpert[] = [];
    for (const bundle of Object.keys(state.installed)) {
      const dir = join(pluginsDir, bundle);
      if (!existsSync(join(dir, "plugin.json"))) continue;
      try {
        rows.push(readExpert(dir, state.installed[bundle]));
      } catch {
        // 损坏的安装不阻塞其他专家；召唤时会因 resolve 失败而提示重装
      }
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  }

  function resolve(idOrBundle: string, version?: string) {
    const bundle = idOrBundle.startsWith(MARKET_ID_PREFIX) ? bundleOfExpertId(idOrBundle) : idOrBundle;
    const dir = bundleDir(bundle);
    const state = readState();
    const record = state.installed[bundle];
    if (!existsSync(join(dir, "plugin.json"))) fail("专家未安装");
    if (version && record && version !== record.version) {
      const cached = join(cacheRoot, bundle, version);
      if (!existsSync(join(cached, "plugin.json"))) fail("专家版本 v" + version + " 不可用");
      return readExpert(cached);
    }
    if (record && fingerprintFiles(dir) !== record.fingerprint)
      fail("专家文件已被修改，请重新安装后再使用");
    return readExpert(dir, record);
  }

  async function extract(bytes: Uint8Array, meta: InstallMeta) {
    if (bytes.length > MAX_PACKAGE) fail("专家包超过 32 MiB");
    const archive = createHash("sha256").update(bytes).digest("hex");
    if (archive !== meta.sha256) fail("专家包校验失败，请重新下载");
    const tempArchive = join(tmpRoot, randomUUID() + ".tar.gz");
    const tempDir = join(tmpRoot, randomUUID());
    mkdirSync(tempDir, { recursive: true });
    writeFileSync(tempArchive, bytes);
    try {
      await tar.x({
        file: tempArchive,
        cwd: tempDir,
        strict: true,
        preservePaths: false,
        filter: (path, entry) => {
          const name = path.replace(/\\/g, "/").replace(/^\.\//, "");
          if (!name || name.includes("..") || name.startsWith("/") || /^[a-zA-Z]:/.test(name))
            fail("专家包含非法路径");
          if (entry.type === "SymbolicLink" || entry.type === "Link" || entry.type === "CharacterDevice" ||
              entry.type === "BlockDevice" || entry.type === "FIFO")
            fail("专家包不允许链接或特殊文件");
          if (entry.type !== "File" && entry.type !== "Directory") fail("专家包包含不支持的文件类型");
          return true;
        },
      });
      const files = walk(tempDir);
      if (files.length > MAX_FILES) fail("专家包文件数超过限制");
      for (const file of files) {
        if (statSync(join(tempDir, file)).size > MAX_FILE) fail("单个文件不能超过 10 MiB");
      }
      const expert = readExpert(tempDir);
      const actionFiles = new Set(expert.skills.map((skill) => "skills/" + skill.id + "/" + skillActionsFile));
      if (files.some((file) => ACTION_FILE_RE.test(file) && !actionFiles.has(file)))
        fail("存在未在专家包中声明技能的脚本动作");
      const declaredSkills = new Set(expert.skills.map((skill) => skill.id));
      if (files.some((file) => {
        const match = SKILL_RESOURCE_RE.exec(file);
        return Boolean(match && !declaredSkills.has(match[1]));
      }))
        fail("存在未在专家包中声明技能的资源文件");
      if (expert.version !== meta.version) fail("专家包版本与市场记录不一致");
      const fingerprint = fingerprintFiles(tempDir);
      if (fingerprint !== meta.fingerprint) fail("专家包内容指纹不一致，已拒绝安装");
      return { tempDir, expert, fingerprint };
    } catch (error) {
      rmSync(tempDir, { recursive: true, force: true });
      throw error;
    } finally {
      rmSync(tempArchive, { force: true });
    }
  }

  async function install(bytes: Uint8Array, meta: InstallMeta) {
    const extracted = await extract(bytes, meta);
    const state = readState();
    const target = bundleDir(extracted.expert.bundle);
    const previous = state.installed[extracted.expert.bundle];
    try {
      if (existsSync(target)) {
        const backup = join(cacheRoot, extracted.expert.bundle, previous?.version ?? "previous");
        rmSync(backup, { recursive: true, force: true });
        mkdirSync(join(cacheRoot, extracted.expert.bundle), { recursive: true });
        renameSync(target, backup);
      }
      renameSync(extracted.tempDir, target);
      const now = new Date().toISOString();
      state.installed[extracted.expert.bundle] = {
        version: extracted.expert.version,
        fingerprint: extracted.fingerprint,
        resourceId: extracted.expert.resourceId,
        installedAt: previous?.installedAt ?? now,
        updatedAt: now,
      };
      writeState(state);
      writeIndex();
      return readExpert(target, state.installed[extracted.expert.bundle]);
    } catch (error) {
      if (!existsSync(target) && previous) {
        const backup = join(cacheRoot, extracted.expert.bundle, previous.version);
        if (existsSync(backup)) renameSync(backup, target);
      }
      throw error;
    } finally {
      rmSync(extracted.tempDir, { recursive: true, force: true });
    }
  }

  function uninstall(bundle: string) {
    const state = readState();
    const dir = bundleDir(bundle);
    if (!state.installed[bundle] && !existsSync(dir)) return false;
    const version = state.installed[bundle]?.version ?? "unknown";
    if (existsSync(dir)) {
      const backup = join(cacheRoot, bundle, version);
      rmSync(backup, { recursive: true, force: true });
      mkdirSync(join(cacheRoot, bundle), { recursive: true });
      renameSync(dir, backup);
    }
    delete state.installed[bundle];
    writeState(state);
    writeIndex();
    return true;
  }

  return {
    root: marketRoot,
    list,
    resolve,
    resourceFile(idOrBundle: string, name: string, version?: string) {
      const expert = resolve(idOrBundle, version);
      const resource = expert.resources.find((item) => item.name === name);
      if (!resource) fail("未授权的专家资源：" + name);
      const root = join(expert.dir, "resources");
      const target = join(root, resource.name);
      const rel = relative(root, target);
      if (!rel || rel.startsWith("..") || rel.includes("..")) fail("专家资源路径越界");
      return target;
    },
    install,
    uninstall,
    bundleDir,
    indexFile: join(indexDir, "marketplace.json"),
  };
}

export type ExpertMarketRegistry = ReturnType<typeof createExpertMarketRegistry>;
