import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  CapabilityCatalog,
  ConnectorInfo,
  ConnectorMarketConfigInfo,
  ConnectorMarketListInfo,
  ConnectorPluginInfo,
  ExpertInfo,
  ExpertMarketItem,
  ExpertMarketDetail,
  ExpertMarketList,
  ExpertMarketRecommendation,
  SkillInfo,
} from "../../packages/contracts";
import { connectorStatus } from "./connector-view";
import { ConnectorMarketView } from "./connector-market-view";
import type { SkillMarketList } from "./skill-market-service";

export type MarketTab = "专家" | "技能" | "连接器";
export interface Detail {
  kind: "expert" | "skill" | "connector";
  id: string;
}

interface Row {
  id: string;
  name: string;
  domain: string;
  description: string;
  meta: string;
  status: string;
  active: boolean;
  owned?: boolean;
  kind: "expert" | "skill" | "connector";
  heat: number;
  bundle?: string;
  installed?: boolean;
  updateAvailable?: boolean;
  marketItem?: ExpertMarketItem;
}

const tabs: MarketTab[] = ["专家", "技能", "连接器"];
const subtitles: Record<MarketTab, string> = {
  专家: "专家是面向角色和业务的智能同事，聘用后即可直接开工。",
  技能: "技能让工作台具备完成特定任务的专业知识。",
  连接器: "连接器把校内业务系统安全地接入工作台。",
};
const placeholders: Record<MarketTab, string> = {
  专家: "搜索专家名称或业务领域",
  技能: "搜索技能名称或用途",
  连接器: "搜索业务系统或数据范围",
};
const createLabels: Record<Exclude<MarketTab, "连接器">, string> = {
  专家: "创建专家",
  技能: "创建技能",
};
const pageSize = 12;
const toolLabels: Record<string, string> = {
  list_materials: "列出资料",
  read_text: "读取文本",
  read_excel: "读取 Excel",
  knowledge_search: "企业知识检索",
  search_rules: "检索规则",
  read_rule: "读取规则原文",
  create_report: "生成 Markdown",
  create_word_report: "生成 Word",
  read_expert_resource: "读取专家资源",
  web_open: "打开网页",
  web_read: "读取页面",
  web_click: "点击查询",
  web_type: "填写筛选",
  web_login: "登录",
  web_wait_for_user: "人工验证",
  web_close: "关闭浏览器",
  github_list_repositories: "查看仓库列表",
  github_read_document: "读取选中的 README",
};
const toolText = (tools: string[]) =>
  tools.map((tool) => toolLabels[tool] ?? tool).join("、");

function hash(value: string) {
  let result = 17;
  for (const char of value) result = (result * 31 + char.charCodeAt(0)) % 9973;
  return result;
}
const heatOf = (id: string) => 20 + (hash(id) % 160);

function hueOf(value: string) {
  let hue = 0;
  for (const char of value) hue = (hue * 29 + char.charCodeAt(0)) % 360;
  return hue;
}
const tint = (value: string) => "hsl(" + hueOf(value) + " 45% 90%)";
const tintInk = (value: string) => "hsl(" + hueOf(value) + " 38% 33%)";

function CatalogGlyph(props: { name: string; kind: Row["kind"] }) {
  if (props.kind === "connector")
    return (
      <span
        className="cap-glyph cap-glyph-letter"
        style={{ background: tint(props.name), color: tintInk(props.name) }}
        aria-hidden="true"
      >
        {props.name.slice(0, 1)}
      </span>
    );
  const chart = /学时|数据|质量|达成|分析|复核/.test(props.name);
  return (
    <span
      className="cap-glyph"
      style={{ background: tint(props.name), color: tintInk(props.name) }}
      aria-hidden="true"
    >
      {props.kind === "skill" ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7z" />
          <path d="m18 16 .7 2.3L21 19l-2.3.7L18 22l-.7-2.3L15 19l2.3-.7z" />
        </svg>
      ) : chart ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M4 20h16" />
          <path d="M6 17v-5M12 17V7M18 17v-9" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5" />
          <path d="M8 13h6M8 17h4" />
        </svg>
      )}
    </span>
  );
}

function statusPill(text: string, active: boolean) {
  return (
    <span className={"cap-status" + (active ? " on" : "")}>
      {text}
    </span>
  );
}

export function CapabilityDirectory(props: {
  catalog: CapabilityCatalog;
  tab: MarketTab;
  onTabChange: (tab: MarketTab) => void;
  detail: Detail | null;
  onDetail: (value: Detail | null) => void;
  onRealHire: (id: string, hired: boolean) => Promise<unknown>;
  onUseExpert: (id: string, sample?: string) => Promise<void>;
  onUseSkill: (id: string) => void;
  onUseConnector: (id: string) => void;
  onConnectorAction: (action: "authorize" | "test" | "disconnect", id: string) => void;
  connectorPending: boolean;
  connectorMessage: string;
  onSkillPackage: (action: "import" | "import-directory" | "export" | "install" | "disable" | "enable" | "uninstall", id?: string) => Promise<boolean>;
  market: ExpertMarketList | null;
  marketDetail: ExpertMarketDetail | null;
  recommendations: ExpertMarketRecommendation[];
  skillMarket: SkillMarketList | null;
  skillMarketStatus: Array<{ slug: string; version: string }>;
  skillMarketDisabled: string[];
  skillMarketBusy: string | null;
  skillMarketError: string;
  onSkillMarketRefresh: () => void;
  onSkillMarketInstall: (slug: string, version: string) => Promise<void>;
  onSkillMarketUninstall: (slug: string, version: string) => Promise<void>;
  connectorSignedIn: boolean;
  connectorPlugins: ConnectorPluginInfo[];
  connectorMarket: ConnectorMarketListInfo | null;
  connectorMarketConfig: ConnectorMarketConfigInfo | null;
  connectorMarketBusy: string | null;
  connectorMarketError: string;
  connectorOAuthBusy: string | null;
  onConnectorMarketRefresh: () => void;
  onConnectorInstall: (slug: string, version: string) => Promise<void>;
  onConnectorUninstall: (slug: string) => Promise<void>;
  onConnectorEnable: (slug: string, enabled: boolean) => void;
  onConnectorConnect: (slug: string, authType: ConnectorPluginInfo["authType"]) => void;
  onConnectorDisconnect: (slug: string) => void;
  marketBusy: string | null;
  onMarketInstall: (bundle: string, version?: string) => Promise<void>;
  onMarketUpdate: (id: string) => Promise<void>;
  onMarketUninstall: (id: string) => Promise<void>;
  onMarketRefresh: () => void;
  onMarketDetail: (bundle: string) => void;
  onMarketShareInstall: (code: string) => Promise<void>;
  onMarketShare: (id: string) => Promise<void>;
  onMarketPublish: (id: string, version: string, changelog: string) => Promise<void>;
  onOpenDraft: (id: string) => void;
  onSettings: () => void;
  errorText: (error: unknown, fallback?: string) => string;
  onCreate: (tab: Exclude<MarketTab, "连接器">) => void;
}) {
  const tab = props.tab;
  const [scope, setScope] = useState<"market" | "mine">("market");
  const [toast, setToast] = useState<{ text: string; id: number; error?: boolean } | null>(null);
  const toastId = useRef(0);
  const [expertBusy, setExpertBusy] = useState<string | null>(null);
  const [skillBusy, setSkillBusy] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareCode, setShareCode] = useState("");
  const [sort, setSort] = useState<"综合" | "最热" | "最新">("综合");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [shown, setShown] = useState(pageSize);

  useEffect(() => {
    setScope("market");
    setQuery("");
    setFilter("");
    setShown(pageSize);
  }, [props.tab]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!props.detail) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") props.onDetail(null);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [props.detail]);

  const rows = useMemo<Row[]>(() => {
    if (tab === "专家") {
      const marketItems = props.market?.items ?? [];
      const installed = new Map(
        props.catalog.experts
          .filter((expert) => expert.kind === "market")
          .map((expert) => [expert.bundle ?? "", expert]),
      );
      const remote = marketItems
        .filter((item) => !installed.has(item.bundle))
        .map((item) => ({
          id: "market-" + item.bundle,
          name: item.display_name,
          domain: item.profession || item.category || "市场专家",
          description: item.description,
          meta: item.latest_version ? "v" + item.latest_version : "",
          status: item.access_kind === "paid" || item.access_kind === "subscription"
            ? "需授权"
            : "可安装",
          active: false,
          owned: false,
          kind: "expert" as const,
          heat: item.install_count,
          bundle: item.bundle,
          installed: false,
          marketItem: item,
        }));
      return [
        ...props.catalog.experts.map((expert) => ({
          id: expert.id,
          name: expert.name,
          domain: expert.domain,
          description: expert.description,
          meta: expert.version,
          status: expert.hired
            ? "已聘用"
            : expert.kind === "market"
              ? "已安装"
              : expert.kind === "custom"
                ? "已解聘"
                : "可聘用",
          active: expert.hired,
          owned: expert.kind === "custom" || expert.kind === "market",
          kind: "expert" as const,
          heat: heatOf(expert.id),
          bundle: expert.bundle,
          installed: expert.kind !== "market" ? undefined : true,
          updateAvailable:
            expert.kind === "market" && expert.bundle
              ? Boolean(
                  marketItems.find((item) => item.bundle === expert.bundle)?.latest_version &&
                  marketItems.find((item) => item.bundle === expert.bundle)?.latest_version !== expert.enabledVersion,
                )
              : false,
          marketItem: expert.bundle
            ? marketItems.find((item) => item.bundle === expert.bundle)
            : undefined,
        })),
        ...remote,
      ];
    }
    if (tab === "技能")
      return props.catalog.skills.map((skill) => ({
        id: skill.id,
        name: skill.name,
        domain: skill.category,
        description: skill.description,
        meta: skill.category,
        status: skill.installed ? "已安装" : skill.disabled ? "已停用" : "未安装",
        active: skill.installed,
        owned: skill.source === "user",
        kind: "skill",
        heat: heatOf(skill.id),
      }));
    return props.catalog.connectors.map((connector) => ({
      id: connector.id,
      name: connector.name,
      domain: connector.system,
      description: connector.description,
      meta: connector.scope,
      status: connectorStatus(connector),
      active: connector.bound,
      kind: "connector",
      heat: heatOf(connector.id),
    }));
  }, [props.catalog, tab]);

  const filters = useMemo(
    () => [...new Set(rows.map((row) => row.domain))],
    [rows],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = rows.filter(
      (row) =>
        (scope === "market" || row.active || row.owned) &&
        (!q ||
          [row.name, row.description, row.domain].join(" ").toLowerCase().includes(q)) &&
        (!filter || row.domain === filter),
    );
    if (tab !== "连接器" && sort === "最热") list = [...list].sort((a, b) => b.heat - a.heat);
    if (tab !== "连接器" && sort === "最新") list = [...list].reverse();
    return list;
  }, [rows, scope, query, filter, sort, tab]);

  const skillDrafts = tab === "技能" ? props.catalog.skillDrafts ?? [] : [];
  const visibleDrafts = scope === "mine" ? skillDrafts : [];
  const skillMarketTotal = tab === "技能" ? props.skillMarket?.total ?? 0 : 0;
  const counts = {
    market: tab === "连接器" ? rows.length + (props.connectorMarket?.total ?? 0) : rows.length || skillMarketTotal,
    mine: rows.filter((row) => row.active || row.owned).length +
      (tab === "连接器" ? props.connectorPlugins.length : skillDrafts.length),
  };
  const shownRows = tab === "连接器" && scope === "market" && !props.connectorSignedIn ? [] : filtered;
  const emptyTitle =
    query.trim() || filter
      ? tab === "技能" ? "没有找到匹配的技能" : "没有找到匹配的能力"
      : tab === "技能" && scope === "market"
        ? "暂无技能"
        : scope === "mine"
          ? tab === "专家" ? "还没有可用专家" : `还没有${tab === "技能" ? "安装" : "绑定"}${tab}`
          : "没有找到匹配的能力";

  const switchTab = (next: MarketTab) => {
    props.onTabChange(next);
    setQuery("");
    setFilter("");
    setShown(pageSize);
    props.onDetail(null);
  };
  const switchScope = (next: "market" | "mine") => {
    setScope(next);
    setFilter("");
    setShown(pageSize);
  };

  const realExpert = (id: string) => props.catalog.experts.find((item) => item.id === id);
  const realSkill = (id: string) => props.catalog.skills.find((item) => item.id === id);
  const realConnector = (id: string) =>
    props.catalog.connectors.find((item) => item.id === id);

  const activeDetail = props.detail;
  const activeExpert = activeDetail?.kind === "expert" ? realExpert(activeDetail.id) : undefined;
  const activeMarketItem = activeDetail?.kind === "expert"
    ? props.market?.items.find((item) => "market-" + item.bundle === activeDetail.id)
    : undefined;
  const showToast = (text: string, error = false) =>
    setToast({ text, id: ++toastId.current, error });

  const quickActionTitle = (row: Row) => {
    if (row.active) {
      if (row.kind === "expert") return "解聘";
      if (row.kind === "skill") return "已安装";
      return "已连接，解绑请到设置 → 连接";
    }
    if (row.kind === "expert") {
      if (row.installed === false) return row.status === "需授权" ? "安装（需授权）" : "安装专家";
      if (row.updateAvailable) return "更新专家";
      return "聘用专家";
    }
    if (row.kind === "skill") return row.status === "已停用" ? "重新启用" : "安装技能";
    return "连接系统";
  };

  const runExpertAction = async (id: string, action: "hire" | "use", sample?: string) => {
    if (expertBusy) return;
    setExpertBusy(id);
    try {
      const expert = realExpert(id);
      if (action === "hire") {
        const next = !expert?.hired;
        await props.onRealHire(id, next);
        showToast(next ? "已聘用，专家会出现在新建任务列表" : "已解聘，可随时重新聘用");
      } else {
        if (expert && !expert.hired) await props.onRealHire(id, true);
        await props.onUseExpert(id, sample);
      }
    } catch (cause) {
      showToast(props.errorText(cause, "专家操作失败，请重试"), true);
    } finally {
      setExpertBusy(null);
    }
  };

  const runSkillPackage = async (
    action: "import" | "import-directory" | "export" | "install" | "disable" | "enable" | "uninstall",
    id?: string,
  ) => {
    if (skillBusy) return false;
    setSkillBusy(id ?? action);
    try {
      const ok = await props.onSkillPackage(action, id);
      if (ok) {
        const message = action === "uninstall" ? "技能已卸载"
          : action === "disable" ? "技能已停用，包和版本仍保留"
          : action === "install" || action === "enable" ? "技能已启用"
          : action === "export" ? "技能包已导出"
          : "技能草稿已创建，请在对话中确认安装";
        showToast(message);
        if (action === "uninstall") props.onDetail(null);
      }
      return ok;
    } catch (cause) {
      showToast(props.errorText(cause, "技能操作失败，请检查文件后重试"), true);
      return false;
    } finally {
      setSkillBusy(null);
    }
  };

  const runMarketInstall = async (bundle: string, version?: string) => {
    if (props.marketBusy) return;
    try {
      await props.onMarketInstall(bundle, version);
      showToast("已安装并聘用，专家会出现在新建任务列表");
    } catch (cause) {
      showToast(props.errorText(cause, "安装失败，请重试"), true);
    }
  };
  const submitShareCode = async () => {
    const code = shareCode.trim().toUpperCase();
    if (!code) return;
    try {
      await props.onMarketShareInstall(code);
      setShareCode("");
      setShareOpen(false);
      showToast("已通过分享码安装专家");
    } catch (cause) {
      showToast(props.errorText(cause, "分享码安装失败，请重试"), true);
    }
  };

  const quickAction = (row: Row) => {
    if (row.kind === "expert") {
      if (row.installed === false && row.bundle) {
        void runMarketInstall(row.bundle);
        return;
      }
      void runExpertAction(row.id, "hire");
      return;
    }
    props.onDetail({ kind: row.kind, id: row.id });
  };

  return (
    <section className="directory">
      <div className="dir-head">
        <div>
          <nav className="dir-tabs" aria-label="能力分类">
            {tabs.map((item) => (
              <button
                type="button"
                key={item}
                className={tab === item ? "on" : ""}
                onClick={() => switchTab(item)}
              >
                {item}
              </button>
            ))}
          </nav>
          <p className="dir-sub">{subtitles[tab]}</p>
        </div>
        <div className="dir-head-actions">
          <label className="search-box">
            <span>⌕</span>
            <input
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setShown(pageSize);
              }}
              placeholder={placeholders[tab]}
              aria-label={placeholders[tab]}
            />
          </label>
          {tab === "技能" && (
            <>
              <button type="button" disabled={Boolean(skillBusy)} onClick={() => void runSkillPackage("import")}>导入技能</button>
              <button type="button" disabled={Boolean(skillBusy)} onClick={() => void runSkillPackage("import-directory")}>导入目录</button>
            </>
          )}
          {tab === "专家" && (
            <button type="button" onClick={() => setShareOpen((value) => !value)}>分享码安装</button>
          )}
          <button type="button" className="primary" onClick={() => tab === "连接器" ? props.onSettings() : props.onCreate(tab)}>
            {tab === "连接器" ? "恩久账号" : "＋ " + createLabels[tab]}
          </button>
        </div>
      </div>

      <div className="dir-scope">
        {tab === "专家" && shareOpen && (
          <div className="share-code-row">
            <input
              value={shareCode}
              maxLength={32}
              placeholder="输入 8 位分享码"
              aria-label="专家分享码"
              onChange={(event) => setShareCode(event.target.value.toUpperCase())}
              onKeyDown={(event) => {
                if (event.key === "Enter") void submitShareCode();
              }}
            />
            <button type="button" className="primary" onClick={() => void submitShareCode()}>安装</button>
            <button type="button" className="quiet" onClick={() => { setShareOpen(false); setShareCode(""); }}>取消</button>
          </div>
        )}
        <div className="scope-buttons">
          <button
            type="button"
            className={scope === "market" ? "on" : ""}
            onClick={() => switchScope("market")}
          >
            {tab}市场 <b>{counts.market}</b>
          </button>
          <button
            type="button"
            className={scope === "mine" ? "on" : ""}
            onClick={() => switchScope("mine")}
          >
            我的{tab} <b>{counts.mine}</b>
          </button>
          {tab === "专家" && (
            <button type="button" className="quiet" onClick={() => props.onMarketRefresh()}>
              刷新市场
            </button>
          )}
          {tab === "技能" && (
            <button type="button" className="quiet" onClick={props.onSkillMarketRefresh}>
              刷新远程市场
            </button>
          )}
        </div>
        {tab !== "连接器" && (
          <div className="sort-buttons" role="group" aria-label="排序">
            <span>排序</span>
            {(["综合", "最热", "最新"] as const).map((item) => (
              <button
                type="button"
                key={item}
                className={sort === item ? "on" : ""}
                onClick={() => {
                  setSort(item);
                  setShown(pageSize);
                }}
              >
                {item}
              </button>
            ))}
          </div>
        )}
      </div>

      {tab === "专家" && scope === "market" && props.recommendations.length > 0 && (
        <div className="market-recommend" aria-label="推荐专家">
          <span>推荐</span>
          {props.recommendations.slice(0, 3).map((item) => (
            <button
              type="button"
              key={item.bundle}
              onClick={() => {
                props.onMarketDetail(item.bundle);
                props.onDetail({ kind: "expert", id: "market-" + item.bundle });
              }}
            >
              <b>{item.display_name}</b>
              <small>{item.reason || "编辑推荐"}</small>
            </button>
          ))}
        </div>
      )}

      {tab !== "连接器" && scope === "market" && (
        <div className="dir-filters">
          {["", ...filters].map((item) => (
            <button
              type="button"
              key={item || "all"}
              className={filter === item ? "on" : ""}
              onClick={() => {
                setFilter(item);
                setShown(pageSize);
              }}
            >
              {item || "全部"}
            </button>
          ))}
        </div>
      )}

      {tab === "连接器" && (
        <ConnectorMarketView
          scope={scope}
          signedIn={props.connectorSignedIn}
          hasCatalogRows={shownRows.length > 0}
          query={query}
          installed={props.connectorPlugins}
          market={props.connectorMarket}
          disabled={props.connectorMarketConfig?.disabled ?? []}
          busy={props.connectorMarketBusy}
          oauthBusy={props.connectorOAuthBusy}
          error={props.connectorMarketError}
          onRefresh={props.onConnectorMarketRefresh}
          onSettings={props.onSettings}
          onBrowseMarket={() => switchScope("market")}
          onInstall={(slug, version) => {
            void props.onConnectorInstall(slug, version);
          }}
          onUninstall={(slug) => {
            void props.onConnectorUninstall(slug);
          }}
          onEnable={props.onConnectorEnable}
          onConnect={props.onConnectorConnect}
          onDisconnect={(slug) => {
            void props.onConnectorDisconnect(slug);
          }}
        />
      )}

      {tab === "技能" && scope === "market" && (
        <section className="skill-market-panel" aria-label="远程技能市场">
          <div className="dir-filters">
            <b>远程技能市场</b>
            <span>安装后进入全局技能目录</span>
          </div>
          {props.skillMarketError ? (
            <p className="pickempty">
              {props.skillMarketError}
              {/登录恩久账号/.test(props.skillMarketError) && (
                <button type="button" className="quiet" onClick={props.onSettings}>
                  去登录
                </button>
              )}
            </p>
          ) : !props.skillMarket?.items.length ? (
            <p className="pickempty">远程市场暂无技能</p>
          ) : (
            <div className="cap-list">
              {props.skillMarket.items.slice(0, 20).map((item) => {
                const installed = props.skillMarketStatus.find((row) => row.slug === item.slug);
                const disabled = props.skillMarketDisabled.includes(item.slug);
                return (
                  <article className="cap-card" key={item.slug}>
                    <div className="cap-open">
                      <CatalogGlyph name={item.name} kind="skill" />
                      <span className="cap-body">
                        <b>{item.name}</b>
                        <small>{item.description || item.category || "远程技能"}</small>
                        <span className="cap-meta">
                          <span className="cap-tag">{item.category || "技能"}</span>
                          <span className="cap-uses">
                            {disabled
                              ? "已被管理员停用"
                              : installed
                                ? "已安装 · v" + installed.version
                                : "v" + (item.latest_version || "—")}
                          </span>
                        </span>
                      </span>
                    </div>
                    <span className="cap-act">
                      {disabled ? (
                        <button type="button" className="quiet" disabled>已停用</button>
                      ) : installed ? (
                        <button
                          type="button"
                          className="quiet"
                          disabled={props.skillMarketBusy === item.slug}
                          onClick={() => void props.onSkillMarketUninstall(item.slug, installed.version)}
                        >
                          卸载
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="primary"
                          disabled={!item.latest_version || props.skillMarketBusy === item.slug}
                          onClick={() => void props.onSkillMarketInstall(item.slug, item.latest_version)}
                        >
                          {props.skillMarketBusy === item.slug ? "安装中…" : "安装"}
                        </button>
                      )}
                    </span>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {visibleDrafts.length > 0 && (
        <div className="draft-list">
          {visibleDrafts.map((draft) => (
            <article className="cap-card draft-card" key={draft.id}>
              <button
                type="button"
                className="cap-open"
                onClick={() => props.onOpenDraft(draft.id)}
              >
                <span className="cap-glyph cap-glyph-draft" aria-hidden="true">
                  草
                </span>
                <span className="cap-body">
                  <b>{draft.name || "未命名" + tab}</b>
                  <small>
                    {draft.description || "尚未填写简介，继续创建后可试运行。"}
                  </small>
                  <span className="cap-meta">
                    <span className="cap-tag">创建草稿</span>
                    <span className="cap-uses">
                      r{draft.revision}
                      {draft.baseVersion ? " · 基于 v" + draft.baseVersion : ""}
                    </span>
                  </span>
                </span>
              </button>
              <span className="cap-act">
                <button
                  type="button"
                  className="cap-plus"
                  title="继续创建"
                  aria-label="继续创建"
                  onClick={() => props.onOpenDraft(draft.id)}
                >
                  继续
                </button>
              </span>
            </article>
          ))}
        </div>
      )}

      {shownRows.length > 0 ? (
        <>
          <div className="cap-list">
            {shownRows.slice(0, shown).map((row) => (
              <article className="cap-card" key={row.id}>
                <button
                  type="button"
                  className="cap-open"
                  onClick={() =>
                    props.onDetail({
                      kind: row.kind,
                      id: row.id,
                    })
                  }
                >
                  <CatalogGlyph name={row.name} kind={row.kind} />
                  <span className="cap-body">
                    <b>{row.name}</b>
                    <small>{row.description}</small>
                    <span className="cap-meta">
                      <span className="cap-tag">{row.domain}</span>
                      <span className="cap-uses">
                        {row.kind === "connector"
                          ? row.meta
                          : row.heat + " 人使用"}
                      </span>
                      {row.kind === "expert" && row.marketItem && (
                        <span className="cap-tag">{row.status}</span>
                      )}
                      {row.kind === "skill" && row.status === "已停用" && (
                        <span className="cap-tag">{row.status}</span>
                      )}
                      {row.kind === "connector" && row.status === "不可用" && (
                        <span className="cap-tag">{row.status}</span>
                      )}
                      {row.active && !(row.kind === "connector" && row.status === "不可用") && (
                        <span className="cap-added">{row.status}</span>
                      )}
                    </span>
                  </span>
                </button>
                <span className="cap-act">
                  {row.kind === "expert" && row.updateAvailable && (
                    <button
                      type="button"
                      className="cap-update"
                      disabled={props.marketBusy === row.id}
                      onClick={() => void props.onMarketUpdate(row.id)}
                    >
                      更新
                    </button>
                  )}
                  {row.active ? (
                    row.kind === "expert" ? (
                      <button
                        type="button"
                        className="cap-done cap-flat"
                        title={quickActionTitle(row)}
                        aria-label={quickActionTitle(row)}
                        disabled={expertBusy === row.id}
                        onClick={() => quickAction(row)}
                      >
                        ✓
                      </button>
                    ) : (
                      <span className="cap-done cap-flat" title={quickActionTitle(row)}>
                        ✓
                      </span>
                    )
                  ) : (
                    <button
                      type="button"
                      className="cap-plus cap-flat"
                      title={quickActionTitle(row)}
                      aria-label={quickActionTitle(row)}
                      disabled={expertBusy === row.id}
                      onClick={() => quickAction(row)}
                    >
                      ＋
                    </button>
                  )}
                </span>
              </article>
            ))}
          </div>
          {shownRows.length > shown && (
            <div className="cap-more">
              <button type="button" onClick={() => setShown((value) => value + pageSize)}>
                加载更多 · 还有 {shownRows.length - shown} 个
              </button>
            </div>
          )}
        </>
      ) : tab !== "连接器" && visibleDrafts.length === 0 && !(tab === "技能" && scope === "market" && (props.skillMarket?.items.length ?? 0) > 0) ? (
        <div className="cap-empty">
          <b>{emptyTitle}</b>
          <small>找不到合适的，也可以自己创建一个。</small>
          <button type="button" className="primary" onClick={() => props.onCreate(tab)}>
            {createLabels[tab]}
          </button>
        </div>
      ) : null}

      {activeDetail && (
        <div
          className="drawer-mask"
          onClick={(event) => {
            if (event.target === event.currentTarget) props.onDetail(null);
          }}
        >
          <aside className="cap-drawer" role="dialog" aria-label="能力详情">
            <div className="drawer-title">
              <h2>{
                activeDetail.kind === "expert"
                  ? "专家详情"
                  : activeDetail.kind === "skill"
                    ? "技能详情"
                    : "连接器详情"
              }</h2>
              <button type="button" onClick={() => props.onDetail(null)} aria-label="关闭">
                ×
              </button>
            </div>
            {activeDetail.kind === "expert" && (
              activeExpert ? (
                <ExpertDetail
                  expert={activeExpert}
                  market={activeMarketItem && activeExpert.kind === "market" ? {
                    latestVersion: activeMarketItem.latest_version,
                    updateAvailable: activeMarketItem.latest_version !== "" && activeMarketItem.latest_version !== activeExpert.enabledVersion,
                    pending: props.marketBusy === activeExpert.id,
                    onUpdate: () => props.onMarketUpdate(activeExpert.id),
                    onUninstall: () => props.onMarketUninstall(activeExpert.id),
                    onShare: () => props.onMarketShare(activeExpert.id),
                  } : undefined}
                  onPublish={activeExpert.kind === "custom" && !activeMarketItem
                    ? (version, changelog) => props.onMarketPublish(activeExpert.id, version, changelog)
                    : undefined}
                  skillNames={Object.fromEntries(
                    props.catalog.skills.map((item) => [item.id, item.name]),
                  )}
                  connectorNames={Object.fromEntries(
                    props.catalog.connectors.map((item) => [item.id, item.name]),
                  )}
                  hired={Boolean(activeExpert.hired)}
                  pending={expertBusy === activeDetail.id}
                  onHire={() => runExpertAction(activeDetail.id, "hire")}
                  onUse={(sample) => runExpertAction(activeDetail.id, "use", sample)}
                />
              ) : activeMarketItem ? (
                <MarketExpertDetail
                  item={activeMarketItem}
                  detail={props.marketDetail?.bundle === activeMarketItem.bundle ? props.marketDetail : null}
                  pending={props.marketBusy === activeMarketItem.bundle}
                  onInstall={() => runMarketInstall(
                    activeMarketItem.bundle,
                    props.marketDetail?.bundle === activeMarketItem.bundle
                      ? props.marketDetail.latest_version
                      : activeMarketItem.latest_version,
                  )}
                />
              ) : null
            )}
            {activeDetail.kind === "skill" && (
              <SkillDetail
                skill={realSkill(activeDetail.id)}
                expertNames={Object.fromEntries(
                  props.catalog.experts.map((item) => [item.id, item.name]),
                )}
                installed={Boolean(realSkill(activeDetail.id)?.installed)}
                disabled={Boolean(realSkill(activeDetail.id)?.disabled)}
                pending={skillBusy === activeDetail.id}
                onUse={() => props.onUseSkill(activeDetail.id)}
                onPackage={(action) =>
                  runSkillPackage(action, realSkill(activeDetail.id)?.packageId)
                }
              />
            )}
            {activeDetail.kind === "connector" && (
              <ConnectorDetail
                connector={realConnector(activeDetail.id)}
                onUse={() => props.onUseConnector(activeDetail.id)}
                pending={props.connectorPending}
                message={props.connectorMessage}
                onAction={(action) => props.onConnectorAction(action, activeDetail.id)}
                dependents={[...props.catalog.experts, ...props.catalog.skills]
                  .filter((item) => "connectors" in item && item.connectors?.includes(activeDetail.id))
                  .map((item) => item.name)}
              />
            )}
          </aside>
        </div>
      )}
      {toast && (
        <div className={"cap-toast" + (toast.error ? " error" : "")} role="status">
          <span className="cap-toast-ok" aria-hidden="true">{toast.error ? "!" : "✓"}</span>
          {toast.text}
        </div>
      )}
    </section>
  );
}

function DetailHero(props: {
  name: string;
  meta: string;
  description: string;
  status: string;
  active: boolean;
}) {
  return (
    <>
      <div className="drawer-hero">
        <span className="drawer-icon">{props.name.slice(0, 1)}</span>
        <div>
          <h3>{props.name}</h3>
          <p>{props.meta}</p>
          <div className="drawer-badges">
            {statusPill(props.status, props.active)}
            <span>本校发布</span>
          </div>
        </div>
      </div>
      <p className="drawer-lead">{props.description}</p>
    </>
  );
}

function Section(props: { n: string; title: string; children: ReactNode }) {
  return (
    <section className="drawer-section">
      <h4>
        <em>{props.n}</em>
        {props.title}
      </h4>
      {props.children}
    </section>
  );
}

function Specs({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="drawer-specs">
      {rows.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ExpertDetail(props: {
  expert?: ExpertInfo;
  market?: {
    latestVersion: string;
    updateAvailable: boolean;
    pending: boolean;
    onUpdate: () => Promise<void>;
    onUninstall: () => Promise<void>;
    onShare: () => Promise<void>;
  };
  onPublish?: (version: string, changelog: string) => Promise<void>;
  skillNames: Record<string, string>;
  connectorNames: Record<string, string>;
  hired: boolean;
  pending: boolean;
  onHire: () => Promise<void>;
  onUse: (sample?: string) => Promise<void>;
}) {
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishVersion, setPublishVersion] = useState("1.0.0");
  const [publishNote, setPublishNote] = useState("");
  const [publishBusy, setPublishBusy] = useState(false);
  if (!props.expert) return null;
  const expert = props.expert;
  return (
    <>
      <DetailHero
        name={expert.name}
        meta={`${expert.domain} · ${expert.version}${expert.kind === "custom" ? " · 自定义" : expert.kind === "market" ? " · 专家市场" : ""}`}
        description={expert.description}
        status={props.hired ? "已聘用" : expert.kind === "market" ? "已安装" : expert.kind === "custom" ? "已解聘" : "可聘用"}
        active={props.hired}
      />
      <Section n="1" title="你可以这样用它">
        {expert.samples.length ? (
          expert.samples.map((sample) => (
            <button
              type="button"
              className="drawer-prompt"
              key={sample}
              onClick={() => props.onUse(sample)}
            >
              <span>→</span>
              {sample}
            </button>
          ))
        ) : (
          <div className="drawer-note">这个专家还没有示例要求。</div>
        )}
      </Section>
      <Section n="2" title="本次能力">
        <div className="drawer-chips">
          {expert.skills.map((id) => (
            <span key={id}>技能 · {props.skillNames[id] ?? id}</span>
          ))}
          {expert.packageSkills.map((skill) => (
            <span key={skill.id}>随包技能 · {skill.name}</span>
          ))}
          {expert.skillRefs?.map((skill) => (
            <span key={skill.id}>
              {skill.name} · v{skill.version} · {skill.loading === "required" ? "必用" : "按需"}
            </span>
          ))}
          {expert.connectors.map((id) => (
            <span key={id}>连接器 · {props.connectorNames[id] ?? id}</span>
          ))}
        </div>
      </Section>
      <Section n="3" title="交付与验收">
        <Specs
          rows={[
            ["典型输入", expert.input],
            ["交付输出", expert.output],
            ["验收口径", expert.acceptance],
          ]}
        />
      </Section>
      <div className="drawer-foot">
        {props.market?.updateAvailable && (
          <button
            type="button"
            disabled={props.market.pending}
            onClick={() => void props.market!.onUpdate()}
          >
            更新到 v{props.market.latestVersion}
          </button>
        )}
        {props.market && (
          <>
            <button
              type="button"
              disabled={props.market.pending}
              onClick={() => void props.market!.onShare()}
            >
              分享码
            </button>
            <button
              type="button"
              className="quiet"
              disabled={props.market.pending}
              onClick={() => void props.market!.onUninstall()}
            >
              卸载
            </button>
          </>
        )}
        {props.onPublish && publishOpen && (
          <div className="publish-form">
            <label>
              版本
              <input
                value={publishVersion}
                maxLength={32}
                placeholder="1.0.0"
                onChange={(event) => setPublishVersion(event.target.value)}
              />
            </label>
            <label>
              版本说明
              <input
                value={publishNote}
                maxLength={200}
                placeholder="本次发布的主要内容"
                onChange={(event) => setPublishNote(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="primary"
              disabled={publishBusy}
              onClick={async () => {
                setPublishBusy(true);
                try {
                  await props.onPublish!(publishVersion.trim(), publishNote.trim());
                  setPublishOpen(false);
                } finally {
                  setPublishBusy(false);
                }
              }}
            >
              提交审核
            </button>
            <button type="button" className="quiet" onClick={() => setPublishOpen(false)}>取消</button>
          </div>
        )}
        {props.onPublish && !publishOpen && (
          <button type="button" onClick={() => setPublishOpen(true)}>
            发布到市场
          </button>
        )}
        {props.hired && (
          <button type="button" className="quiet" disabled={props.pending} onClick={() => void props.onHire()}>
            解聘
          </button>
        )}
        <button type="button" className="primary" disabled={props.pending} onClick={() => void props.onUse()}>
          {props.pending ? "处理中…" : props.hired ? "用这个专家开工" : "聘用并开工"}
        </button>
      </div>
    </>
  );
}

function MarketExpertDetail(props: {
  item: ExpertMarketItem;
  detail: ExpertMarketDetail | null;
  pending: boolean;
  onInstall: () => Promise<void>;
}) {
  const item = props.item;
  const latest = props.detail?.versions.find((version) => version.semver === props.detail?.latest_version)
    ?? props.detail?.versions[0];
  return (
    <>
      <DetailHero
        name={item.display_name}
        meta={(item.profession || "专家市场") + (item.latest_version ? " · v" + item.latest_version : "")}
        description={item.description}
        status={item.access_kind === "paid" || item.access_kind === "subscription" ? "需授权" : "可安装"}
        active={false}
      />
      <Section n="1" title="来源与版本">
        <Specs
          rows={[
            ["发布者", item.publisher_name || "恩久"],
            ["安装量", String(item.install_count)],
            ["版本数", String(item.version_count)],
            ["标签", item.tags.join("、") || "—"],
          ]}
        />
      </Section>
      <Section n="2" title="授权说明">
        <div className="drawer-note">
          {item.access_kind === "paid" || item.access_kind === "subscription"
            ? "该专家需要订阅或授权后才能使用；可以先安装，未授权时无法开工。"
            : "该专家对当前组织开放，安装后即可聘用。"}
          {" 专家实际使用当前工作台的全局工具；上方建议工具仅作参考，不构成工具限制。"}
        </div>
      </Section>
      {latest && (
        <Section n="3" title="建议与内容">
          <Specs
            rows={[
              ["建议工具（仅参考）", latest.permissions.tools.join("、") || "无"],
              ["建议连接器（仅参考）", latest.permissions.connectors.join("、") || "无"],
              ["限制", "超时 " + (latest.permissions.limits.timeoutSeconds ?? 900) + " 秒 · 最多 " +
                (latest.permissions.limits.maxToolCalls ?? 48) + " 次工具调用"],
              ["随包技能", latest.skills.map((skill) => skill.name || skill.id).join("、") || "无"],
              ["提示词规模", String(latest.prompt_chars) + " 字符"],
            ]}
          />
        </Section>
      )}
      <div className="drawer-foot">
        <button type="button" className="primary" disabled={props.pending} onClick={() => void props.onInstall()}>
          {props.pending ? "安装中…" : "安装并要求授权检查"}
        </button>
      </div>
    </>
  );
}

function SkillDetail(props: {
  skill?: SkillInfo;
  expertNames: Record<string, string>;
  installed: boolean;
  disabled: boolean;
  pending: boolean;
  onUse: () => void;
  onPackage: (action: "export" | "install" | "disable" | "enable" | "uninstall") => Promise<boolean>;
}) {
  if (!props.skill) return null;
  const skill = props.skill;
  return (
    <>
      <DetailHero
        name={skill.name}
        meta={skill.category + (skill.version ? " · v" + skill.version : "")}
        description={skill.description}
        status={props.installed ? "已安装" : props.disabled ? "已停用" : "未安装"}
        active={props.installed}
      />
      <Section n="1" title="输入与输出">
        <Specs
          rows={[
            ["适用专家", skill.applicableTo.map((id) => props.expertNames[id] ?? id).join("、")],
            ["工具范围", toolText(skill.tools)],
            ["输入", skill.input || "按本轮选定资料和任务要求"],
            ["输出", skill.output || "按技能的工作说明"],
            ["边界", "只操作本轮选定资料，不回写业务系统。"],
          ]}
        />
      </Section>
      <Section n="2" title="使用说明">
        <div className="drawer-note">
          技能全局可用；任务输入框里的点名只是推荐，模型按目录自行决定是否加载，不会改变全局工具。
        </div>
      </Section>
      {!!skill.samples?.length && (
        <Section n="3" title="使用示例"><ul>{skill.samples.map((sample) => <li key={sample}>{sample}</li>)}</ul></Section>
      )}
      {!!skill.versions?.length && (
        <Section n="4" title="版本记录"><p>{skill.versions.map((version) => "v" + version).join(" · ")}</p></Section>
      )}
      <div className="drawer-foot">
        {skill.packageId && (
          <>
            {props.installed && (
              <button type="button" disabled={props.pending} onClick={() => void props.onPackage("disable")}>停用技能</button>
            )}
            {props.disabled && (
              <button type="button" disabled={props.pending} onClick={() => void props.onPackage("enable")}>重新启用</button>
            )}
            <button type="button" disabled={props.pending} onClick={() => void props.onPackage("uninstall")}>卸载技能</button>
            <button type="button" disabled={props.pending} onClick={() => void props.onPackage("export")}>导出技能包</button>
          </>
        )}
      </div>
    </>
  );
}

function ConnectorDetail(props: {
  connector?: ConnectorInfo;
  pending: boolean;
  message: string;
  onUse: () => void;
  onAction: (action: "authorize" | "test" | "disconnect") => void;
  dependents: string[];
}) {
  const connector = props.connector;
  if (!connector) return null;
  return (
    <>
      <DetailHero name={connector.name} meta={connector.system} description={connector.description}
        status={connectorStatus(connector)} active={connector.bound} />
      <Section n="1" title="授权与可访问数据">
        <Specs rows={[
          ["授权账号", connector.account ?? "未绑定"],
          ["数据范围", connector.scope],
          ["可用操作", toolText(connector.tools ?? []) || "暂无可用操作"],
          ["最近活动", connector.lastActivity ? new Date(connector.lastActivity * 1000).toLocaleString() : "暂无"],
        ]} />
      </Section>
      {props.dependents.length > 0 && <Section n="2" title="依赖此连接器">
        <p>{props.dependents.join("、")}</p>
      </Section>}
      {!connector.available && <p className="muted">{connector.unavailableReason || "此连接器暂不可用。"} 请联系管理员。</p>}
      {connector.revokeError && <p role="alert">解绑失败：{connector.revokeError}。原绑定和凭据已保留，可重试。</p>}
      {props.message && <p role="status">{props.message}</p>}
      <footer className="detail-actions">
        {connector.bound && <>
          <button type="button" disabled={!connector.available || props.pending || connector.status === "revoking"} onClick={() => props.onAction("test")}>测试连接</button>
          <button type="button" disabled={!connector.available || props.pending || connector.status === "revoking"} onClick={props.onUse}>选入任务</button>
        </>}
        {(connector.bound || connector.status === "reauthorize" || connector.status === "revoke_failed" || connector.account) &&
          <button type="button" disabled={props.pending || connector.status === "revoking"} onClick={() => props.onAction("disconnect")}>
            {connector.status === "revoke_failed" ? "重试解绑" : "断开"}
          </button>}
        <button type="button" className="primary" disabled={!connector.available || props.pending || connector.status === "revoking"} onClick={() => props.onAction("authorize")}>
          {connector.bound || connector.status === "reauthorize" ? "重新授权" : "连接"}
        </button>
      </footer>
    </>
  );
}
