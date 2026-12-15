import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import type { ConnectorDraftCheck, ConnectorDraftInput } from "../../packages/contracts";
import { parseConnectorPlugin } from "../../packages/connector-plugins";
import type { ConnectorInstaller } from "./connector-installer";
import { connectConnectorMcp } from "./connector-mcp";
import type { ConnectorVault } from "./connector-vault";

const checkLifetime = 5 * 60_000;

export function createLocalConnectors(options: {
  owner: () => string | undefined;
  installer: ConnectorInstaller;
  vault: () => ConnectorVault;
  siteAllowed: (hostname: string) => boolean;
}) {
  let current: {
    id: string;
    owner: string;
    names: Set<string>;
    files: ReturnType<typeof draftFiles>;
    apiKey?: string;
    saving?: boolean;
    savedSlug?: string;
    expiresAt: number;
  } | undefined;
  let checking: AbortController | undefined;

  function requireOwner() {
    const owner = options.owner();
    if (!owner) throw Error("请先登录 Steplume 桌面端");
    return owner;
  }

  function draftFiles(input: ConnectorDraftInput) {
    if (!input || typeof input.displayName !== "string" || !input.displayName.trim() ||
        input.displayName.trim().length > 120 || typeof input.description !== "string" ||
        input.description.length > 500 || typeof input.mcpUrl !== "string")
      throw Error("请填写有效的连接器名称和 MCP 地址");
    if (input.authType !== "none" && input.authType !== "api-key") throw Error("认证类型不支持");
    const header = input.authType === "api-key" && typeof input.apiKeyHeader === "string" ? input.apiKeyHeader.trim() : "";
    if (input.authType === "api-key" && !/^(?:Authorization|X-[A-Za-z0-9-]{1,70})$/i.test(header))
      throw Error("认证请求头请输入 Authorization 或 X- 开头的名称");
    const slug = "local-" + randomUUID().replaceAll("-", "");
    const meta = {
      displayName: input.displayName.trim(),
      category: "本地创建",
      auth: input.authType === "none" ? { type: "none" }
        : { type: "api-key", header, valueTemplate: /^Authorization$/i.test(header) ? "Bearer ${api_key}" : "${api_key}" },
    };
    return {
      version: "1.0.0",
      plugin: { name: slug, description: input.description.trim(), version: "1.0.0", extensions: { "ai.enjiu": meta } },
      mcp: { mcpServers: { [slug]: { type: "streamable-http", url: input.mcpUrl.trim() } } },
    };
  }

  function ensureSite(url: string) {
    if (!options.siteAllowed(new URL(url).hostname)) throw Error("安全中心已禁止访问此连接器站点");
  }

  async function check(input: ConnectorDraftInput, rawKey?: string): Promise<ConnectorDraftCheck> {
    const owner = requireOwner();
    if (current?.saving) throw Error("正在保存连接器，请稍候");
    const files = draftFiles(input);
    const plugin = parseConnectorPlugin(files);
    const apiKey = typeof rawKey === "string" ? rawKey.trim() : "";
    if (plugin.auth.type === "api-key" && (!apiKey || apiKey.length > 4096 || /[\u0000-\u001f\u007f]/.test(apiKey)))
      throw Error("请输入有效的连接器 API Key");
    ensureSite(plugin.mcpUrl);
    current = undefined;
    checking?.abort();
    const attempt = new AbortController();
    checking = attempt;
    const timeout = AbortSignal.timeout(15_000);
    const signal = AbortSignal.any([timeout, attempt.signal]);
    try {
      const connection = await connectConnectorMcp({ plugin, apiKey, signal, siteAllowed: options.siteAllowed });
      const tools = [...new Map(connection.tools.filter(tool => /^[\w.-]{1,100}$/.test(tool.name))
        .map(({ name, title, description }) => [name, { name, title, description }] as const)).values()];
      await connection.close();
      signal.throwIfAborted();
      if (options.owner() !== owner) throw Error("Steplume 账号已变化，请重新测试");
      if (!tools.length) throw Error("连接成功，服务没有返回可选用的工具");
      const id = randomUUID();
      current = { id, owner, names: new Set(tools.map(tool => tool.name)), files, expiresAt: Date.now() + checkLifetime,
        apiKey: plugin.auth.type === "api-key" ? apiKey : undefined };
      setTimeout(() => { if (current?.id === id && !current.saving) current = undefined; }, checkLifetime).unref();
      return { id, tools };
    } catch (error) {
      if (timeout.aborted) throw Error("连接测试超时，请检查 MCP 地址和网络");
      if (attempt.signal.aborted) throw Error("连接测试已取消");
      const message = error instanceof Error ? error.message : "";
      if (message === "连接成功，服务没有返回可选用的工具" || message === "Steplume 账号已变化，请重新测试") throw error;
      if (/\b401\b/.test(message)) throw Error("MCP 服务要求认证或 API Key 无效");
      if (/\b403\b/.test(message)) throw Error("MCP 服务拒绝访问，请检查凭据的权限");
      if (!options.siteAllowed(new URL(plugin.mcpUrl).hostname)) ensureSite(plugin.mcpUrl);
      throw Error("无法连接 MCP 服务或读取工具列表，请检查地址和认证配置");
    } finally {
      if (checking === attempt) checking = undefined;
    }
  }

  async function save(id: string, tools: string[]) {
    const owner = requireOwner();
    const checked = current;
    if (!checked || checked.id !== id || checked.owner !== owner || checked.expiresAt <= Date.now())
      throw Error("连接测试结果已失效，请重新测试");
    if (checked.savedSlug) {
      if (options.installer.get(checked.savedSlug)) return checked.savedSlug;
      throw Error("连接器已移除，请重新创建");
    }
    if (checked.saving) throw Error("正在保存连接器，请稍候");
    if (!Array.isArray(tools) || !tools.length || tools.length > 50 || tools.some(tool => !checked.names.has(tool)))
      throw Error("请从测试返回的工具中选择 1 至 50 项");
    const files = checked.files;
    const plugin = parseConnectorPlugin(files);
    ensureSite(plugin.mcpUrl);
    checked.saving = true;
    let vault: ConnectorVault | undefined;
    try {
      const zip = new JSZip();
      const meta = { ...files.plugin.extensions["ai.enjiu"], allowedTools: [...new Set(tools)] };
      zip.file("plugin.json", JSON.stringify({ ...files.plugin, extensions: { "ai.enjiu": meta } }));
      zip.file("mcp.json", JSON.stringify(files.mcp));
      const bytes = await zip.generateAsync({ type: "uint8array" });
      if (requireOwner() !== owner) throw Error("Steplume 账号已变化，请重新测试");
      ensureSite(plugin.mcpUrl);
      if (checked.apiKey) {
        vault = options.vault();
        vault.setApiKey(plugin.slug, checked.apiKey);
      }
      await options.installer.install({ bytes, localOwner: owner });
      checked.apiKey = undefined;
      checked.savedSlug = plugin.slug;
      return plugin.slug;
    } catch (error) {
      try { vault?.remove(plugin.slug); } catch {}
      throw error;
    } finally {
      checked.saving = false;
      if (current === checked && checked.expiresAt <= Date.now()) current = undefined;
    }
  }

  return {
    check,
    save,
    discard(id: string) {
      if (current?.id === id && current.owner === options.owner() && !current.saving) current = undefined;
    },
  };
}
