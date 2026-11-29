import type {
  ConnectorMarketListInfo,
  ConnectorPluginInfo,
} from "../../packages/contracts";

export function ConnectorMarketView(props: {
  scope: "market" | "mine";
  signedIn: boolean;
  hasCatalogRows: boolean;
  query: string;
  installed: ConnectorPluginInfo[];
  market: ConnectorMarketListInfo | null;
  disabled: string[];
  busy: string | null;
  oauthBusy: string | null;
  error: string;
  onRefresh: () => void;
  onSettings: () => void;
  onBrowseMarket: () => void;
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
  const marketRows = (props.market?.items ?? []).slice(0, 50).filter((item) =>
    matches(item.display_name || item.name, item.description, item.category));
  if (marketScope && !props.signedIn) {
    return (
      <div className="cap-empty">
        <b>登录后可查看连接器市场</b>
        <button type="button" className="primary" onClick={props.onSettings}>去登录</button>
      </div>
    );
  }
  return (
    <section className="connector-market-view" aria-label={marketScope ? "连接器市场" : "我的连接器"}>
      {marketScope && <div className="dir-filters">
        <b>连接器市场</b>
        <button type="button" className="quiet" onClick={props.onRefresh}>
          刷新
        </button>
      </div>}
      {props.error && (
        <div className="cap-empty">
          <p role="alert">{props.error}</p>
          {/登录恩久账号|登录已失效/.test(props.error) && (
            <button type="button" className="primary" onClick={props.onSettings}>
              去登录
            </button>
          )}
        </div>
      )}
      {!marketScope && localRows.length > 0 && (
        <div className="cap-list">
          {localRows.map((item) => (
            <article className="cap-card connector-installed-card" key={item.slug}>
              <div className="cap-open">
                <span className="cap-glyph" aria-hidden="true">连</span>
                <span className="cap-body">
                  <b>{item.displayName}</b>
                  <small>{item.description || item.mcpUrl}</small>
                  <span className="cap-meta">
                    <span className="cap-tag">v{item.version}</span>
                    <span className="cap-added">{item.status}</span>
                  </span>
                </span>
              </div>
              <span className="cap-act">
                {item.authType !== "none" && item.status !== "已停用" && (
                  <button
                    type="button"
                    className="quiet"
                    disabled={Boolean(props.busy || props.oauthBusy)}
                    onClick={() =>
                      item.status === "已连接"
                        ? props.onDisconnect(item.slug)
                        : props.onConnect(item.slug, item.authType)
                    }
                  >
                    {props.oauthBusy === item.slug
                      ? "授权中…"
                      : item.status === "已连接"
                        ? "断开"
                        : "连接"}
                  </button>
                )}
                <button
                  type="button"
                  className="quiet"
                  disabled={Boolean(props.busy || props.oauthBusy)}
                  onClick={() => props.onEnable(item.slug, !item.enabled)}
                >
                  {item.enabled ? "停用" : "启用"}
                </button>
                <button
                  type="button"
                  className="quiet"
                  disabled={Boolean(props.busy || props.oauthBusy)}
                  onClick={() => props.onUninstall(item.slug)}
                >
                  卸载
                </button>
              </span>
            </article>
          ))}
        </div>
      )}
      {marketScope && marketRows.length > 0 && (
        <div className="cap-list">
          {marketRows.map((item) => {
            const local = installed.get(item.slug);
            const disabled = props.disabled.includes(item.slug);
            return (
              <article className="cap-card" key={"market-" + item.slug}>
                <div className="cap-open">
                  <span className="cap-glyph" aria-hidden="true">市</span>
                  <span className="cap-body">
                    <b>{item.display_name || item.name}</b>
                    <small>{item.description || item.category || "连接器"}</small>
                    <span className="cap-meta">
                      <span className="cap-tag">{item.category || "连接器"}</span>
                      <span className="cap-uses">
                        {disabled
                          ? "已被管理员停用"
                          : local
                            ? "已安装 · v" + local.version
                            : "v" + (item.latest_version || "—")}
                      </span>
                    </span>
                  </span>
                </div>
                <span className="cap-act">
                  {disabled ? (
                    <button type="button" className="quiet" disabled>已停用</button>
                  ) : local ? (
                    <span className="cap-added connector-installed-label">已安装</span>
                  ) : (
                    <button
                      type="button"
                      className="primary"
                      disabled={!item.latest_version || props.busy === item.slug}
                      onClick={() => props.onInstall(item.slug, item.latest_version)}
                    >
                      {props.busy === item.slug ? "安装中…" : "安装"}
                    </button>
                  )}
                </span>
              </article>
            );
          })}
        </div>
      )}
      {marketScope && !props.market && !props.error && (
        <p className="pickempty">正在读取连接器市场…</p>
      )}
      {!props.error && !props.hasCatalogRows && (marketScope ? props.market && !marketRows.length : !localRows.length) && (
        <div className="cap-empty">
          <b>{query ? "没有找到匹配的连接器" : marketScope ? "连接器市场暂无连接器" : "还没有已安装或已绑定的连接器"}</b>
          {!marketScope && !query && <button type="button" onClick={props.onBrowseMarket}>查看连接器市场</button>}
        </div>
      )}
    </section>
  );
}
