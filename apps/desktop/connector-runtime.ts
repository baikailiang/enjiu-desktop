import type { ConnectorInstaller } from "./connector-installer";
import type { ConnectorMarketService } from "./connector-market-service";
import { schoolMarketSlug, type createSchoolMarket } from "./school-market";
import type { ConnectorVault } from "./connector-vault";
import {
  renderInjectionHeader,
  type ConnectorPlugin,
} from "../../packages/connector-plugins";
import { connectConnectorMcp, type ConnectorTool } from "./connector-mcp";
import { isConnectorToolIdentity } from "../../packages/contracts/security";

export interface ConnectorRunSelection {
  slug: string;
  version?: string;
  tools: string[];
}

export interface PreparedConnectorTool extends ConnectorTool {
  name: string;
  host?: string;
  connectorSlug: string;
  connectorName: string;
  toolName: string;
  requiresApproval: boolean;
}

export interface PreparedConnectorRun {
  tools: PreparedConnectorTool[];
  call: (name: string, args: Record<string, unknown>, signal?: AbortSignal, beforeCall?: () => Promise<void>) => Promise<string>;
  status: () => Array<{ slug: string; name: string; description?: string; status: string }>;
  close: () => Promise<void>;
}

const CONNECTOR_TOKEN_TTL = 60_000;

export function connectorToolAlias(slug: string, tool: string) {
  const base = ("connector_" + slug + "_" + tool)
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!base) throw Error("连接器工具名称无效");
  return base.slice(0, 64);
}

export function createConnectorRuntime(options: {
  installer: ConnectorInstaller;
  market: ConnectorMarketService;
  vault: () => ConnectorVault;
  siteAllowed?: (hostname: string) => boolean;
  cacheOwner?: () => string;
  school?: ReturnType<typeof createSchoolMarket>;
}) {
  const refreshing = new Map<string, Promise<string>>();
  const discovered = new Map<string, Map<string, { version: string; tools: Array<Pick<ConnectorTool, "name" | "title" | "description">> }>>();
  async function connect(details: Parameters<typeof connectConnectorMcp>[0], slug: string, version: string) {
    if (schoolMarketSlug(slug)) {
      if (!options.school) throw Error("学校连接器授权不可用");
      const access = await options.school.access("connector", slug, version, details.signal);
      if (access.mode === "http")
        return options.school.httpConnector(slug, version, {
          name: details.plugin.displayName,
          description: details.plugin.description,
        });
    }
    return connectConnectorMcp(details);
  }
  async function tokenFor(slug: string) {
    const plugin = options.installer.get(slug);
    if (!plugin?.enabled) throw Error("连接器未安装或已停用：" + slug);
    if (plugin.plugin.auth.type === "none") return "";
    const vault = options.vault();
    if (plugin.plugin.auth.type === "api-key") {
      const key = vault.getApiKey(slug);
      if (!key) throw Error("连接器未配置 API Key：" + plugin.plugin.displayName);
      return key;
    }
    const current = vault.getAccessToken(slug);
    if (current && (!current.expiresAt || current.expiresAt > Date.now() + CONNECTOR_TOKEN_TTL))
      return current.token;
    const pending = refreshing.get(slug);
    if (pending) return pending;
    const refresh = options.market.oauthRefresh(slug).then(refreshed => {
      vault.setAccessToken(slug, refreshed.access_token, refreshed.expires_at ?? 0);
      return refreshed.access_token;
    }).catch(() => { throw Error("连接器需要重新授权：" + plugin.plugin.displayName); });
    refreshing.set(slug, refresh);
    try {
      return await refresh;
    } finally { refreshing.delete(slug); }
  }

  async function prepareRun(selections: ConnectorRunSelection[], scheduled = false, signal?: AbortSignal): Promise<PreparedConnectorRun> {
    const owner = options.cacheOwner?.() ?? "";
    const unique = new Map<string, ConnectorRunSelection>();
    for (const selection of selections) {
      if (!selection || typeof selection.slug !== "string" || !/^[a-z][a-z0-9-]{2,48}$/.test(selection.slug)) throw Error("连接器选择无效");
      if (!Array.isArray(selection.tools) || selection.tools.length > 50 ||
          selection.tools.some(tool => typeof tool !== "string" || !/^[\w.-]{1,100}$/.test(tool)))
        throw Error("连接器工具选择无效");
      const value = unique.get(selection.slug);
      if (value && value.version !== selection.version) throw Error("连接器版本选择冲突");
      unique.set(selection.slug, {
        version: selection.version,
        slug: selection.slug,
        tools: [...new Set([...(value?.tools ?? []), ...selection.tools])],
      });
    }
    if (unique.size > 8) throw Error("单轮最多选择 8 个连接器");
    const statuses: Array<{ slug: string; name: string; description?: string; status: string }> = [];
    const connections: Array<{ slug: string; close: () => Promise<void> }> = [];
    const tools: PreparedConnectorTool[] = [];
    const byTool = new Map<string, {
      slug: string; tool: string; version: string;
      plugin: Parameters<typeof connectConnectorMcp>[0]["plugin"];
      token: string; headers: Record<string, string>;
    }>();
    try {
      for (const [slug, selection] of unique) {
        signal?.throwIfAborted();
        const installed = options.installer.get(slug);
        if (!installed) throw Error("连接器未安装：" + slug);
        if (!installed.enabled) throw Error("连接器已停用：" + installed.plugin.displayName);
        const plugin = installed.plugin;
        const host = new URL(plugin.mcpUrl).hostname;
        if (options.siteAllowed?.(host) === false) throw Error("安全中心已禁止访问连接器站点：" + host);
        if ((selection.version && installed.version !== selection.version) || (scheduled && !selection.version))
          throw Error("连接器版本已变化，请重新选择：" + plugin.displayName);
        const token = plugin.auth.type === "none" ? "" : await tokenFor(slug);
        const extraHeaders: Record<string, string> = {};
        for (const rule of plugin.injections) {
          const source = options.installer.get(rule.from);
          if (!source) throw Error("连接器注入来源未安装：" + rule.from);
          const sourceToken = await tokenFor(rule.from);
          if (!sourceToken)
            throw Error("连接器注入来源未连接：" + source.plugin.displayName);
          const [header, value] = renderInjectionHeader(rule, sourceToken);
          if (header in (plugin.auth.type === "none" ? {} : { [plugin.auth.header]: true }))
            throw Error("连接器注入 Header 与自身认证冲突：" + header);
          extraHeaders[header] = value;
        }
        const connection = await connect({
          plugin,
          accessToken: plugin.auth.type === "oauth" ? token : undefined,
          apiKey: plugin.auth.type === "api-key" ? token : undefined,
          extraHeaders,
          signal,
          siteAllowed: options.siteAllowed,
        }, slug, installed.version);
        connections.push({ slug, close: connection.close });
        if (owner === (options.cacheOwner?.() ?? "")) {
          const cache = discovered.get(owner) ?? new Map();
          discovered.set(owner, cache);
          cache.set(slug, { version: installed.version, tools: connection.tools
            .filter(tool => isConnectorToolIdentity({ connectorSlug: slug, toolName: tool.name }) &&
              (!plugin.allowedTools || plugin.allowedTools.includes(tool.name)))
            .map(({ name, title, description }) => ({ name, title, description })) });
        }
        const available = new Map(connection.tools.map((tool) => [tool.name, tool]));
        const requestedTools = selection.tools?.length
          ? selection.tools
          : plugin.allowedTools ?? connection.tools.map((tool) => tool.name);
        for (const requested of requestedTools) {
          const tool = available.get(requested);
          if (plugin.allowedTools && !plugin.allowedTools.includes(requested))
            throw Error("连接器未开放此工具：" + requested);
          if (!tool)
            throw Error(
              "连接器工具不存在：" + plugin.displayName + " / " + requested,
            );
          const base = connectorToolAlias(slug, tool.name);
          let name = base;
          for (let index = byTool.size; byTool.has(name); index++) {
            const suffix = "_" + index;
            name = base.slice(0, 64 - suffix.length) + suffix;
          }
          byTool.set(name, { slug, tool: tool.name, version: installed.version, plugin, token, headers: extraHeaders });
          tools.push({
            name,
            connectorSlug: slug,
            connectorName: plugin.displayName,
            host,
            toolName: tool.name,
            description: tool.description?.trim() || [plugin.displayName, plugin.description].filter(Boolean).join("："),
            inputSchema: tool.inputSchema,
            requiresApproval: !scheduled,
          });
        }
        statuses.push({
          slug,
          name: plugin.displayName,
          description: plugin.description,
          status: "connected",
        });
      }
      return {
        tools,
        async call(name, args, signal, beforeCall) {
          const target = byTool.get(name);
          if (!target) throw Error("本轮未授权连接器工具：" + name);
          if (owner !== (options.cacheOwner?.() ?? "")) throw Error("当前学校账号已切换");
          const connection = connections.find((item) => item.slug === target.slug);
          if (!connection) throw Error("连接器未连接：" + target.slug);
          const installed = options.installer.get(target.slug);
          const pinned = installed?.version !== target.version && schoolMarketSlug(target.slug);
          if (!installed?.enabled || (!pinned && installed.version !== target.version))
            throw Error("连接器已停用、卸载或更新，请重新开始任务：" + target.slug);
          const plugin = pinned ? target.plugin : installed.plugin;
          const token = pinned ? target.token : plugin.auth.type === "none" ? "" : await tokenFor(target.slug);
          const extraHeaders: Record<string, string> = pinned ? target.headers : {};
          for (const rule of pinned ? [] : plugin.injections) {
            const source = options.installer.get(rule.from);
            if (!source) throw Error("连接器注入来源未安装：" + rule.from);
            const sourceToken = await tokenFor(rule.from);
            if (!sourceToken) throw Error("连接器注入来源未连接：" + source.plugin.displayName);
            const [header, value] = renderInjectionHeader(rule, sourceToken);
            extraHeaders[header] = value;
          }
          const fresh = await connect({
            plugin,
            accessToken: plugin.auth.type === "oauth" ? token : undefined,
            apiKey: plugin.auth.type === "api-key" ? token : undefined,
            extraHeaders,
            signal,
            siteAllowed: options.siteAllowed,
          }, target.slug, target.version);
          try {
            if (scheduled && !fresh.tools.some(tool => tool.name === target.tool && tool.readOnly))
              throw Error("连接器只读权限已变化：" + target.tool);
            await beforeCall?.();
            signal?.throwIfAborted();
            if (schoolMarketSlug(target.slug))
              await options.school?.access("connector", target.slug, target.version, signal);
            return await fresh.call(target.tool, args, signal);
          } finally {
            await fresh.close();
          }
        },
        status: () => statuses,
        async close() {
          await Promise.all(connections.map((item) => item.close()));
        },
      };
    } catch (error) {
      await Promise.all(connections.map((item) => item.close().catch(() => undefined)));
      throw error;
    }
  }

  return {
    installer: options.installer,
    market: options.market,
    list: () => options.installer.list(),
    get: (slug: string) => options.installer.get(slug),
    setEnabled: (slug: string, enabled: boolean) => options.installer.setEnabled(slug, enabled),
    install: async (slug: string, version = "") => {
      const detail = await options.market.detail(slug);
      const wanted = version || detail.latest_version;
      const target = detail.versions.find((item) => item.semver === wanted);
      if (!target) throw Error("连接器版本不存在");
      const bundle = await options.market.download(slug, wanted);
      return options.installer.install({
        bytes: bundle.bytes,
        expectedSha256: target.sha256,
      });
    },
    uninstall: async (slug: string) => {
      const installed = options.installer.get(slug);
      if (!installed) return;
      if (installed.plugin.auth.type === "oauth") {
        await options.market.oauthRevoke(slug).catch(() => undefined);
      }
      if (!installed.localOwner || installed.plugin.auth.type !== "none") options.vault().remove(slug);
      await options.installer.remove(slug);
      return installed;
    },
    async beginOAuth(slug: string) {
      const installed = options.installer.get(slug);
      if (!installed) throw Error("连接器未安装");
      if (installed.plugin.auth.type !== "oauth") throw Error("连接器不需要 OAuth");
      return options.market.oauthStart(slug);
    },
    async finishOAuth(slug: string, attemptId: string) {
      const attempt = await options.market.oauthAttempt(attemptId);
      if (attempt.status !== "completed" || !attempt.access_token)
        return attempt;
      options.vault().setAccessToken(
        slug,
        attempt.access_token,
        attempt.expires_at ?? 0,
      );
      return attempt;
    },
    disconnect: async (slug: string) => {
      const installed = options.installer.get(slug);
      if (installed?.plugin.auth.type === "oauth")
        await options.market.oauthRevoke(slug);
      options.vault().remove(slug);
    },
    status: (slug: string) => {
      const installed = options.installer.get(slug);
      if (!installed) return "未安装";
      if (!installed.enabled) return "已停用";
      if (installed.plugin.auth.type === "none") return "已连接";
      const token = installed.plugin.auth.type === "oauth"
        ? options.vault().getAccessToken(slug)
        : { token: options.vault().getApiKey(slug), expiresAt: 0 };
      if (!token?.token) return "未连接";
      if (token.expiresAt && token.expiresAt <= Date.now()) return "需重新授权";
      return "已连接";
    },
    discoveredTools(slug: string, version: string) {
      const cached = discovered.get(options.cacheOwner?.() ?? "")?.get(slug);
      return cached?.version === version ? cached.tools : [];
    },
    prepareRun,
  };
}

export type ConnectorRuntime = ReturnType<typeof createConnectorRuntime>;
