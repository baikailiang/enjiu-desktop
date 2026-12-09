import { useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type {
  CapabilityCatalog,
  ConnectorMarketConfigInfo,
  ConnectorMarketDetailInfo,
  ConnectorMarketListInfo,
  ConnectorPluginInfo,
  ExpertInfo,
  ExpertMarketItem,
  ExpertMarketDetail,
  ExpertMarketList,
  SkillInfo,
} from "../../packages/contracts";
import { ConnectorMarketView } from "./connector-market-view";
import type { SkillMarketItem, SkillMarketList } from "./skill-market-service";
import { EmptyState, useFeedback } from "./feedback";

export type MarketTab = "专家" | "技能" | "连接器";
export type MarketSort = "综合" | "最热" | "最新";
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
  heat: number | null;
  bundle?: string;
  installed?: boolean;
  updateAvailable?: boolean;
  marketItem?: ExpertMarketItem;
  skillMarketItem?: SkillMarketItem;
  installedVersion?: string;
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

function DescriptionMarkdown({ text }: { text: string }) {
  if (!text || !text.trim()) return null;
  return (
    <div className="description-md">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        urlTransform={(href) => (/^https?:\/\//i.test(href) ? href : "")}
        components={{
          a: ({ href, children }) => href
            ? <a href={href} target="_blank" rel="noreferrer">{children}</a>
            : <span>{children}</span>,
          img: ({ alt }) => alt ? <span>{alt}</span> : null,
          table: ({ children }) => <div className="description-md-scroll" tabIndex={0}><table>{children}</table></div>,
        }}
      >{text}</Markdown>
    </div>
  );
}

function dayText(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function versionText(value?: string) {
  if (!value) return "—";
  return value.startsWith("v") ? value : "v" + value;
}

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

function statusPill(text: string, active: boolean, installed = false) {
  return (
    <span className={"cap-status" + (active ? " on" : "") + (installed ? " installed" : "")}>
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
  onSkillPackage: (action: "import" | "import-directory" | "export" | "export-market" | "install" | "disable" | "enable" | "uninstall", id?: string) => Promise<boolean>;
  market: ExpertMarketList | null;
  marketDetail: ExpertMarketDetail | null;
  marketHasMore: boolean;
  marketMoreBusy: boolean;
  marketError: string;
  onMarketRetry: () => void;
  onMarketQuery: (next: { q?: string; sort?: MarketSort }) => void;
  onMarketMore: () => void;
  skillMarket: SkillMarketList | null;
  skillMarketStatus: Array<{ slug: string; version: string }>;
  skillMarketDisabled: string[];
  skillMarketBusy: string | null;
  skillMarketError: string;
  skillMarketHasMore: boolean;
  skillMarketMoreBusy: boolean;
  onSkillMarketQuery: (next: { q?: string; sort?: MarketSort }) => void;
  onSkillMarketMore: () => void;
  onSkillMarketInstall: (slug: string, version: string) => Promise<void>;
  onSkillMarketUninstall: (slug: string, version: string) => Promise<void>;
  connectorSignedIn: boolean;
  connectorPlugins: ConnectorPluginInfo[];
  connectorMarket: ConnectorMarketListInfo | null;
  connectorMarketDetail: ConnectorMarketDetailInfo | null;
  connectorMarketConfig: ConnectorMarketConfigInfo | null;
  connectorMarketBusy: string | null;
  connectorMarketError: string;
  connectorOAuthBusy: string | null;
  connectorMarketHasMore: boolean;
  connectorMarketMoreBusy: boolean;
  onConnectorMarketQuery: (next: { q?: string }) => void;
  onConnectorMarketMore: () => void;
  onConnectorDetail: (slug: string) => void;
  onConnectorInstall: (slug: string, version: string) => Promise<void>;
  onConnectorUninstall: (slug: string) => Promise<void>;
  onConnectorEnable: (slug: string, enabled: boolean) => void;
  onConnectorConnect: (slug: string, authType: ConnectorPluginInfo["authType"]) => void;
  onConnectorDisconnect: (slug: string) => void;
  marketBusy: string | null;
  onMarketInstall: (bundle: string, version?: string) => Promise<void>;
  onMarketUpdate: (id: string) => Promise<void>;
  onMarketUninstall: (id: string) => Promise<void>;
  onMarketDetail: (bundle: string) => void;
  onMarketShareInstall: (code: string) => Promise<void>;
  onMarketShare: (id: string) => Promise<void>;
  onMarketPublish: (id: string, version: string, changelog: string) => Promise<void>;
  onOpenDraft: (id: string) => void;
  errorText: (error: unknown, fallback?: string) => string;
  onCreate: (tab: Exclude<MarketTab, "连接器">) => void;
}) {
  const tab = props.tab;
  const { notify } = useFeedback();
  const [scope, setScope] = useState<"market" | "mine">("market");
  const lastSkillError = useRef("");
  const [expertBusy, setExpertBusy] = useState<string | null>(null);
  const [skillBusy, setSkillBusy] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareCode, setShareCode] = useState("");
  const [sort, setSort] = useState<MarketSort>("综合");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [shown, setShown] = useState(pageSize);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shareDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const node = shareDialog.current;
    if (!node) return;
    if (shareOpen && !node.open) {
      node.showModal();
      node.querySelector("input")?.focus();
    } else if (!shareOpen && node.open) {
      node.close();
    }
  }, [shareOpen]);

  useEffect(() => () => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
  }, []);

  // 三个市场的搜索/排序都走服务端，本地只负责输入手感，300ms 后把关键词发出去
  function changeQuery(value: string) {
    setQuery(value);
    setShown(pageSize);
    if (tab === "技能") {
      if (searchTimer.current) clearTimeout(searchTimer.current);
      searchTimer.current = setTimeout(() => props.onSkillMarketQuery({ q: value.trim() }), 300);
      return;
    }
    if (tab === "连接器") {
      if (searchTimer.current) clearTimeout(searchTimer.current);
      searchTimer.current = setTimeout(() => props.onConnectorMarketQuery({ q: value.trim() }), 300);
      return;
    }
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => props.onMarketQuery({ q: value.trim() }), 300);
  }
  function changeSort(next: MarketSort) {
    setSort(next);
    setShown(pageSize);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    if (tab === "连接器") return;
    // 带上当前输入框里的关键词，避免排序请求用的是上一个已提交的关键词
    if (tab === "技能") props.onSkillMarketQuery({ sort: next, q: query.trim() });
    else props.onMarketQuery({ sort: next, q: query.trim() });
  }

  useEffect(() => {
    setScope("market");
    setQuery("");
    setFilter("");
    setSort("综合");
    setShown(pageSize);
    setShareOpen(false);
  }, [props.tab]);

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
        ...props.catalog.experts.map((expert) => {
          const marketItem = expert.bundle
            ? marketItems.find((item) => item.bundle === expert.bundle)
            : undefined;
          return {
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
            // 只显示服务端真实安装量；取不到（自建专家、或该条目不在已加载页）就不显示数字
            heat: marketItem ? marketItem.install_count : null,
            bundle: expert.bundle,
            installed: expert.kind !== "market" ? undefined : true,
            updateAvailable: Boolean(
              marketItem?.latest_version && marketItem.latest_version !== expert.enabledVersion,
            ),
            marketItem,
          };
        }),
        ...remote,
      ];
    }
    if (tab === "技能") {
      const installedSlugs = new Set([
        ...props.skillMarketStatus.map((row) => row.slug),
        ...props.catalog.skills
          .map((skill) => skill.packageId)
          .filter((value): value is string => Boolean(value)),
      ]);
      // 技能 tab 只展示两类：市场安装的（source=market）与自建/导入的（source=user）。
      // 项目技能（project）、内置技能（bundled）、专家随包技能（expert）不在能力目录中展示。
      const local = props.catalog.skills.filter(
        (skill) => skill.source === "user" || skill.source === "market",
      ).map((skill) => {
        // 安装量同样只取服务端真实值：按市场 slug（= 技能包标识）匹配，匹配不到就不显示数字
        const marketItem = skill.packageId
          ? props.skillMarket?.items.find((item) => item.slug === skill.packageId)
          : undefined;
        return {
          id: skill.id,
          name: skill.name,
          // 市场安装的技能不再用硬编码的「技能市场」分类（否则它会混进筛选下拉），
          // 改用服务端返回的真实分类；取不到就归入「技能」
          domain: skill.source === "market" ? (marketItem?.category || "技能") : skill.category,
          description: skill.description,
          meta: skill.category,
          status: skill.installed ? "已安装" : skill.disabled ? "已停用" : "未安装",
          active: skill.installed,
          owned: skill.source === "user",
          kind: "skill" as const,
          heat: marketItem ? marketItem.install_count : null,
          installedVersion: props.skillMarketStatus
            .find((row) => row.slug === skill.packageId)?.version,
        };
      });
      // 远程技能与专家市场一样直接进主列表，不再单独渲染一块「远程技能市场」
      const remote = (props.skillMarket?.items ?? [])
        .filter((item) => !installedSlugs.has(item.slug))
        .map((item) => ({
          id: "market-" + item.slug,
          name: item.name,
          domain: item.category || "技能",
          description: item.description,
          meta: versionText(item.latest_version),
          status: props.skillMarketDisabled.includes(item.slug) ? "已停用" : "可安装",
          active: false,
          owned: false,
          kind: "skill" as const,
          heat: item.install_count,
          installed: false,
          skillMarketItem: item,
        }));
      return [...local, ...remote];
    }
    return [];
  }, [props.catalog, props.market, props.skillMarket, props.skillMarketStatus, props.skillMarketDisabled, tab]);

  const filters = useMemo(
    () => [...new Set(rows.map((row) => row.domain))],
    [rows],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const serverSearch = tab === "专家" || tab === "技能";
    let list = rows.filter((row) => {
      if (!(scope === "market" || row.active || row.owned)) return false;
      if (filter && row.domain !== filter) return false;
      // 专家市场的远程条目由服务端按关键词筛过，本地只筛已安装的专家
      if (!q || (serverSearch && row.id.startsWith("market-"))) return true;
      return [row.name, row.description, row.domain].join(" ").toLowerCase().includes(q);
    });
    // 专家市场的排序交由服务端，本地不再重排（否则会打乱服务端返回的顺序）
    if (tab !== "连接器" && !serverSearch) {
      if (sort === "最热") list = [...list].sort((a, b) => (b.heat ?? 0) - (a.heat ?? 0));
      if (sort === "最新") list = [...list].reverse();
    }
    return list;
  }, [rows, scope, query, filter, sort, tab]);

  const skillDrafts = tab === "技能" ? props.catalog.skillDrafts ?? [] : [];
  const visibleDrafts = scope === "mine" ? skillDrafts : [];
  const skillMarketTotal = tab === "技能" ? props.skillMarket?.total ?? 0 : 0;
  const installedMarketCount = props.catalog.experts.filter((expert) => expert.kind === "market").length;
  const remoteMarketTotal = Math.max(0, (props.market?.total ?? 0) - installedMarketCount);
  const counts = {
    market: tab === "连接器"
      ? rows.length + (props.connectorMarket?.total ?? 0)
      : tab === "专家"
        ? props.catalog.experts.length + remoteMarketTotal
        : skillMarketTotal || rows.length,
    mine: rows.filter((row) => row.active || row.owned).length +
      (tab === "连接器" ? props.connectorPlugins.length : skillDrafts.length),
  };
  const shownRows = filtered;
  // 没有数据时整块留白；但只要用户主动搜过（关键词/分类），就必须给出"没找到"的反馈
  const searching = Boolean(query.trim()) || Boolean(filter);
  const expertNothing = tab === "专家" && !searching && filtered.length === 0;
  const skillNothing = tab === "技能" && !searching && filtered.length === 0
    && visibleDrafts.length === 0;
  // 连接器的加载、空态和登录提示由 ConnectorMarketView 自己处理
  const scopeNothing = expertNothing || skillNothing;
  // 专家市场是服务端分页，已加载的条目全部展示；技能/连接器仍是本地分批展开
  const visibleRows = tab === "专家" ? shownRows : shownRows.slice(0, shown);
  const remoteMore = Math.max(0, (props.market?.total ?? 0) - (props.market?.items.length ?? 0));
  const emptyTitle =
    query.trim() || filter
      ? tab === "技能" ? "没有找到匹配的技能" : tab === "专家" ? "没有找到匹配的专家" : "没有找到匹配的能力"
      : tab === "技能" && scope === "market"
        ? "暂无技能"
        : scope === "mine"
          ? tab === "专家" ? "还没有可用专家" : `还没有${tab === "技能" ? "安装" : "绑定"}${tab}`
          : "没有找到匹配的能力";

  const switchTab = (next: MarketTab) => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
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
  const activeDetail = props.detail;
  const activeExpert = activeDetail?.kind === "expert" ? realExpert(activeDetail.id) : undefined;
  const activeMarketItem = activeDetail?.kind === "expert"
    ? props.market?.items.find((item) => "market-" + item.bundle === activeDetail.id)
    : undefined;
  // 详情里的安装量/发布者/更新时间：优先用拉到的市场详情，其次用列表里同 bundle 的条目
  const expertMarketInfo = (() => {
    const bundle = activeExpert?.bundle
      ?? (activeExpert?.kind === "custom" ? activeExpert.id : undefined);
    if (!bundle) return null;
    if (props.marketDetail?.bundle === bundle) return props.marketDetail;
    return props.market?.items.find((item) => item.bundle === bundle) ?? null;
  })();
  const activeSkillMarketItem = (() => {
    if (activeDetail?.kind !== "skill") return null;
    const id = activeDetail.id;
    const slug = id.startsWith("market-")
      ? id.slice("market-".length)
      : realSkill(id)?.packageId;
    return slug ? props.skillMarket?.items.find((item) => item.slug === slug) ?? null : null;
  })();
  const activeConnector = activeDetail?.kind === "connector"
    ? props.connectorPlugins.find((item) => item.slug === activeDetail.id)
    : undefined;
  const activeConnectorDetail = activeDetail?.kind === "connector" &&
    props.connectorMarketDetail?.slug === activeDetail.id
    ? props.connectorMarketDetail
    : null;
  const activeConnectorMarket = activeDetail?.kind === "connector"
    ? props.connectorMarket?.items.find((item) => item.slug === activeDetail.id) ?? activeConnectorDetail ?? undefined
    : undefined;
  const openDetail = (kind: Row["kind"], id: string) => {
    props.onDetail({ kind, id });
    if (kind === "expert" && id.startsWith("market-"))
      props.onMarketDetail(id.slice("market-".length));
  };
  const showToast = (text: string, error = false) =>
    notify(text, error ? "error" : "success");

  // 技能市场和连接器市场的错误都走右下角提示，和专家操作保持一致
  useEffect(() => {
    if (!props.skillMarketError) {
      lastSkillError.current = "";
      return;
    }
    if (lastSkillError.current === props.skillMarketError) return;
    lastSkillError.current = props.skillMarketError;
    showToast(props.skillMarketError, true);
  }, [props.skillMarketError]);

  const lastConnectorError = useRef("");
  useEffect(() => {
    if (!props.connectorMarketError) {
      lastConnectorError.current = "";
      return;
    }
    if (lastConnectorError.current === props.connectorMarketError) return;
    lastConnectorError.current = props.connectorMarketError;
    showToast(props.connectorMarketError, true);
  }, [props.connectorMarketError]);

  const quickActionTitle = (row: Row) => {
    if (row.active) {
      if (row.kind === "expert") return "解聘";
      if (row.kind === "skill") return "已安装";
      return "已连接，解绑请到设置 → 连接";
    }
    if (row.kind === "expert") {
      if (row.installed === false) return "安装";
      if (row.updateAvailable) return "更新专家";
      return "聘用专家";
    }
    if (row.kind === "skill") return row.status === "已停用" ? "重新启用" : "安装";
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
    action: "import" | "import-directory" | "export" | "export-market" | "install" | "disable" | "enable" | "uninstall",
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
          : action === "export" || action === "export-market" ? "技能包已导出"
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
      showToast("已安装并聘用专家");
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
    if (row.kind === "skill" && row.installed === false && row.skillMarketItem) {
      if (row.status !== "已停用")
        void props.onSkillMarketInstall(row.skillMarketItem.slug, row.skillMarketItem.latest_version);
      return;
    }
    openDetail(row.kind, row.id);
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
              onChange={(event) => changeQuery(event.target.value)}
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
            <button type="button" onClick={() => setShareOpen(true)}>分享码安装</button>
          )}
          {tab !== "连接器" && (
            <button type="button" className="primary" onClick={() => props.onCreate(tab)}>
              ＋ {createLabels[tab]}
            </button>
          )}
        </div>
      </div>

      <div className="dir-scope">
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
        </div>
        {tab !== "连接器" && !scopeNothing && (
          <div className="sort-buttons" role="group" aria-label="排序">
            <span>排序</span>
            {(["综合", "最热", "最新"] as const).map((item) => (
              <button
                type="button"
                key={item}
                className={sort === item ? "on" : ""}
                onClick={() => changeSort(item)}
              >
                {item}
              </button>
            ))}
          </div>
        )}
      </div>

      {tab !== "连接器" && scope === "market" && !scopeNothing && (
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

      {tab === "连接器" && !scopeNothing && (
        <ConnectorMarketView
          scope={scope}
          signedIn={props.connectorSignedIn}
          query={query}
          installed={props.connectorPlugins}
          market={props.connectorMarket}
          disabled={props.connectorMarketConfig?.disabled ?? []}
          busy={props.connectorMarketBusy}
          oauthBusy={props.connectorOAuthBusy}
          error={props.connectorMarketError}
          hasMore={props.connectorMarketHasMore}
          moreBusy={props.connectorMarketMoreBusy}
          onMore={props.onConnectorMarketMore}
          onBrowseMarket={() => switchScope("market")}
          onOpen={(slug) => {
            props.onDetail({ kind: "connector", id: slug });
            props.onConnectorDetail(slug);
          }}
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
            {visibleRows.map((row) => (
              <article className="cap-card" key={row.id}>
                <button
                  type="button"
                  className="cap-open"
                  onClick={() => openDetail(row.kind, row.id)}
                >
                  <CatalogGlyph name={row.name} kind={row.kind} />
                  <span className="cap-body">
                    <b>{row.name}</b>
                    <div className="cap-description"><DescriptionMarkdown text={row.description} /></div>
                    <span className="cap-meta">
                      <span className="cap-tag">{row.domain}</span>
                      {row.kind === "connector" ? (
                        <span className="cap-uses">{row.meta}</span>
                      ) : row.heat ? (
                        <span className="cap-uses">{row.heat}</span>
                      ) : null}
                      {row.kind === "expert" && row.marketItem && !row.active && (
                        <span className={"cap-tag" + (row.status === "已安装" ? " installed" : "")}>
                          {row.status}
                        </span>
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
                      disabled={expertBusy === row.id
                        || (row.kind === "skill" && row.status === "已停用")
                        || Boolean(row.skillMarketItem && props.skillMarketBusy === row.skillMarketItem.slug)}
                      onClick={() => quickAction(row)}
                    >
                      ＋
                    </button>
                  )}
                </span>
              </article>
            ))}
          </div>
          {tab === "技能" && scope === "market" && props.skillMarketHasMore ? (
            <div className="cap-more">
              <button type="button" disabled={props.skillMarketMoreBusy} onClick={props.onSkillMarketMore}>
                {props.skillMarketMoreBusy ? "加载中…" : "加载更多"}
              </button>
            </div>
          ) : tab === "专家" ? (
            scope === "market" && props.marketHasMore && (
              <div className="cap-more">
                <button type="button" disabled={props.marketMoreBusy} onClick={props.onMarketMore}>
                  {props.marketMoreBusy
                    ? "加载中…"
                    : remoteMore > 0
                      ? "加载更多 · 还有 " + remoteMore + " 个"
                      : "加载更多"}
                </button>
              </div>
            )
          ) : shownRows.length > shown ? (
            <div className="cap-more">
              <button type="button" onClick={() => setShown((value) => value + pageSize)}>
                加载更多 · 还有 {shownRows.length - shown} 个
              </button>
            </div>
          ) : null}
        </>
      ) : !scopeNothing && tab !== "连接器" && visibleDrafts.length === 0 ? (
        tab === "专家" && scope === "market" && props.marketError ? (
          <EmptyState tone="error" action={{ label: "重试", onClick: props.onMarketRetry }}>
            <b>专家市场加载失败</b>
            <small>{props.marketError}</small>
          </EmptyState>
        ) : (
          <EmptyState>
            <b>{emptyTitle}</b>
            <small>找不到合适的，也可以自己创建一个。</small>
            <button type="button" className="primary" onClick={() => props.onCreate(tab)}>
              {createLabels[tab]}
            </button>
          </EmptyState>
        )
      ) : null}

      <dialog
        ref={shareDialog}
        className="share-dialog"
        aria-label="分享码安装专家"
        onCancel={(event) => {
          event.preventDefault();
          setShareOpen(false);
          setShareCode("");
        }}
        onClose={() => {
          setShareOpen(false);
          setShareCode("");
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            setShareOpen(false);
            setShareCode("");
          }
        }}
      >
        <h2>分享码安装</h2>
        <p>粘贴对方发来的分享码，安装后会直接出现在你的专家列表里。</p>
        <input
          value={shareCode}
          maxLength={32}
          placeholder="输入分享码"
          aria-label="专家分享码"
          onChange={(event) => setShareCode(event.target.value.toUpperCase())}
          onKeyDown={(event) => {
            if (event.key === "Enter") void submitShareCode();
          }}
        />
        <footer>
          <button
            type="button"
            className="quiet"
            onClick={() => {
              setShareOpen(false);
              setShareCode("");
            }}
          >
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={!shareCode.trim()}
            onClick={() => void submitShareCode()}
          >
            安装
          </button>
        </footer>
      </dialog>

      {activeDetail && (
        <div
          className="drawer-mask"
          onClick={(event) => {
            if (event.target === event.currentTarget) props.onDetail(null);
          }}
        >
          <aside
            className="cap-drawer expert-drawer"
            role="dialog"
            aria-label="能力详情"
          >
            {activeDetail.kind === "connector" && (
              <ConnectorDetail
                plugin={activeConnector}
                marketItem={activeConnectorMarket}
                marketDetail={activeConnectorDetail}
                disabled={props.connectorMarketConfig?.disabled.includes(activeDetail.id) ?? false}
                busy={props.connectorMarketBusy === activeDetail.id || props.connectorOAuthBusy === activeDetail.id}
                oauthBusy={props.connectorOAuthBusy === activeDetail.id}
                onClose={() => props.onDetail(null)}
                onInstall={(version) => { void props.onConnectorInstall(activeDetail.id, version); }}
                onConnect={(authType) => props.onConnectorConnect(activeDetail.id, authType)}
                onDisconnect={() => props.onConnectorDisconnect(activeDetail.id)}
                onEnable={(enabled) => props.onConnectorEnable(activeDetail.id, enabled)}
                onUninstall={() => {
                  void props.onConnectorUninstall(activeDetail.id);
                  props.onDetail(null);
                }}
              />
            )}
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
                  onError={(cause) => showToast(props.errorText(cause, "发布失败，请重试"), true)}
                  marketInfo={expertMarketInfo ? {
                    installCount: expertMarketInfo.install_count,
                    publisher: expertMarketInfo.publisher_name,
                    updatedAt: expertMarketInfo.updated_at,
                  } : undefined}
                  hired={Boolean(activeExpert.hired)}
                  pending={expertBusy === activeDetail.id}
                  onClose={() => props.onDetail(null)}
                  onHire={() => runExpertAction(activeDetail.id, "hire")}
                  onUse={(sample) => runExpertAction(activeDetail.id, "use", sample)}
                />
              ) : activeMarketItem ? (
                <MarketExpertDetail
                  item={activeMarketItem}
                  detail={props.marketDetail?.bundle === activeMarketItem.bundle ? props.marketDetail : null}
                  pending={props.marketBusy === activeMarketItem.bundle}
                  onClose={() => props.onDetail(null)}
                  onInstall={() => runMarketInstall(
                    activeMarketItem.bundle,
                    props.marketDetail?.bundle === activeMarketItem.bundle
                      ? props.marketDetail.latest_version
                      : activeMarketItem.latest_version,
                  )}
                />
              ) : null
            )}
            {activeDetail.kind === "skill" && (() => {
              // 市场安装的技能 slug：远程条目取 item.slug；本地已安装条目取 packageId。
              // 不依赖 activeSkillMarketItem（它只在当前已加载的市场页里找），
              // 否则翻页后已安装技能的详情会误判为本地技能包，出现错误的停用/导出按钮。
              const activeSkill = realSkill(activeDetail.id);
              const marketSlug = activeSkillMarketItem?.slug ?? activeSkill?.packageId;
              return (
                <SkillDetail
                  skill={activeSkill}
                  marketItem={activeSkillMarketItem ?? undefined}
                  installedVersion={props.skillMarketStatus
                    .find((row) => row.slug === marketSlug)?.version}
                  installed={Boolean(activeSkill?.installed)}
                  disabled={Boolean(activeSkill?.disabled)}
                  pending={skillBusy === activeDetail.id || Boolean(
                    marketSlug && props.skillMarketBusy === marketSlug,
                  )}
                  onClose={() => props.onDetail(null)}
                  onUse={() => props.onUseSkill(activeDetail.id)}
                  onPackage={(action) =>
                    runSkillPackage(action, activeSkill?.packageId)
                  }
                  onMarketInstall={() => activeSkillMarketItem
                    ? props.onSkillMarketInstall(activeSkillMarketItem.slug, activeSkillMarketItem.latest_version)
                    : Promise.resolve()}
                  onMarketUninstall={() => {
                    const version = props.skillMarketStatus
                      .find((row) => row.slug === marketSlug)?.version;
                    return marketSlug && version
                      ? props.onSkillMarketUninstall(marketSlug, version)
                      : Promise.resolve();
                  }}
                />
              );
            })()}
          </aside>
        </div>
      )}
    </section>
  );
}

function ExpertHero(props: {
  name: string;
  source: string;
  status: string;
  active: boolean;
  description: string;
  onClose: () => void;
  // 「已安装」默认用琥珀色（与「已聘用」区分）；技能详情传 false，让它与「已聘用」同为绿色。
  installedAmber?: boolean;
}) {
  return (
    <section className="expert-hero">
      <div className="expert-hero-top">
        <h2>{props.name}</h2>
        <button
          type="button"
          className="expert-close"
          onClick={props.onClose}
          aria-label="关闭"
        >
          ×
        </button>
      </div>
      <div className="expert-badges">
        {props.source && <span className="expert-source-pill">{props.source}</span>}
        {statusPill(props.status, props.active, props.installedAmber !== false && props.status === "已安装")}
      </div>
      <div className="expert-lead"><DescriptionMarkdown text={props.description} /></div>
    </section>
  );
}

function ExpertSpecs({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="expert-specs">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dd title={value}>{value}</dd>
          <dt>{label}</dt>
        </div>
      ))}
    </dl>
  );
}

function ExpertPrompts(props: {
  samples: string[];
  onUse: (sample?: string) => Promise<void>;
  title?: string;
}) {
  return (
    <section className="expert-section">
      <h3>{props.title || "专家帮你做"}</h3>
      {props.samples.length ? (
        props.samples.map((sample) => (
          <button
            type="button"
            className="expert-prompt"
            key={sample}
            onClick={() => props.onUse(sample)}
          >
            <span>{sample}</span>
            <svg
              className="expert-prompt-icon"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <path d="M3.5 5.5h13v9h-6l-3.5 3v-3h-3.5z" strokeLinejoin="round" />
              <path d="M7 9h6M7 11.5h4" strokeLinecap="round" />
            </svg>
          </button>
        ))
      ) : (
        <div className="drawer-note">这个专家还没有示例要求。</div>
      )}
    </section>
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
  onError?: (cause: unknown) => void;
  marketInfo?: {
    installCount: number;
    publisher: string;
    updatedAt?: string;
  };
  hired: boolean;
  pending: boolean;
  onClose: () => void;
  onHire: () => Promise<void>;
  onUse: (sample?: string) => Promise<void>;
}) {
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishVersion, setPublishVersion] = useState("1.0.0");
  const [publishNote, setPublishNote] = useState("");
  const [publishBusy, setPublishBusy] = useState(false);
  if (!props.expert) return null;
  const expert = props.expert;
  const source = expert.kind === "market" ? "专家市场" : expert.kind === "custom" ? "自定义" : "内置专家";
  return (
    <>
      <ExpertHero
        name={expert.name}
        source={source}
        status={props.hired ? "已聘用" : expert.kind === "market" ? "已安装" : expert.kind === "custom" ? "已解聘" : "可聘用"}
        active={props.hired}
        description={expert.description}
        onClose={props.onClose}
      />
      <ExpertSpecs
        rows={[
          ["版本", versionText(expert.version)],
          ["安装量", props.marketInfo ? String(props.marketInfo.installCount) : "—"],
          ["发布者", props.marketInfo?.publisher || "—"],
          ["更新时间", dayText(props.marketInfo?.updatedAt)],
        ]}
      />
      <ExpertPrompts samples={expert.samples} onUse={props.onUse} />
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
                } catch (cause) {
                  props.onError?.(cause);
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
  onClose: () => void;
  onInstall: () => Promise<void>;
}) {
  const item = props.item;
  const source = props.detail ?? item;
  return (
    <>
      <ExpertHero
        name={item.display_name}
        source="专家市场"
        description={item.description}
        status={item.access_kind === "paid" || item.access_kind === "subscription" ? "需授权" : "可安装"}
        active={false}
        onClose={props.onClose}
      />
      <ExpertSpecs
        rows={[
          ["版本", versionText(source.latest_version)],
          ["安装量", String(source.install_count)],
          ["发布者", source.publisher_name || "—"],
          ["更新时间", dayText(source.updated_at)],
        ]}
      />
      <section className="expert-section">
        <h3>授权说明</h3>
        <div className="drawer-note">
          {item.access_kind === "paid" || item.access_kind === "subscription"
            ? "该专家需要订阅或授权后才能使用；可以先安装，未授权时无法开工。"
            : "该专家对当前组织开放，安装后即可聘用。"}
          {" 专家实际使用当前工作台的全局工具。"}
        </div>
      </section>
      <div className="drawer-foot">
        <button type="button" className="primary" disabled={props.pending} onClick={() => void props.onInstall()}>
          {props.pending ? "安装中…" : "安装"}
        </button>
      </div>
    </>
  );
}

function ConnectorDetail(props: {
  plugin?: ConnectorPluginInfo;
  marketItem?: ConnectorMarketListInfo["items"][number];
  marketDetail: ConnectorMarketDetailInfo | null;
  disabled: boolean;
  busy: boolean;
  oauthBusy: boolean;
  onClose: () => void;
  onInstall: (version: string) => void;
  onConnect: (authType: ConnectorPluginInfo["authType"]) => void;
  onDisconnect: () => void;
  onEnable: (enabled: boolean) => void;
  onUninstall: () => void;
}) {
  const item = props.marketItem ?? props.marketDetail ?? undefined;
  const plugin = props.plugin;
  if (!plugin && !item) {
    return (
      <ExpertHero
        name="连接器详情"
        source="连接器"
        status="不可用"
        active={false}
        description="暂时无法读取这个连接器的信息，请关闭后重试。"
        onClose={props.onClose}
      />
    );
  }
  const installed = Boolean(plugin);
  const name = plugin?.displayName || item?.display_name || item?.name || "连接器";
  const description = plugin?.description || item?.description || "";
  const category = plugin?.category || item?.category || "—";
  const version = plugin?.version || item?.latest_version || "";
  const status = plugin?.status || (props.disabled ? "已停用" : "未安装");
  const publisher = item?.publisher_name || "—";
  const published = props.marketDetail?.versions.find((row) => row.semver === version)?.published_at
    ?? item?.updated_at;
  const authType = plugin?.authType;
  const connected = status === "已连接";
  const enabled = plugin?.enabled ?? false;
  return (
    <>
      <ExpertHero
        name={name}
        source="连接器市场"
        status={status}
        active={connected}
        description={description}
        onClose={props.onClose}
      />
      <ExpertSpecs
        rows={[
          ["分类", category],
          ["版本", versionText(version)],
          ["连接状态", status],
          ["发布者", publisher],
          ["发布时间", dayText(published)],
        ]}
      />
      {props.disabled && !installed && (
        <section className="expert-section">
          <h3>可用性</h3>
          <div className="drawer-note">该连接器已被管理员停用，暂不可安装或使用。</div>
        </section>
      )}
      <div className="drawer-foot">
        {!installed && !props.disabled && (
          <button type="button" className="primary" disabled={props.busy || !version}
            onClick={() => props.onInstall(version)}>
            {props.busy ? "安装中…" : "安装"}
          </button>
        )}
        {installed && !props.disabled && authType && authType !== "none" && status !== "已停用" && (
          <button type="button" disabled={props.busy || props.oauthBusy}
            onClick={() => connected ? props.onDisconnect() : props.onConnect(authType)}>
            {props.oauthBusy ? "授权中…" : connected ? "断开" : "连接"}
          </button>
        )}
        {installed && !props.disabled && (
          <button type="button" disabled={props.busy || props.oauthBusy}
            onClick={() => props.onEnable(!enabled)}>
            {enabled ? "停用" : "启用"}
          </button>
        )}
        {installed && (
          <button type="button" className="quiet" disabled={props.busy || props.oauthBusy}
            onClick={props.onUninstall}>
            卸载
          </button>
        )}
      </div>
    </>
  );
}

function SkillDetail(props: {
  skill?: SkillInfo;
  marketItem?: SkillMarketItem;
  installedVersion?: string;
  installed: boolean;
  disabled: boolean;
  pending: boolean;
  onClose: () => void;
  onUse: () => void;
  onPackage: (action: "export" | "export-market" | "install" | "disable" | "enable" | "uninstall") => Promise<boolean>;
  onMarketInstall: () => Promise<void>;
  onMarketUninstall: () => Promise<void>;
}) {
  const skill = props.skill;
  const marketItem = props.marketItem;
  if (!skill && !marketItem) return null;
  const installed = props.installed || Boolean(props.installedVersion);
  // 市场技能：远程条目，或本地已安装且 source=market 的条目。
  // 这类技能的安装/卸载必须走市场流程，不能当本地技能包做停用/导出。
  const marketSkill = Boolean(marketItem) || skill?.source === "market";
  const source = marketSkill
    ? "技能市场"
    : skill?.source === "user"
      ? "自定义技能"
      : "内置技能";
  return (
    <>
      <ExpertHero
        name={skill?.name || marketItem!.name}
        source={source}
        status={installed ? "已安装" : props.disabled ? "已停用" : marketItem ? "可安装" : "未安装"}
        active={installed}
        installedAmber={false}
        description={skill?.description || marketItem!.description}
        onClose={props.onClose}
      />
      <ExpertSpecs
        rows={[
          ["版本", versionText(marketItem?.latest_version || skill?.version)],
          ["安装量", marketItem ? String(marketItem.install_count) : "—"],
          ["发布者", marketItem?.publisher_name || "—"],
          ["更新时间", dayText(marketItem?.updated_at)],
        ]}
      />
      {!!skill?.samples?.length && (
        <ExpertPrompts
          title="技能可以这样用"
          samples={skill.samples}
          onUse={async () => props.onUse()}
        />
      )}
      {!!skill?.versions?.length && (
        <section className="expert-section">
          <h3>版本记录</h3>
          <div className="drawer-note">{skill.versions.map((version) => "v" + version).join(" · ")}</div>
        </section>
      )}
      <div className="drawer-foot">
        {marketItem && !installed && (
          <button type="button" className="primary" disabled={props.pending} onClick={() => void props.onMarketInstall()}>
        {props.pending ? "安装中…" : "安装"}
      </button>
    )}
    {/* 市场技能（含本地已安装的）：安装/卸载走市场流程，不出本地技能包按钮 */}
    {marketSkill && props.installedVersion && (
      <button type="button" className="quiet" disabled={props.pending} onClick={() => void props.onMarketUninstall()}>
        卸载
      </button>
    )}
    {/* 本地技能包（自建/导入）才有停用/启用/导出/本地卸载 */}
    {!marketSkill && skill?.packageId && (
      <>
        <button type="button" disabled={props.pending} onClick={() => void props.onPackage("export")}>导出技能包</button>
        <button type="button" disabled={props.pending} onClick={() => void props.onPackage("export-market")}>导出市场 ZIP</button>
        {props.installed && (
          <button type="button" disabled={props.pending} onClick={() => void props.onPackage("disable")}>停用技能</button>
        )}
        {props.disabled && (
          <button type="button" disabled={props.pending} onClick={() => void props.onPackage("enable")}>重新启用</button>
        )}
        <button type="button" className="quiet" disabled={props.pending} onClick={() => void props.onPackage("uninstall")}>卸载技能</button>
      </>
    )}
  </div>
</>
);
}
