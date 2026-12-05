import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";

export interface ConnectorInjection {
  from: string;
  header: string;
  valueTemplate: string;
}

export type ConnectorAuth =
  | { type: "none" }
  | { type: "api-key"; header: string; valueTemplate: string }
  | {
      type: "oauth";
      authorizeUrl: string;
      tokenUrl: string;
      clientId: string;
      scopes: string[];
      revokeUrl?: string;
      header: string;
      valueTemplate: string;
    };

export interface ConnectorPlugin {
  slug: string;
  name: string;
  displayName: string;
  description: string;
  version: string;
  category: string;
  mcpUrl: string;
  auth: ConnectorAuth;
  injections: ConnectorInjection[];
  skills: string[];
  allowedTools?: string[];
  scheduledReadOnly?: boolean;
}

export interface ConnectorPluginOptions {
  allowInsecureLocalhost?: boolean;
}

const SLUG_RE = /^[a-z][a-z0-9-]{2,48}$/;
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const HEADER_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,80}$/;
const TEMPLATE_VARS = new Set(["access_token", "api_key"]);

function text(value: unknown, label: string, max: number) {
  if (typeof value !== "string") throw Error(label + "无效");
  const result = value.trim();
  if (!result || result.length > max) throw Error(label + "无效");
  return result;
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error(label + "无效");
  return value as Record<string, unknown>;
}

function url(value: unknown, label: string, allowInsecureLocalhost = false) {
  const raw = text(value, label, 2000);
  const parsed = new URL(raw);
  const local =
    allowInsecureLocalhost &&
    parsed.protocol === "http:" &&
    ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
  if (!local && parsed.protocol !== "https:")
    throw Error(label + "必须使用 HTTPS");
  if (parsed.username || parsed.password || parsed.hash || parsed.search)
    throw Error(label + "不能包含账号、查询或片段");
  return parsed.href;
}

function template(value: unknown) {
  const raw = text(value, "认证模板", 200);
  const matches = [...raw.matchAll(/\$\{([^}]+)\}/g)];
  if (
    matches.length !== 1 ||
    !TEMPLATE_VARS.has(matches[0][1]) ||
    raw.replace(matches[0][0], "").includes("${")
  )
    throw Error("认证模板只允许 ${access_token} 或 ${api_key}");
  return raw;
}

function auth(value: unknown, options: ConnectorPluginOptions): ConnectorAuth {
  if (value === undefined) return { type: "none" };
  const row = object(value, "认证配置");
  const type = row.type;
  if (type === "none") return { type: "none" };
  if (type === "api-key") {
    const header = text(row.header ?? "Authorization", "认证 Header", 80);
    if (!HEADER_RE.test(header)) throw Error("认证 Header 无效");
    return {
      type: "api-key",
      header,
      valueTemplate: template(row.valueTemplate ?? "Bearer ${api_key}"),
    };
  }
  if (type !== "oauth") throw Error("认证类型无效");
  const scopes = Array.isArray(row.scopes)
    ? [...new Set(row.scopes.map((item) => text(item, "授权范围", 120)))].slice(0, 20)
    : [];
  const result: ConnectorAuth = {
    type: "oauth",
    authorizeUrl: url(row.authorizeUrl, "授权地址", options.allowInsecureLocalhost),
    tokenUrl: url(row.tokenUrl, "令牌地址", options.allowInsecureLocalhost),
    clientId: text(row.clientId, "客户端标识", 200),
    scopes,
    header: text(row.header ?? "Authorization", "认证 Header", 80),
    valueTemplate: template(row.valueTemplate ?? "Bearer ${access_token}"),
  };
  if (!HEADER_RE.test(result.header)) throw Error("认证 Header 无效");
  if (row.revokeUrl !== undefined)
    result.revokeUrl = url(row.revokeUrl, "撤销地址", options.allowInsecureLocalhost);
  return result;
}

function injections(value: unknown): ConnectorInjection[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 5) throw Error("连接器注入规则无效");
  return value.map((item) => {
    const row = object(item, "注入规则");
    const from = text(row.from, "注入来源", 64);
    if (!SLUG_RE.test(from)) throw Error("注入来源连接器无效");
    const header = text(row.header, "注入 Header", 80);
    if (!HEADER_RE.test(header)) throw Error("注入 Header 无效");
    return { from, header, valueTemplate: template(row.valueTemplate) };
  });
}

export function parseConnectorPlugin(files: {
  plugin: unknown;
  mcp: unknown;
  version: string;
}, options: ConnectorPluginOptions = {}): ConnectorPlugin {
  const plugin = object(files.plugin, "plugin.json");
  const extension = plugin.extensions && typeof plugin.extensions === "object"
    ? (plugin.extensions as Record<string, unknown>)["ai.enjiu"]
    : undefined;
  const meta = extension === undefined ? {} : object(extension, "plugin.json 扩展");
  const name = text(plugin.name, "连接器名称", 64);
  if (!SLUG_RE.test(name)) throw Error("连接器标识无效");
  const version = text(plugin.version ?? files.version, "连接器版本", 32);
  if (!VERSION_RE.test(version)) throw Error("连接器版本无效");
  const mcp = object(files.mcp, "mcp.json");
  const servers = object(mcp.mcpServers, "mcp.json 服务列表");
  const server = Object.values(servers)[0];
  if (!server) throw Error("连接器没有 MCP 服务");
  const row = object(server, "MCP 服务");
  if (row.type !== undefined && row.type !== "streamable-http" && row.type !== "http")
    throw Error("这个连接器使用的 MCP 连接方式暂不支持，请联系连接器提供方更新后再安装");
  const allowedTools = meta.allowedTools;
  if (allowedTools !== undefined && (!Array.isArray(allowedTools) || !allowedTools.length ||
      allowedTools.length > 50 || allowedTools.some(tool => typeof tool !== "string" || !/^[\w.-]{1,100}$/.test(tool))))
    throw Error("连接器工具白名单无效");
  if (meta.scheduledReadOnly === true && !allowedTools)
    throw Error("定时连接器必须声明只读工具白名单");
  return {
    slug: name,
    allowedTools: allowedTools ? [...new Set(allowedTools as string[])] : undefined,
    scheduledReadOnly: meta.scheduledReadOnly === true,
    name,
    displayName: typeof meta.displayName === "string" && meta.displayName.trim()
      ? meta.displayName.trim().slice(0, 120)
      : name,
    description: typeof plugin.description === "string"
      ? plugin.description.trim().slice(0, 2000)
      : "",
    version,
    category: typeof meta.category === "string" ? meta.category.trim().slice(0, 40) : "",
    mcpUrl: url(row.url, "MCP 地址", options.allowInsecureLocalhost),
    auth: auth(meta.auth, options),
    injections: injections(meta.injections),
    skills: [],
  };
}

export function parseConnectorDirectory(
  dir: string,
  version: string,
  options: ConnectorPluginOptions = {},
): ConnectorPlugin {
  const root = realpathSync(dir);
  if (lstatSync(dir).isSymbolicLink()) throw Error("连接器目录不能是符号链接");
  const readJson = (name: string) => {
    const file = join(root, name);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error("连接器缺少 " + name);
    if (stat.size > 2 * 1024 * 1024) throw Error(name + " 超过 2 MiB");
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw Error(name + " 不是有效 JSON");
    }
  };
  const plugin = parseConnectorPlugin({
    plugin: readJson("plugin.json"),
    mcp: readJson("mcp.json"),
    version,
  }, options);
  const skillsRoot = join(root, "skills");
  try {
    if (lstatSync(skillsRoot).isDirectory()) {
      plugin.skills = readdirSync(skillsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .slice(0, 50)
        .map((entry) => entry.name);
    }
  } catch {}
  return plugin;
}

export function renderConnectorHeaders(
  auth: ConnectorAuth,
  token: string,
): Record<string, string> {
  if (auth.type === "none") return {};
  const variable = auth.type === "oauth" ? "${access_token}" : "${api_key}";
  return { [auth.header]: auth.valueTemplate.replace(variable, token) };
}

export function renderInjectionHeader(
  rule: ConnectorInjection,
  token: string,
): [string, string] {
  return [rule.header, rule.valueTemplate.replace(/\$\{access_token\}|\$\{api_key\}/, token)];
}
