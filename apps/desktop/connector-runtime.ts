import type { ConnectorInstaller } from "./connector-installer";
import type { ConnectorMarketService } from "./connector-market-service";
import type { ConnectorVault } from "./connector-vault";
import {
  renderInjectionHeader,
  type ConnectorPlugin,
} from "../../packages/connector-plugins";
import { connectConnectorMcp, type ConnectorTool } from "./connector-mcp";

export interface ConnectorRunSelection {
  slug: string;
  tools: string[];
}

export interface PreparedConnectorTool extends ConnectorTool {
  name: string;
  connectorSlug: string;
  toolName: string;
  requiresApproval: boolean;
}

export interface PreparedConnectorRun {
  tools: PreparedConnectorTool[];
  call: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<string>;
  status: () => Array<{ slug: string; name: string; status: string }>;
  close: () => Promise<void>;
}

const CONNECTOR_TOKEN_TTL = 60_000;

function toolName(slug: string, tool: string) {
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
}) {
  async function tokenFor(slug: string) {
    const plugin = options.installer.get(slug);
    if (!plugin) throw Error("连接器未安装：" + slug);
    const vault = options.vault();
    if (plugin.plugin.auth.type === "none") return "";
    if (plugin.plugin.auth.type === "api-key") {
      const key = vault.getApiKey(slug);
      if (!key) throw Error("连接器未配置 API Key：" + plugin.plugin.displayName);
      return key;
    }
    const current = vault.getAccessToken(slug);
    if (current && current.expiresAt > Date.now() + CONNECTOR_TOKEN_TTL)
      return current.token;
    try {
      const refreshed = await options.market.oauthRefresh(slug);
      vault.setAccessToken(slug, refreshed.access_token, refreshed.expires_at ?? 0);
      return refreshed.access_token;
    } catch {
      throw Error("连接器需要重新授权：" + plugin.plugin.displayName);
    }
  }

  async function prepareRun(selections: ConnectorRunSelection[]): Promise<PreparedConnectorRun> {
    const unique = new Map<string, ConnectorRunSelection>();
    for (const selection of selections) {
      if (!selection || !selection.slug) throw Error("连接器选择无效");
      if (!Array.isArray(selection.tools ?? []))
        throw Error("连接器工具选择无效");
      const value = unique.get(selection.slug);
      unique.set(selection.slug, {
        slug: selection.slug,
        tools: [...new Set([...(value?.tools ?? []), ...selection.tools])],
      });
    }
    if (unique.size > 8) throw Error("单轮最多选择 8 个连接器");
    const statuses: Array<{ slug: string; name: string; status: string }> = [];
    const connections: Array<{ slug: string; close: () => Promise<void> }> = [];
    const tools: PreparedConnectorTool[] = [];
    const byTool = new Map<string, { slug: string; tool: string }>();
    try {
      for (const [slug, selection] of unique) {
        const installed = options.installer.get(slug);
        if (!installed) throw Error("连接器未安装：" + slug);
        if (!installed.enabled) throw Error("连接器已停用：" + installed.plugin.displayName);
        const plugin = installed.plugin;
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
        const connection = await connectConnectorMcp({
          plugin,
          accessToken: plugin.auth.type === "oauth" ? token : undefined,
          apiKey: plugin.auth.type === "api-key" ? token : undefined,
          extraHeaders,
        });
        connections.push({ slug, close: connection.close });
        const available = new Map(connection.tools.map((tool) => [tool.name, tool]));
        const requestedTools = selection.tools?.length
          ? selection.tools
          : connection.tools.map((tool) => tool.name);
        for (const requested of requestedTools) {
          const tool = available.get(requested);
          if (!tool)
            throw Error(
              "连接器工具不存在：" + plugin.displayName + " / " + requested,
            );
          let name = toolName(slug, tool.name);
          if (byTool.has(name)) name = (name + "_" + byTool.size).slice(0, 64);
          byTool.set(name, { slug, tool: tool.name });
          tools.push({
            name,
            connectorSlug: slug,
            toolName: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            requiresApproval: true,
          });
        }
        statuses.push({ slug, name: plugin.displayName, status: "connected" });
      }
      return {
        tools,
        async call(name, args, signal) {
          const target = byTool.get(name);
          if (!target) throw Error("本轮未授权连接器工具：" + name);
          const connection = connections.find((item) => item.slug === target.slug);
          if (!connection) throw Error("连接器未连接：" + target.slug);
          const installed = options.installer.get(target.slug);
          if (!installed) throw Error("连接器已卸载：" + target.slug);
          const plugin = installed.plugin;
          const token = plugin.auth.type === "none" ? "" : await tokenFor(target.slug);
          const extraHeaders: Record<string, string> = {};
          for (const rule of plugin.injections) {
            const source = options.installer.get(rule.from);
            if (!source) throw Error("连接器注入来源未安装：" + rule.from);
            const sourceToken = await tokenFor(rule.from);
            if (!sourceToken) throw Error("连接器注入来源未连接：" + source.plugin.displayName);
            const [header, value] = renderInjectionHeader(rule, sourceToken);
            extraHeaders[header] = value;
          }
          const fresh = await connectConnectorMcp({
            plugin,
            accessToken: plugin.auth.type === "oauth" ? token : undefined,
            apiKey: plugin.auth.type === "api-key" ? token : undefined,
            extraHeaders,
          });
          try {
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
      options.vault().remove(slug);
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
    prepareRun,
  };
}

export type ConnectorRuntime = ReturnType<typeof createConnectorRuntime>;
