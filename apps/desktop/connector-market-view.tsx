import type {
  ConnectorMarketListInfo,
  ConnectorPluginInfo,
} from "../../packages/contracts";
import { EmptyState } from "./feedback";

function hueOf(value: string) {
  let hue = 0;
  for (const char of value) hue = (hue * 29 + char.charCodeAt(0)) % 360;
  return hue;
}
const tint = (value: string) => "hsl(" + hueOf(value) + " 45% 90%)";
const tintInk = (value: string) => "hsl(" + hueOf(value) + " 38% 33%)";

function ConnectorGlyph({ name }: { name: string }) {
  return (
    <span className="cap-glyph cap-glyph-letter" aria-hidden="true"
      style={{ background: tint(name), color: tintInk(name) }}>
      {name.slice(0, 1)}
    </span>
  );
}

export function ConnectorMarketView(props: {
  scope: "market" | "mine";
  signedIn: boolean;
  query: string;
  installed: ConnectorPluginInfo[];
  market: ConnectorMarketListInfo | null;
  disabled: string[];
  busy: string | null;
  oauthBusy: string | null;
  error: string;
  hasMore: boolean;
  moreBusy: boolean;
  onMore: () => void;
  onBrowseMarket: () => void;
  onOpen: (slug: string) => void;
  onInstall: (slug: string, version: string) => void;
  onUninstall: (slug: string) => void;
  onEnable: (slug: string, enabled: boolean) => void;
  onConnect: (slug: string, authType: ConnectorPluginInfo["authType"]) => void;
  onDisconnect: (slug: string) => void;
}) {
  const marketScope = props.scope === "market";
  const query = props.query.trim().toLowerCase();
  const matches = (...values: string[]) => values.join(" ").toLowerCase().includes(query);
  const installed = new Map(props.installed.map((item) => [item.slug, item]));
  const localRows = props.installed.filter((item) =>
    matches(item.displayName, item.description, item.category));
  // 已安装列表在本地筛；市场列表由服务端按关键词分页返回，本地不再筛
  const marketRows = props.market?.items ?? [];
  if (marketScope && !props.signedIn) return null;
  return (
    <section className="connector-market-view" aria-label={marketScope ? "连接器市场" : "我的连接器"}>
      {!marketScope && localRows.length > 0 && (
        <div className="cap-list">
          {localRows.map((item) => {
            const connected = item.status === "已连接";
            return (
              <article className="cap-card" key={item.slug}>
                <button type="button" className="cap-open" onClick={() => props.onOpen(item.slug)}>
                  <ConnectorGlyph name={item.displayName} />
                  <span className="cap-body">
                    <b>{item.displayName}</b>
                    <div className="cap-description">{item.description || item.mcpUrl}</div>
                    <span className="cap-meta">
                      <span className="cap-tag">v{item.version}</span>
                      {item.source === "local" && <span className="cap-tag">本地创建</span>}
                      <span className="cap-added">{item.status}</span>
                    </span>
                  </span>
                </button>
                <span className="cap-act">
                  {item.authType !== "none" && item.status !== "已停用" && (
                    <button
                      type="button"
                      className="cap-update"
                      disabled={Boolean(props.busy || props.oauthBusy)}
                      onClick={() =>
                        connected ? props.onDisconnect(item.slug) : props.onConnect(item.slug, item.authType)
                      }
                    >
                      {props.oauthBusy === item.slug ? "授权中…" : connected ? "断开" : "连接"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="cap-update"
                    disabled={Boolean(props.busy || props.oauthBusy)}
                    onClick={() => props.onEnable(item.slug, !item.enabled)}
                  >
                    {item.enabled ? "停用" : "启用"}
                  </button>
                  <button
                    type="button"
                    className="cap-update"
                    disabled={Boolean(props.busy || props.oauthBusy)}
                    onClick={() => props.onUninstall(item.slug)}
                  >
                    卸载
                  </button>
                </span>
              </article>
            );
          })}
        </div>
      )}
      {marketScope && marketRows.length > 0 && (
        <div className="cap-list">
          {marketRows.map((item) => {
            const local = installed.get(item.slug);
            const disabled = props.disabled.includes(item.slug);
            const name = item.display_name || item.name;
            return (
              <article className="cap-card" key={"market-" + item.slug}>
                <button type="button" className="cap-open" onClick={() => props.onOpen(item.slug)}>
                  <ConnectorGlyph name={name} />
                  <span className="cap-body">
                    <b>{name}</b>
                    <div className="cap-description">{item.description || item.category || "连接器"}</div>
                    <span className="cap-meta">
                      <span className="cap-tag">{item.category || "连接器"}</span>
                      {item.install_count > 0 && <span className="cap-uses">{item.install_count}</span>}
                      <span className={"cap-tag" + (local ? " installed" : "")}>
                        {disabled ? "已停用" : local ? "已安装" : "可安装"}
                      </span>
                      {local && <span className="cap-uses">v{local.version}</span>}
                    </span>
                  </span>
                </button>
                <span className="cap-act">
                  {disabled ? null : local ? (
                    <span className="cap-done cap-flat" title="已安装" aria-label="已安装">
                      ✓
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="cap-plus cap-flat"
                      title={props.busy === item.slug ? "安装中…" : "安装"}
                      aria-label="安装"
                      disabled={!item.latest_version || props.busy === item.slug}
                      onClick={() => props.onInstall(item.slug, item.latest_version)}
                    >
                      ＋
                    </button>
                  )}
                </span>
              </article>
            );
          })}
        </div>
      )}
      {marketScope && marketRows.length > 0 && props.hasMore && (
        <div className="cap-more">
          <button type="button" disabled={props.moreBusy} onClick={props.onMore}>
            {props.moreBusy ? "加载中…" : "加载更多"}
          </button>
        </div>
      )}
      {marketScope && !props.market && !props.error && (
        <EmptyState compact>正在读取连接器市场…</EmptyState>
      )}
      {!props.error && (marketScope ? props.market && !marketRows.length : !localRows.length) && (
        <EmptyState>
          <b>{query ? "没有找到匹配的连接器" : marketScope ? "连接器市场暂无连接器" : "还没有已安装或已绑定的连接器"}</b>
          {!marketScope && !query && <button type="button" onClick={props.onBrowseMarket}>查看连接器市场</button>}
        </EmptyState>
      )}
    </section>
  );
}
