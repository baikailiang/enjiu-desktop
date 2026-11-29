import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { DraftConfirmation, TaskTurn } from "./task-turn";
import type {
  CapabilityCatalog,
  ConnectorAccount,
  ConnectorDocument,
  ConnectorInfo,
  ConnectorMarketConfigInfo,
  ConnectorMarketListInfo,
  ConnectorOAuthAttemptInfo,
  ConnectorPluginInfo,
  Entry,
  ExpertDraft,
  ExpertInfo,
  ExpertMarketDetail,
  ExpertMarketList,
  ExpertMarketRecommendation,
  MemoryState,
  ProviderSettings,
  Run,
  Session,
  Settings,
  SkillInfo,
  Snapshot,
  Start,
  TaskMode,
  UpdateState,
} from "../../packages/contracts";
import type { SkillMarketConfig, SkillMarketList } from "./skill-market-service";

import {
  defaultProvider,
  modelProviders,
  providerMeta,
} from "../../packages/model-providers";
import {
  CapabilityDirectory,
  type Detail,
  type MarketTab,
} from "./capability-view";
import { ModeSwitch, TokenInput, type InlineChip } from "./composer";
import { ConnectorAccountSettings, ConnectorApiKeyDialog, ConnectorDocumentPicker, connectorStatus } from "./connector-view";
import type { PlazaReference } from "../../packages/contracts/plaza";
import { PlazaPage } from "./plaza-view";
import { SchedulePage } from "./schedule-view";
import "./style.css";
import { ProjectsPage, StoragePanel } from "./project-view";
import "./shell.css";

const api = window.desk,
  empty: Snapshot = { workspaces: [], sessions: [], runs: [], events: [] };
const states: Record<string, string> = {
  running: "执行中",
  waiting: "等待回复",
  cancelling: "正在停止",
  cancelled: "已停止",
  completed: "已完成",
  failed: "失败",
  interrupted: "执行中断",
};
const signatures: Record<string, string> = {
  verified: "安装包签名已校验",
  unsigned: "安装包未签名（内部试用）",
  unknown: "安装包签名未校验",
};
const createPrompts: Record<Exclude<MarketTab, "连接器">, string> = {
  专家:
    "帮我创建一个新的专家，把一类固定工作的做法沉淀成可复用的智能同事。请先问我角色定位、要解决什么问题、适用业务领域和主要交付物，确认后帮我完成专家配置并启用。",
  技能:
    "帮我创建一个新的技能，把一项具体处理能力做成可安装、可复用的技能。请先问我技能名称、适用行业、输入与输出，确认后帮我完成技能配置并安装。",
};
const fileTools = ["list_materials", "read_text", "read_excel"];

function updateLabel(update: UpdateState | null) {
  if (!update) return "检查更新";
  switch (update.phase) {
    case "disabled":
      return update.reason?.startsWith("开发")
        ? "开发模式 · 不检查更新"
        : "自动更新未配置";
    case "idle":
      return "检查更新";
    case "checking":
      return "正在检查更新…";
    case "up-to-date":
      return "已是最新版本";
    case "available":
      return "有新版本可用";
    case "downloading":
      return `正在下载 v${update.version ?? ""} ${update.progress ?? 0}%`;
    case "verifying":
      return "正在校验更新…";
    case "ready":
      return `新版本 v${update.version} · 重启并更新`;
    case "scheduled":
      return "已安排更新";
    case "installing":
      return "正在安装更新…";
    case "error":
      return "检查更新失败";
  }
}
function speedText(bytes?: number) {
  if (!bytes || bytes <= 0) return "";
  return bytes >= 1048576
    ? ` · ${(bytes / 1048576).toFixed(1)} MB/s`
    : ` · ${Math.round(bytes / 1024)} KB/s`;
}
function lastSegment(path: string) {
  const parts = String(path || "").split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || path;
}
type EntryIconName = "plus" | "arrow" | "search" | "file" | "chat";

function EntryIcon({ name }: { name: EntryIconName }) {
  const paths: Record<EntryIconName, React.ReactNode> = {
    plus: <path d="M12 5v14M5 12h14" />,
    arrow: <path d="M12 19V5M6 11l6-6 6 6" />,
    search: (
      <>
        <circle cx="11" cy="11" r="6.5" />
        <path d="m16 16 4 4" />
      </>
    ),
    file: (
      <>
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
        <path d="M14 3v5h5" />
      </>
    ),
    chat: <path d="M21 12a8 8 0 0 1-8 8H7l-4 2 1.4-4.2A8 8 0 1 1 21 12z" />,
  };
  return (
    <svg
      className="entry-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

type PickerIconName =
  | "clip"
  | "profile"
  | "spark"
  | "db"
  | "chevron"
  | "search"
  | "library";

function pickerHue(value: string) {
  let hue = 0;
  for (const char of value) hue = (hue * 29 + char.charCodeAt(0)) % 360;
  return hue;
}
const pickerTint = (value: string) => "hsl(" + pickerHue(value) + " 45% 90%)";
const pickerInk = (value: string) => "hsl(" + pickerHue(value) + " 38% 33%)";

function PickerIcon({ name }: { name: PickerIconName }) {
  const paths: Record<PickerIconName, React.ReactNode> = {
    clip: (
      <path d="m20 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.4 3.4 0 0 1 4.8 4.8l-8.5 8.5a1.8 1.8 0 1 1-2.5-2.5l7.9-7.9" />
    ),
    profile: (
      <>
        <circle cx="12" cy="8" r="3.2" />
        <path d="M5.5 20a6.5 6.5 0 0 1 13 0" />
      </>
    ),
    spark: (
      <>
        <path d="M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7z" />
        <path d="m18 16 .7 2.3L21 19l-2.3.7L18 22l-.7-2.3L15 19l2.3-.7z" />
      </>
    ),
    db: (
      <>
        <ellipse cx="12" cy="5.5" rx="7" ry="2.8" />
        <path d="M5 5.5v6c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-6" />
        <path d="M5 11.5v6c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-6" />
      </>
    ),
    chevron: <path d="m9 6 6 6-6 6" />,
    search: (
      <>
        <circle cx="11" cy="11" r="6.5" />
        <path d="m16 16 4 4" />
      </>
    ),
    library: (
      <>
        <path d="M4 5.5h4v13H4zM10 5.5h4v13h-4z" />
        <path d="m16.5 6 3.2-.8 2 12.4-3.2.8z" />
      </>
    ),
  };
  return (
    <svg
      className="pkico-svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

function expertName(caps: CapabilityCatalog | null, id?: string) {
  if (!id) return "未选择专家";
  if (id === "expert-builder") return "恩久";
  return caps?.experts.find((expert) => expert.id === id)?.name ?? id;
}

const expertCreationRequest =
  /^(?:请[，, ]*)?(?:(?:帮我|为我|给我|我想|我需要|请你)\s*)?(?:创建|新建|新增|做)\s*[^。！？\n]{0,100}?专家(?=$|[\s，,。！？：:]|能|可以|用于|负责|帮我)/u;
const skillCreationRequest = new RegExp(expertCreationRequest.source.replaceAll("专家", "技能"), "u");
const skillInstallationCommand = /^(?:确认安装(?:技能)?|安装(?:这个|该)?技能)[。！!]?$/u;
const isSkillDraft = (id: string) => /^skill-[a-f0-9]{8}$/.test(id);
const expertActivationCommand =
  /^(?:确认启用(?:专家)?|启用(?:这个|该)?专家)[。！!]?$/u;
const expertTrialCommand =
  /^(?:请)?(?:先)?(?:试运行(?:一下|这个专家)?|试一下)(?:[：:]\s*(.+))?[。！!]?$/u;

function skillIdsFor(expert?: ExpertInfo) {
  if (!expert) return [];
  if (expert.kind === "custom")
    return [...expert.skills, ...expert.packageSkills.map((skill) => skill.id)];
  return expert.skills;
}

function packageSkillInfos(expert?: ExpertInfo): SkillInfo[] {
  if (!expert || expert.kind !== "custom") return [];
  return expert.packageSkills.map((skill) => ({
    id: skill.id,
    name: skill.name,
    category: "随包技能",
    description: "随专家包保存的工作方法",
    tools: skill.tools,
    applicableTo: [expert.id],
    installed: true,
  }));
}

function friendlyError(
  error: unknown,
  fallback = "操作未能完成，请稍后重试。",
) {
  let text =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  text = text
    .replace(/^Error invoking remote method '[^']*':\s*/i, "")
    .replace(/^(?:Error|TypeError|RangeError|ReferenceError|SyntaxError):\s*/i, "")
    .trim();
  if (!text) return fallback;
  if (/技能包格式|enjiu-skill-1|格式不支持/i.test(text))
    return "技能包格式不正确，请选择包含 SKILL.md 的目录，或本应用导出的技能包文件。";
  if (/SKILL\.md/i.test(text) && /ENOENT|no such file|not found|lstat/i.test(text))
    return "没有找到 SKILL.md，请重新选择技能目录。";
  if (/Unexpected token|JSON\.parse|JSON 格式/i.test(text))
    return "技能包内容不是有效 JSON，请重新选择或重新导出。";
  if (/(?:[A-Za-z]:\\|\/Users\/|\/home\/)/.test(text)) return fallback;
  if (/企业访问令牌|企业连接.*(未配置|未设置)/.test(text))
    return "企业连接尚未配置，请先在“设置 → 连接”中填写企业访问令牌，再选择知识库。";
  if (/企业 API.*HTTPS|HTTPS.*企业 API/.test(text))
    return "企业 API 地址需使用 HTTPS，请在“设置 → 连接”中检查企业 API 根地址。";
  if (/企业 API 地址无效/.test(text))
    return "企业 API 地址无效，请在“设置 → 连接”中检查企业 API 根地址。";
  if (
    /知识库访问失败|知识库列表格式|知识库.*格式|知识库.*异常|检索结果格式|文档列表格式|规则分块格式|HTTP \d{3}/.test(
      text,
    )
  )
    return "企业知识库暂时无法访问，请检查企业连接和知识库权限后重试。";
  if (/(模型\s*)?API Key/i.test(text) && /设置|配置|填写|未/.test(text))
    return "尚未配置模型 API Key，请先在“设置 → 连接”中完成配置。";
  if (
    /fetch failed|ECONN|ENOTFOUND|socket hang up|网络请求|网络连接|请求超时|连接超时|NetworkError|net::ERR/i.test(
      text,
    )
  )
    return "网络请求未完成，请检查网络或企业连接后重试。";
  if (!/[\u4e00-\u9fff]/.test(text)) return fallback;
  if (
    /Error invoking remote method|TypeError|ReferenceError|SyntaxError|RangeError|ELECTRON|IPC|SQLITE|ENOENT|EACCES|node:|file:\/\/|at .*:\d+:\d+|请求编号冲突|工作区未授权|会话与工作区不匹配|工具或参数不受支持|助手配置无效|助手不存在/.test(
      text,
    )
  )
    return fallback;
  return text;
}

function App() {
  const [data, setData] = useState(empty),
    [caps, setCaps] = useState<CapabilityCatalog | null>(null),
    [market, setMarket] = useState<ExpertMarketList | null>(null),
    [marketDetail, setMarketDetail] = useState<ExpertMarketDetail | null>(null),
    [recommendations, setRecommendations] = useState<ExpertMarketRecommendation[]>([]),
    [marketBusy, setMarketBusy] = useState<string | null>(null),
    [marketError, setMarketError] = useState(""),
    [skillMarket, setSkillMarket] = useState<SkillMarketList | null>(null),
    [skillMarketConfig, setSkillMarketConfig] = useState<SkillMarketConfig | null>(null),
    [skillMarketStatus, setSkillMarketStatus] = useState<Array<{ slug: string; version: string }>>([]),
    [skillMarketBusy, setSkillMarketBusy] = useState<string | null>(null),
    [skillMarketError, setSkillMarketError] = useState(""),
    [view, setView] = useState<
      "home" | "directory" | "session" | "settings" | "schedule" | "plaza" | "projects"
    >("home"),
    [sidebarCollapsed, setSidebarCollapsed] = useState(false),
    [settingsTab, setSettingsTab] = useState<
      "general" | "connection" | "memory" | "about" | "storage"
    >("general"),
    [accountOpen, setAccountOpen] = useState(false),
    [memory, setMemory] = useState<MemoryState | null>(null),
    [memoryText, setMemoryText] = useState(""),
    [settingsBusy, setSettingsBusy] = useState(false),
    [directoryTab, setDirectoryTab] = useState<MarketTab>("专家"),
    [mode, setMode] = useState<TaskMode>("ask"),
    [prompt, setPrompt] = useState(""),
    [composerVersion, setComposerVersion] = useState(0),
    [newProject, setNewProject] = useState(""),
    [nextSessionExpert, setNextSessionExpert] = useState(""),
    [scheduleProject,setScheduleProject] = useState(""),
    [workspace, setWorkspace] = useState(""),
    [session, setSession] = useState(""),
    [expertId, setExpertId] = useState(""),
    [skillsList, setSkillsList] = useState<string[]>([]),
    [connectorsList, setConnectorsList] = useState<string[]>([]),
    [connectorPlugins, setConnectorPlugins] = useState<ConnectorPluginInfo[]>([]),
    [connectorSelections, setConnectorSelections] = useState<string[]>([]),
    [connectorMarket, setConnectorMarket] = useState<ConnectorMarketListInfo | null>(null),
    [connectorMarketConfig, setConnectorMarketConfig] = useState<ConnectorMarketConfigInfo | null>(null),
    [connectorMarketBusy, setConnectorMarketBusy] = useState<string | null>(null),
    [connectorMarketError, setConnectorMarketError] = useState(""),
    [connectorOAuthBusy, setConnectorOAuthBusy] = useState<string | null>(null),
    [connectorApiKeyTarget, setConnectorApiKeyTarget] = useState<ConnectorPluginInfo | null>(null),
    [connectorAccount, setConnectorAccount] = useState<ConnectorAccount | null>(null),
    [managedCatalog, setManagedCatalog] = useState<ConnectorInfo[]>([]),
    [connectorPending, setConnectorPending] = useState(false),
    [connectorMessage, setConnectorMessage] = useState(""),
    [externalDocuments, setExternalDocuments] = useState<ConnectorDocument[]>([]),
    [plazaRefs, setPlazaRefs] = useState<PlazaReference[]>([]),
    [documentPicker, setDocumentPicker] = useState<string | null>(null),
    [picker, setPicker] = useState<
      "root" | "files" | "experts" | "skills" | "connectors" | null
    >(null),
    [pickerQuery, setPickerQuery] = useState(""),
    [pickerAnchor, setPickerAnchor] = useState<{
      left: number;
      top: number;
      bottom: number;
      right: number;
    } | null>(null),
    [detail, setDetail] = useState<Detail | null>(null),
    [followPrompt, setFollowPrompt] = useState(""),
    [draft, setDraft] = useState<ExpertDraft | null>(null),
    [createPending, setCreatePending] = useState(false),
    [trialExpertId, setTrialExpertId] = useState(""),
    [trialWorkspace, setTrialWorkspace] = useState(""),
    [notice, setNotice] = useState(""),
    [readingHistory, setReadingHistory] = useState(false),
    [error, setError] = useState(""),
    [config, setConfig] = useState<Settings | null>(null),
    [update, setUpdate] = useState<UpdateState | null>(null),
    [updateOpen, setUpdateOpen] = useState(false),
    [updateError, setUpdateError] = useState(""),
    [pending, setPending] = useState(false);
  const version = useRef(0),
    history = useRef<HTMLElement>(null),
    followInput = useRef<HTMLTextAreaElement>(null),
    followLatest = useRef(true),
    answers = useRef(new Map<string, { choice: string; text: string }>()),
    eventCache = useRef({ key: "", events: [] as Entry[], after: 0 }),
    scopeRef = useRef({ session: "", draftId: undefined as string | undefined, key: "" }),
    draftNavigation = useRef(0),
    connectorOperation = useRef(0),
    connectorDraftSession = useRef(""),
    connectorDraftRevision = useRef(0),
    draftRef = useRef<ExpertDraft | null>(null),
    sidebarCollapsedRef = useRef(false),
    sidebarReturn = useRef<boolean | null>(null);
  draftRef.current = draft;

  const visibleSession = view === "session" ? session : "";
  const visibleDraft = view === "session" ? draft?.id : undefined;
  const scopeKey = JSON.stringify([visibleSession, visibleDraft]);
  scopeRef.current = { session: visibleSession, draftId: visibleDraft, key: scopeKey };
  async function refresh() {
    const n = ++version.current;
    const scope = scopeRef.current;
    const previous = eventCache.current.key === scope.key ? eventCache.current : undefined;
    const d = await api.state({ session: scope.session, draftId: scope.draftId, after: previous?.after ?? 0 });
    if (n === version.current && scope.key === scopeRef.current.key) {
      const allowed = new Set(d.runs.map(run => run.id));
      const events = (previous?.events.filter(e => allowed.has(e.run)) ?? []).concat(d.events);
      eventCache.current = { key: scope.key, events, after: events.at(-1)?.seq ?? 0 };
      setData({ ...d, events });
    }
    const current = draftRef.current;
    if (current) {
      try {
        const next = await api.expertDraft(current.id);
        if (draftRef.current?.id === next.id) applyRemoteDraft(next);
      } catch {}
    }
    return d;
  }
  async function act(fn: () => Promise<unknown>) {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(friendlyError(e));
    }
  }
  function remember(nextWorkspace: string, nextSession: string) {
    void api
      .rememberUi({
        workspace: nextWorkspace,
        session: nextSession,
        sidebarCollapsed: sidebarCollapsedRef.current,
      })
      .catch(() => {});
  }
  async function loadCapabilities() {
    const value = await api.capabilities();
    setCaps(value);
    return value;
  }

  async function loadMarket() {
    try {
      const [value, recommended] = await Promise.all([
        api.expertMarket({ page: 1, page_size: 50 }),
        api.expertMarketRecommendations().catch(() => ({ items: [], scenario: "" })),
      ]);
      setMarket(value);
      setRecommendations(recommended.items);
      setMarketError("");
      return value;
    } catch (cause) {
      setMarket(null);
      setRecommendations([]);
      setMarketError(friendlyError(cause));
      return undefined;
    }
  }

  async function loadSkillMarket() {
    try {
      const [value, status, config] = await Promise.all([
        api.skillMarket({ page: 1, page_size: 50 }),
        api.skillMarketStatus(),
        api.skillMarketConfig().catch(() => null),
      ]);
      setSkillMarket(value);
      setSkillMarketStatus(status);
      setSkillMarketConfig(config);
      setSkillMarketError("");
      if (config?.disabled.length) await loadCapabilities();
    } catch (cause) {
      setSkillMarket(null);
      setSkillMarketStatus([]);
      setSkillMarketError(friendlyError(cause));
    }
  }

  async function installSkillMarket(slug: string, version: string) {
    if (skillMarketBusy) return;
    const config = skillMarketConfig ?? await api.skillMarketConfig().catch(() => null);
    if (config?.disabled.includes(slug)) {
      setSkillMarketError("该技能已被管理员停用");
      return;
    }
    const needsApproval = Boolean(config?.approval_rules?.[slug]);
    if (needsApproval && !confirm("该技能需要审批，确认安装？")) return;
    setSkillMarketBusy(slug);
    try {
      await api.skillMarketInstall(slug, version, needsApproval);
      await Promise.all([loadSkillMarket(), loadCapabilities()]);
      setNotice("已安装技能 " + slug + " · v" + version);
    } catch (cause) {
      setSkillMarketError(friendlyError(cause));
    } finally {
      setSkillMarketBusy(null);
    }
  }

  async function uninstallSkillMarket(slug: string, version: string) {
    if (skillMarketBusy) return;
    setSkillMarketBusy(slug);
    try {
      await api.skillMarketUninstall(slug, version);
      await Promise.all([loadSkillMarket(), loadCapabilities()]);
      setNotice("已卸载技能 " + slug + " · v" + version);
    } catch (cause) {
      setSkillMarketError(friendlyError(cause));
    } finally {
      setSkillMarketBusy(null);
    }
  }

  useEffect(() => {
    if (view === "directory" && directoryTab === "专家" && caps) void loadMarket();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, directoryTab, caps]);

  useEffect(() => {
    if (view === "directory" && directoryTab === "技能") void loadSkillMarket();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, directoryTab]);

  useEffect(() => {
    if (!detail) setMarketDetail(null);
  }, [detail]);

  useEffect(() => {
    let alive = true;
    void api.expertMarketPendingShare()
      .then((code) => {
        if (alive && code) void act(() => installMarketShare(code));
      })
      .catch(() => {});
    const off = api.onExpertShareCode((code) => {
      if (code) void act(() => installMarketShare(code));
    });
    return () => {
      alive = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function installMarket(bundle: string, version?: string) {
    if (marketBusy) return;
    setMarketBusy(bundle);
    try {
      const value = await api.expertMarketInstall(bundle, version);
      setCaps(value);
      await loadMarket();
      setNotice("已安装并聘用专家");
    } finally {
      setMarketBusy(null);
    }
  }
  async function openMarketDetail(bundle: string) {
    try {
      setMarketDetail(await api.expertMarketDetail(bundle));
    } catch {
      setMarketDetail(null);
    }
  }
  async function installMarketShare(code: string) {
    const resolved = await api.expertMarketResolveShare(code);
    await installMarket(resolved.item.bundle, resolved.version.semver);
    setNotice("已通过分享码安装：" + resolved.item.display_name);
  }
  async function shareMarketExpert(id: string) {
    const info = await api.expertMarketShare(id);
    setNotice("分享码已复制：" + info.code + "（有效期至 " +
      (info.expires_at ? new Date(info.expires_at).toLocaleDateString() : "长期") + "）");
  }
  async function publishExpert(id: string, version: string, changelog: string) {
    const result = await api.expertMarketPublish(id, version, changelog);
    setNotice(result.status === "pending"
      ? "已提交审核，通过后会出现在专家市场"
      : result.repeated ? "该版本已提交过，无需重复发布" : "已发布到专家市场");
  }
  async function updateMarket(id: string) {
    if (marketBusy) return;
    setMarketBusy(id);
    try {
      const value = await api.expertMarketUpdate(id);
      setCaps(value);
      await loadMarket();
      setNotice("专家已更新");
    } finally {
      setMarketBusy(null);
    }
  }
  async function uninstallMarket(id: string) {
    if (marketBusy) return;
    setMarketBusy(id);
    try {
      const value = await api.expertMarketUninstall(id);
      setCaps(value);
      if (expertId === id) {
        setExpertId("");
        setSkillsList([]);
        setConnectorsList([]);
      }
      await loadMarket();
      setNotice("专家已卸载");
    } finally {
      setMarketBusy(null);
    }
  }

  async function refreshConnectorCatalog(reportError = false) {
    const operation = connectorOperation.current;
    try {
      const account = await api.connectorAccount();
      if (operation !== connectorOperation.current) return;
      setConnectorAccount(account);
      const rows = account ? await api.connectorCatalog() : [];
      if (operation === connectorOperation.current) {
        setManagedCatalog(rows);
      }
    } catch (cause) {
      if (operation === connectorOperation.current) {
        setManagedCatalog([]);
        if (reportError) setConnectorMessage(friendlyError(cause));
      }
    }
  }

  async function loadConnectorPlugins() {
    try {
      setConnectorPlugins(await api.connectorPlugins());
    } catch (cause) {
      setConnectorMarketError(friendlyError(cause));
    }
  }

  async function loadConnectorMarket() {
    const operation = connectorOperation.current;
    try {
      const account = await api.connectorAccount();
      if (operation !== connectorOperation.current) return;
      if (!account) {
        setConnectorMarket(null);
        setConnectorMarketConfig(null);
        setConnectorMarketError("");
        return;
      }
      const [list, config] = await Promise.all([
        api.connectorMarket({ page: 1, page_size: 50 }),
        api.connectorMarketConfig().catch(() => null),
      ]);
      if (operation !== connectorOperation.current) return;
      setConnectorMarket(list);
      setConnectorMarketConfig(config);
      setConnectorMarketError("");
    } catch (cause) {
      if (operation !== connectorOperation.current) return;
      setConnectorMarket(null);
      setConnectorMarketConfig(null);
      setConnectorMarketError(friendlyError(cause));
    }
  }

  async function installConnectorPlugin(slug: string, version = "") {
    if (connectorMarketBusy) return;
    setConnectorMarketBusy(slug);
    setConnectorMarketError("");
    try {
      setConnectorPlugins(await api.connectorMarketInstall(slug, version || undefined));
      setNotice("连接器已安装");
    } catch (cause) {
      setConnectorMarketError(friendlyError(cause));
    } finally {
      setConnectorMarketBusy(null);
    }
  }

  async function uninstallConnectorPlugin(slug: string) {
    if (connectorMarketBusy) return;
    if (!window.confirm("卸载后会删除连接器包和本地凭据，已授权的外部账号不受影响。确认卸载？")) return;
    setConnectorMarketBusy(slug);
    setConnectorMarketError("");
    try {
      setConnectorPlugins(await api.connectorMarketUninstall(slug));
      setConnectorSelections((list) => list.filter((item) => item !== slug));
      setNotice("连接器已卸载");
    } catch (cause) {
      setConnectorMarketError(friendlyError(cause));
    } finally {
      setConnectorMarketBusy(null);
    }
  }

  function toggleConnectorPluginEnabled(slug: string, enabled: boolean) {
    void act(async () => {
      setConnectorPlugins(await api.connectorMarketEnable(slug, enabled));
      if (!enabled) setConnectorSelections((list) => list.filter((item) => item !== slug));
    });
  }

  async function connectConnectorPlugin(slug: string, authType: ConnectorPluginInfo["authType"]) {
    if (connectorOAuthBusy) return;
    setConnectorMarketError("");
    if (authType === "api-key") {
      const item = connectorPlugins.find((plugin) => plugin.slug === slug);
      if (item) setConnectorApiKeyTarget(item);
      return;
    }
    if (authType === "none") {
      await loadConnectorPlugins();
      return;
    }
    setConnectorOAuthBusy(slug);
    try {
      const started = await api.connectorOAuthStart(slug);
      setNotice("请在浏览器完成连接器授权，完成后回到桌面。");
      const until = Date.now() + 300_000;
      while (Date.now() < until) {
        const attempt: ConnectorOAuthAttemptInfo = await api.connectorOAuthAttempt(slug, started.id);
        if (attempt.status === "completed") {
          await loadConnectorPlugins();
          setNotice("连接器已连接");
          return;
        }
        if (attempt.status === "cancelled")
          throw Error("连接器授权已取消");
        if (attempt.status === "failed" || attempt.status === "expired")
          throw Error("连接器授权失败，请重试");
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      throw Error("连接器授权已超时，请重试");
    } catch (cause) {
      setConnectorMarketError(friendlyError(cause));
    } finally {
      setConnectorOAuthBusy(null);
    }
  }

  async function disconnectConnectorPlugin(slug: string) {
    if (connectorMarketBusy) return;
    if (!window.confirm("断开后，后续任务将无法使用这个连接器。确认断开？")) return;
    setConnectorMarketBusy(slug);
    setConnectorMarketError("");
    try {
      await api.connectorOAuthDisconnect(slug);
      setConnectorSelections((list) => list.filter((item) => item !== slug));
      await loadConnectorPlugins();
      setNotice("连接器已断开");
    } catch (cause) {
      setConnectorMarketError(friendlyError(cause));
    } finally {
      setConnectorMarketBusy(null);
    }
  }

  useEffect(() => {
    void refreshConnectorCatalog(true);
    void loadConnectorPlugins();
    const resume = () => {
      void refreshConnectorCatalog(true);
      void loadConnectorPlugins();
    };
    window.addEventListener("focus", resume);
    return () => window.removeEventListener("focus", resume);
  }, []);

  useEffect(() => {
    if (view !== "directory" || directoryTab !== "连接器") return;
    void refreshConnectorCatalog(true);
    void loadConnectorPlugins();
    void loadConnectorMarket();
  }, [view, directoryTab]);

  function resetConnectorDraft() {
    connectorDraftRevision.current++;
    connectorDraftSession.current = "";
    setConnectorsList([]);
    setExternalDocuments([]);
    setPlazaRefs([]);
    setDocumentPicker(null);
  }

  async function changeConnectorAccount(action: () => Promise<void>) {
    await action();
    connectorOperation.current++;
    setConnectorAccount(await api.connectorAccount());
    setConnectorPending(false);
    setConnectorMessage("");
    setConnectorSelections([]);
    resetConnectorDraft();
    await refresh();
    await refreshConnectorCatalog(true);
    await Promise.all([loadConnectorPlugins(), loadConnectorMarket()]);
  }

  const github = managedCatalog.find((item) => item.id === "github");
  function taskConnectorSelection(): Start["connectorSelection"] {
    const browse = connectorsList.includes("github");
    if (!browse && !externalDocuments.length) return;
    const bindingId = github?.bindingId;
    if (!bindingId || externalDocuments.some((item) => item.bindingId !== bindingId))
      throw Error("GitHub 授权已变化，请重新选择连接器和外部资料");
    return { bindingId, browse, sources: externalDocuments.map((item) => item.ref) };
  }

  async function connectorAction(action: "authorize" | "test" | "disconnect", selectAfter = false) {
    if (!connectorAccount) {
      await openSettings("connection");
      return;
    }
    if (connectorPending) return;
    const operation = ++connectorOperation.current;
    const draftRevision = connectorDraftRevision.current;
    setConnectorPending(true);
    setConnectorMessage("");
    setError("");
    try {
      if (action === "authorize") {
        if (!github?.available) throw Error(github?.unavailableReason || "GitHub 暂不可用");
        const attempt = await api.connectorAuthorize();
        setConnectorMessage("请在浏览器完成 GitHub 授权，完成后回到桌面。");
        const until = Date.now() + 300_000;
        while (operation === connectorOperation.current && Date.now() < until) {
          const { status } = await api.connectorAttempt(attempt);
          if (operation !== connectorOperation.current) return;
          if (status === "completed") {
            await refreshConnectorCatalog(true);
            if (operation !== connectorOperation.current) return;
            setConnectorMessage("GitHub 已连接");
            setExternalDocuments([]);
            if (selectAfter && connectorDraftRevision.current === draftRevision)
              setConnectorsList((list) => [...new Set([...list, "github"])]);
            return;
          }
          if (status === "cancelled") throw Error("已取消 GitHub 授权");
          if (status === "failed") throw Error("GitHub 授权失败，请重试");
          if (status === "expired") break;
          await new Promise((resolve) => setTimeout(resolve, 1600));
        }
        if (operation === connectorOperation.current) throw Error("授权已超时，请重试");
      } else if (action === "test") {
        if (!github?.bindingId) throw Error("请先连接 GitHub");
        const result = await api.connectorTest(github.bindingId);
        if (operation === connectorOperation.current) setConnectorMessage("连接正常 · " + result.account);
      } else if (confirm("断开后，后续任务将无法使用此 GitHub 授权。确认断开？")) {
        const result = await api.connectorDisconnect();
        if (operation !== connectorOperation.current) return;
        if (!result.upstreamRevoked) {
          setConnectorMessage(
            result.status === "revoking"
              ? "连接器正在解绑，请稍后重试"
              : "解绑失败：" + (result.error || "GitHub 撤销未完成") +
                "。原绑定和凭据已保留，可重试解绑。",
          );
          return;
        }
        resetConnectorDraft();
        setConnectorMessage("GitHub 已断开");
      }
    } catch (cause) {
      if (operation === connectorOperation.current) {
        const message = friendlyError(cause);
        setConnectorMessage(message);
        if (selectAfter) setError(message);
      }
    } finally {
      if (operation === connectorOperation.current) {
        await refreshConnectorCatalog();
        if (operation === connectorOperation.current) setConnectorPending(false);
      }
    }
  }

  async function openSettings(
    tab: "general" | "connection" | "memory" | "about" = "general",
  ) {
    setSettingsTab(tab);
    setAccountOpen(false);
    setView("settings");
    setPicker(null);
    setDetail(null);
    setError("");
    setNotice("");
    setSettingsBusy(true);
    try {
      setConfig(await api.settings());
      setMemory(await api.memory());
      setConnectorAccount(await api.connectorAccount());
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setSettingsBusy(false);
    }
  }

  async function saveConnection() {
    if (!config || settingsBusy) return;
    setSettingsBusy(true);
    setError("");
    setNotice("");
    try {
      await api.configure(config);
      setConfig(await api.settings());
      await loadCapabilities();
      setNotice("连接设置已保存");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setSettingsBusy(false);
    }
  }

  function updateProvider(provider: string) {
    const meta = providerMeta(provider);
    setConfig((current) =>
      current
        ? {
            ...current,
            provider,
            model: meta.defaultModel,
            providers: {
              ...current.providers,
              [provider]: current.providers?.[provider] ?? {
                apiKey: "",
                baseURL: "",
              },
            },
          }
        : current,
    );
  }

  function updateConnection(patch: Partial<ProviderSettings>) {
    setConfig((current) => {
      if (!current) return current;
      const provider = current.provider ?? defaultProvider;
      return {
        ...current,
        providers: {
          ...current.providers,
          [provider]: {
            ...(current.providers?.[provider] ?? {
              apiKey: "",
              baseURL: "",
            }),
            ...patch,
          },
        },
      };
    });
  }

  async function toggleMemory(enabled: boolean) {
    if (settingsBusy) return;
    setSettingsBusy(true);
    setError("");
    try {
      setMemory(await api.setMemoryEnabled(enabled));
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setSettingsBusy(false);
    }
  }

  async function addMemoryEntry() {
    if (settingsBusy || !memoryText.trim()) return;
    setSettingsBusy(true);
    setError("");
    try {
      setMemory(await api.addMemory(memoryText.trim()));
      setMemoryText("");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setSettingsBusy(false);
    }
  }

  async function removeMemoryEntry(id: string) {
    if (settingsBusy) return;
    setSettingsBusy(true);
    setError("");
    try {
      setMemory(await api.removeMemory(id));
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setSettingsBusy(false);
    }
  }

  function applyRemoteDraft(next: ExpertDraft) {
    if (
      draftRef.current?.id === next.id &&
      next.revision < draftRef.current.revision
    )
      return;
    setDraft(next);
  }

  async function openDraft(id: string) {
    const navigation = ++draftNavigation.current;
    const next = await api.expertDraft(id);
    if (navigation !== draftNavigation.current) return;
    setDraft(next);
    setFollowPrompt("");
    setSession(next.sessionId ?? "");
    setWorkspace(data.sessions.find((item) => item.id === next.sessionId)?.workspace ?? "");
    setTrialWorkspace("");
    setTrialExpertId("");
    setView("session");
    setDetail(null);
    setPicker(null);
    setError("");
    setNotice("");
  }

  async function createCapability(message: string, forSkill: boolean) {
    if (createPending || active) return;
    const navigation = draftNavigation.current;
    setCreatePending(true);
    setError("");
    try {
      const next = forSkill ? await api.startSkillCreation(message) : await api.startExpertCreation(message);
      const state = await refresh();
      if (navigation !== draftNavigation.current) return;
      const created = state.sessions.find((item) => item.id === next.sessionId);
      if (!created) throw Error("未找到刚创建的任务，请从最近任务重新打开。");
      selectSession(created, state.runs, next);
      setPrompt("");
      if (forSkill) await loadCapabilities();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setCreatePending(false);
    }
  }

  async function addDraftResource() {
    if (!draft) return;
    try {
      const next = await api.addExpertResource(draft.id);
      if (next) {
        setDraft(next);
        setNotice("资源已加入草稿");
        await loadCapabilities();
      }
    } catch (e) {
      setError(friendlyError(e));
    }
  }

  async function removeDraftResource(name: string) {
    if (!draft) return;
    try {
      const next = await api.removeExpertResource(draft.id, name);
      setDraft(next);
      setNotice("资源已移除");
    } catch (e) {
      setError(friendlyError(e));
    }
  }

  async function runCreateTurn(current: ExpertDraft, message: string) {
    const navigation = draftNavigation.current;
    const runId = await api.start({
      requestId: crypto.randomUUID(),
      mode: "ask",
      agentId: "expert-builder",
      builderDraftId: current.id,
      session: current.sessionId || undefined,
      prompt: message,
      bases: [],
    });
    const state = await refresh();
    if (navigation !== draftNavigation.current) return;
    setFollowPrompt("");
    const run = state.runs.find((item) => item.id === runId);
    const created = state.sessions.find((item) => item.id === run?.session);
    if (created) {
      setSession(created.id);
      setWorkspace(created.workspace);
      remember(created.workspace, created.id);
    }
    const latest = await api.expertDraft(current.id);
    if (navigation === draftNavigation.current) applyRemoteDraft(latest);
    await loadCapabilities();
  }

  async function sendCreate() {
    const message = followPrompt.trim();
    if (!draft || !message || createPending || active) return;
    if ((isSkillDraft(draft.id) ? skillInstallationCommand : expertActivationCommand).test(message)) {
      await enableDraft();
      return;
    }
    const trial = expertTrialCommand.exec(message);
    if (trial) {
      await startTrial(trial[1] ?? "");
      return;
    }
    setCreatePending(true);
    setError("");
    try {
      await runCreateTurn(draft, message);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setCreatePending(false);
    }
  }

  const hiredExperts = caps?.experts.filter((expert) => expert.hired) ?? [];
  const skillTrialExpert = hiredExperts.find((expert) => expert.id === trialExpertId) ?? hiredExperts[0];
  const missingTrialExpert = "请先聘用一位专家，再试运行此技能。";

  async function startTrial(message?: string) {
    if (!draft || active || createPending) return;
    const forSkill = isSkillDraft(draft.id);
    if (!draft.instructions.trim()) {
      setError(forSkill ? "请先在对话中说明技能要怎么做，再试运行" : "请先在对话中说明专家要怎么做，再试运行");
      return;
    }
    const trialAgentId = forSkill ? skillTrialExpert?.id : draft.id;
    if (!trialAgentId) {
      setError(missingTrialExpert);
      return;
    }
    setCreatePending(true);
    setError("");
    try {
      let workspaceId = trialWorkspace;
      if (!workspaceId && (!forSkill || draft.tools.some((tool) => fileTools.includes(tool) || tool.startsWith("create_")))) {
        const picked = await api.workspace();
        if (!picked) return;
        workspaceId = picked;
        setTrialWorkspace(picked);
        await refresh();
      }
      const skills = draft.skills.map((skill) => skill.id);
      const connectorSelection = taskConnectorSelection();
      await api.start({
        requestId: crypto.randomUUID(),
        mode: workspaceId ? "do" : "ask",
        agentId: trialAgentId,
        expertId: trialAgentId,
        ...(forSkill ? { trialSkillDraftId: draft.id } : { trialDraftId: draft.id }),
        draftRevision: draft.revision,
        workspace: workspaceId || undefined,
        prompt: message?.trim() || (forSkill ? "按本轮载入的技能试运行，并说明结果。" : "用测试材料试运行这个专家。"),
        bases: [],
        skills: forSkill ? [] : skills,
        connectors: connectorSelection ? ["github"] : draft.connectors,
        connectorSelection,
      });
      if (message !== undefined) {
        setFollowPrompt("");
        setComposerVersion((value) => value + 1);
      }
      await refresh();

    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setCreatePending(false);
    }
  }

  async function discardExpertCreation() {
    if (!draft || createPending || active) return;
    if (!window.confirm(
      isSkillDraft(draft.id)
        ? "放弃本次创建？尚未安装的技能配置和随附资源将被删除。"
        : "放弃本次创建？尚未启用的专家配置和随附资源将被删除。",
    )) return;
    setCreatePending(true);
    try {
      const { id, revision, generation, sessionId } = draft;
      await api.discardExpertCreation({ id, revision, generation, sessionId });
      draftRef.current = null;
      newTask();
      setNotice("已放弃本次创建");
      await Promise.all([refresh(), loadCapabilities()]);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setCreatePending(false);
    }
  }

  async function enableDraft() {
    if (!draft || createPending || active) return;
    setCreatePending(true);
    setError("");
    try {
      const result = await api.enableExpert({
        id: draft.id,
        revision: draft.revision,
      });
      setCaps(result.catalog);
      applyRemoteDraft(result.draft);
      setFollowPrompt("");
      await refresh();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setCreatePending(false);
    }
  }

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const d = await refresh();
        const value = await loadCapabilities();
        const saved = await api.uiState();
        if (!alive) return;
        sidebarCollapsedRef.current = saved.sidebarCollapsed;
        setSidebarCollapsed(saved.sidebarCollapsed);
        const found = saved.session
          ? d.sessions.find((item) => item.id === saved.session)
          : undefined;
        if (found) {
          selectSession(found, d.runs);
        } else if (
          saved.workspace &&
          d.workspaces.some((item) => item.id === saved.workspace)
        ) {
          setWorkspace(saved.workspace);
        }
        setSkillsList((list) => list.length ? list : []);
      } catch (e) {
        if (alive)
          setError(
            friendlyError(e, "应用初始化未完成，请重新打开应用后重试。"),
          );
      }
    })();
    let refreshing = false, changed = false;
    const off = api.subscribe(async () => {
      changed = true;
      if (refreshing) return;
      refreshing = true;
      try {
        while (alive && changed) {
          changed = false;
          await refresh();
        }
      } catch (e) {
        if (alive) setError(friendlyError(e));
      } finally { refreshing = false; }
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  useEffect(() => {
    void api
      .setActiveSession(view === "session" ? session : "")
      .catch(() => {});
  }, [view, session]);
  useEffect(() => {
    if (view === "settings") {
      if (sidebarReturn.current === null) {
        sidebarReturn.current = sidebarCollapsed;
        sidebarCollapsedRef.current = true;
        setSidebarCollapsed(true);
      }
      return;
    }
    if (sidebarReturn.current !== null) {
      sidebarCollapsedRef.current = sidebarReturn.current;
      setSidebarCollapsed(sidebarReturn.current);
      sidebarReturn.current = null;
    }
  }, [view]);
  useEffect(() => {
    return api.onOpenSession((id) => {
      void (async () => {
        try {
          const next = await refresh();
          const found = next.sessions.find((item) => item.id === id);
          if (found) selectSession(found, next.runs);
        } catch {}
      })();
    });
  }, []);
  useEffect(() => {
    void api.update().then(setUpdate).catch(() => {});
    return api.onUpdate(setUpdate);
  }, []);
  useEffect(() => {
    followLatest.current = true;
    setReadingHistory(false);
    void act(refresh);
  }, [scopeKey]);
  useEffect(() => {
    const box = history.current;
    if (!box) return;
    if (followLatest.current && !box.contains(document.activeElement)) {
      box.scrollTop = box.scrollHeight;
    } else {
      setReadingHistory(box.scrollHeight - box.scrollTop - box.clientHeight >= 48);
    }
  }, [data.events.at(-1)?.seq, scopeKey]);
  const eventsByRun = useMemo(() => {
    const grouped = new Map<string, Entry[]>();
    for (const event of data.events) {
      const rows = grouped.get(event.run);
      if (rows) rows.push(event);
      else grouped.set(event.run, [event]);
    }
    return grouped;
  }, [data.events]);
  useEffect(() => {
    const closeDetail = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (detail) setDetail(null);
        if (picker) setPicker(null);
      }
    };
    window.addEventListener("keydown", closeDetail);
    return () => window.removeEventListener("keydown", closeDetail);
  }, [detail, picker]);

  const fileWorkspaces = data.workspaces.filter((item) => item.kind !== "ask");
  const workspaceObj = data.workspaces.find((item) => item.id === workspace);
  const hasFileAccess = Boolean(newProject || (workspace && workspaceObj?.kind === "files"));
  const sessionObj = data.sessions.find((item) => item.id === session);
  const sessionRuns = data.runs.filter((item) => item.session === session);
  const lastRun = sessionRuns.at(-1);
  const lastRunSkillLabels = (lastRun?.skills ?? []).map((id) => {
    const name = lastRun?.skillNames?.[id] ?? caps?.skills.find((skill) => skill.id === id)?.name ?? id;
    const version = lastRun?.skillVersions?.[id];
    return name + (version ? " · v" + version : "");
  });
  const active = data.runs.find((item) =>
    ["running", "waiting", "cancelling"].includes(item.status),
  );
  const sessionAgent = sessionObj?.agentId;
  const effectiveExpertId = expertId;
  const effectiveExpert = caps?.experts.find(
    (expert) => expert.id === effectiveExpertId,
  );
  const normalSessions = data.sessions.filter((item) => !item.trial);
  const expertNeedsFiles = Boolean(
    effectiveExpert?.tools.some((tool) => fileTools.includes(tool)),
  );
  const skillLabel = (id: string) =>
    caps?.skills.find((item) => item.id === id)?.name ??
    effectiveExpert?.packageSkills.find((item) => item.id === id)?.name ??
    id;
  const skillOwner = effectiveExpert ?? hiredExperts[0];
  const applicableSkills = skillOwner
    ? [
        ...packageSkillInfos(skillOwner),
        ...(caps?.skills ?? []).filter((skill) =>
          skill.installed && skill.source !== "expert" && skill.applicableTo.includes(skillOwner.id)),
      ]
    : [];
  const sessionExpert = caps?.experts.find(
    (expert) => expert.id === sessionAgent,
  );
  const sessionMode = lastRun?.mode ?? "do";
  const sessionWorkspace = workspaceObj;
  const usableSkill = (skill: SkillInfo) => {
    if (
      mode === "ask" &&
      !hasFileAccess &&
      skill.tools.some((tool) =>
        ["list_materials", "read_text", "read_excel"].includes(tool),
      )
    )
      return false;
    if (skill.tools.some((tool) => tool === "github_list_repositories") && !connectorsList.includes("github"))
      return false;
    if (skill.tools.some((tool) => tool === "github_read_document") && !externalDocuments.length)
      return false;
    return true;
  };
  const visibleSkillIds = new Set(
    applicableSkills.filter(usableSkill).map((skill) => skill.id),
  );
  const inlineChips: InlineChip[] = [];
  if (workspaceObj && workspaceObj.kind !== "ask")
    inlineChips.push({
      key: "space",
      label: "资料 · " + lastSegment(workspaceObj.root),
      onRemove: () => setWorkspace(""),
    });
  for (const id of skillsList) {
    if (visibleSkillIds.has(id))
      inlineChips.push({
        key: "skill:" + id,
        label: "推荐 · " + skillLabel(id),
        onRemove: () =>
          setSkillsList((list) => list.filter((item) => item !== id)),
      });
  }
  const hasConnectorInput = externalDocuments.length > 0 || plazaRefs.length > 0 || connectorsList.includes("github");
  const canWriteReport = effectiveExpert?.tools.some(tool => ["create_report","create_word_report"].includes(tool));
  const requiresLocalFiles = expertNeedsFiles && !canWriteReport && !hasConnectorInput;
  const connectorPills = connectorsList
    .map((id) => managedCatalog.find((item) => item.id === id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  const directExperts = hiredExperts.slice(0, 3);

  function switchMode(next: TaskMode) {
    setMode(next);
    setPicker(null);
    if (next === "ask" && !expertId) setSkillsList([]);
    if (next === "do" && !expertId && hiredExperts.length) setExpertId("");
  }
  function selectExpert(id: string) {
    const expert = caps?.experts.find((item) => item.id === id);
    setExpertId(id);
    setSkillsList(skillIdsFor(expert));

    if (workspaceObj?.kind === "ask") setWorkspace("");
    setPicker(null);
    setError("");
  }
  function toggleSkill(id: string) {
    setSkillsList((list) =>
      list.includes(id) ? list.filter((item) => item !== id) : [...list, id],
    );
  }
  function toggleConnector(id: string) {
    if (id !== "github") return;
    if (connectorsList.includes(id)) setConnectorsList((list) => list.filter((item) => item !== id));
    else if (!github?.bound) void connectorAction("authorize", true);
    else setConnectorsList((list) => [...list, id]);
  }
  function toggleConnectorPlugin(slug: string) {
    setConnectorSelections((list) =>
      list.includes(slug) ? list.filter((item) => item !== slug) : [...list, slug],
    );
  }
  async function openPicker(
    group: NonNullable<typeof picker>,
    anchor?: HTMLElement,
  ) {
    setError("");
    if (anchor) setPickerAnchor(anchor.getBoundingClientRect());
    setPickerQuery("");
    setPicker(group);
  }
  function openPickerRoot(anchor: HTMLElement) {
    setError("");
    setPickerAnchor(anchor.getBoundingClientRect());
    setPickerQuery("");
    setPicker("files");
  }
  function openPlaza() {
    setView("plaza"); setPicker(null); setDetail(null); setError(""); setNotice("");
    void refreshConnectorCatalog();
  }
  function quoteFromPlaza(reference: PlazaReference) {
    if (plazaRefs.length >= 8 && !plazaRefs.some((item) => item.kbId === reference.kbId && item.name === reference.name))
      throw Error("本轮最多引用 8 份知识广场资料");
    setPlazaRefs((items) => [...items.filter((item) => item.kbId !== reference.kbId || item.name !== reference.name), reference]);
    connectorDraftSession.current = "";
    setView("home"); setPicker(null); setDetail(null); setError("");
  }

  function openSchedules() {
    setScheduleProject("");
    setView("schedule");
    setPicker(null);
    setDetail(null);
    setError("");
    setNotice("");
  }

  useEffect(() => api.onOpenSchedules(openSchedules), []);

  function goDirectory(tab: MarketTab) {
    setDirectoryTab(tab);
    setPicker(null);
    setDetail(null);
    setError("");
    setView("directory");
  }
  async function pickWorkspace() {
    const id = await api.workspace();
    if (!id) return;
    await refresh();
    setWorkspace(id);
    setPicker(null);
  }
  async function hireReal(id: string, hired: boolean) {
    const value = await api.setExpertHired(id, hired);
    setCaps(value);
    if (!hired && expertId === id) {
      setExpertId("");
      setSkillsList([]);
      setConnectorsList([]);
    }
    return value;
  }
  async function useRealExpert(id: string, sample?: string) {
    const value = await api.capabilities();
    setCaps(value);
    const expert = value.experts.find((item) => item.id === id);
    if (!expert?.hired) throw Error("专家尚未聘用，请重新聘用后再开工");
    const switchingSession = Boolean(sessionObj && sessionObj.agentId !== "expert-builder" && !sessionObj.trial);
    if (switchingSession) {
      setNextSessionExpert(id === sessionObj?.agentId ? "" : id);
    } else if (session) {
      newTask();
    }
    setMode("do");
    setExpertId(id);
    setSkillsList(skillIdsFor(expert));
    setConnectorsList([]);
    if (!switchingSession && workspaceObj?.kind === "ask") setWorkspace("");
    if (sample) setPrompt(sample);
    setComposerVersion((value) => value + 1);
    setView(switchingSession ? "session" : "home");
    setDetail(null);
    setPicker(null);
    setError("");
    if (!switchingSession && !session) remember(workspace, "");
  }
  async function skillPackage(
    action: Parameters<typeof api.skillPackage>[0],
    id?: string,
  ) {
    if (action === "uninstall" && id) {
      const dependents = await api.skillDependents(id);
      const affected = [
        ...dependents.experts.map((name) => "专家：" + name),
        ...dependents.schedules.map((name) => "定时计划：" + name),
      ];
      if (!confirm(
        "卸载后会实际删除受管技能包、版本和资源，用户源文件不受影响。\n" +
        (affected.length ? "受影响依赖：\n" + affected.join("\n") : "未发现专家或定时计划依赖。") +
        "\n\n确认卸载？",
      )) return false;
    }
    const value = await api.skillPackage(action, id);
    setCaps(value);
    if (id && (action === "disable" || action === "uninstall"))
      setSkillsList((list) => list.filter((key) => !key.startsWith(id + "@")));
    return true;
  }
  function useSkill(id: string) {
    if (!applicableSkills.some((skill) => skill.id === id)) {
      setError("该技能不适用于当前专家，请先选择对应专家");
      return;
    }
    setSkillsList((list) => (list.includes(id) ? list : [...list, id]));
    setView("home");
    setDetail(null);
    setError("");
  }
  function useConnector(id: string) {
    if (id !== "github" || !github?.bound) return;
    setConnectorsList((list) => [...new Set([...list, id])]);
    setView("home");
    setDetail(null);
    setError("");
  }
  function createIntent(tab: Exclude<MarketTab, "连接器">) {
    newTask();
    setMode("ask");
    setExpertId("");
    setSkillsList([]);
    setConnectorsList([]);
    setWorkspace("");
    setPrompt(createPrompts[tab]);
  }
  function selectSession(item: Session, runs = data.runs, initialDraft: ExpertDraft | null = null) {
    setNextSessionExpert("");
    if (connectorDraftSession.current !== item.id) resetConnectorDraft();
    connectorDraftSession.current = item.id;
    const navigation = ++draftNavigation.current;
    setDraft(initialDraft);
    setTrialWorkspace("");
    setTrialExpertId("");
    setSession(item.id);
    setWorkspace(item.workspace);
    setView("session");
    setFollowPrompt("");
    setNotice("");
    setError("");
    setPicker(null);
    setDetail(null);
    remember(item.workspace, item.id);
    if (item.agentId === "expert-builder" && !initialDraft) {
      const run = runs.find((row) => row.session === item.id && row.draftId);
      if (run?.draftId) {
        void api.sessionDraft(run.draftId, item.id).then((next) => {
          if (next && navigation === draftNavigation.current)
            setDraft(next);
        }).catch((e) => setError(friendlyError(e)));
      }
    }
  }
  function toggleSidebar() {
    const next = !sidebarCollapsed;
    sidebarCollapsedRef.current = next;
    setSidebarCollapsed(next);
    if (view === "settings") sidebarReturn.current = null;
    setAccountOpen(false);
    remember(workspace, session);
  }

  function newTask() {
    setNewProject("");
    setNextSessionExpert("");
    setExpertId("");
    setSkillsList([]);
    setConnectorSelections([]);
    setWorkspace("");
    resetConnectorDraft();
    draftNavigation.current++;
    setSession("");
    setView("home");
    setFollowPrompt("");
    setDraft(null);
    setNotice("");
    setPicker(null);
    setDetail(null);
    setPrompt("");
    setComposerVersion((value) => value + 1);
    setError("");
    remember("", "");
  }
  async function send() {
    if (pending || createPending || active) return;
    if (!prompt.trim()) {
      setError("请输入任务或问题");
      return;
    }
    const message = prompt.trim();
    const skillIntent = skillCreationRequest.exec(message)?.[0];
    const expertIntent = expertCreationRequest.exec(message)?.[0];
    const creatingSkill = Boolean(skillIntent && (!expertIntent || skillIntent.length < expertIntent.length));
    if (creatingSkill || expertIntent) {
      await createCapability(message, creatingSkill);
      return;
    }
    const chosen = expertId;
    const expert = chosen ? caps?.experts.find((item) => item.id === chosen) : undefined;
    if (chosen && !expert?.hired) {
      setError("该专家未聘用，请先到能力扩展聘用");
      return;
    }
    if (mode === "do" && requiresLocalFiles && !hasFileAccess) {
      setError("该专家需要资料文件夹，请从 ＋ 添加资料");
      return;
    }
    setPending(true);
    setError("");
    try {
      const requestId = crypto.randomUUID();
      const id = await api.start({
        requestId,
        mode,
        expertId: chosen || undefined,
        projectId: newProject || undefined,
        workspace: workspaceObj?.kind === "files" ? workspace : undefined,
        prompt: prompt.trim(),
        bases: [],
        skills: skillsList,
        connectors: connectorsList,
        connectorSelections: connectorSelections.length
          ? connectorSelections.map((slug) => ({ slug, tools: [] }))
          : undefined,
        connectorSelection: taskConnectorSelection(),
        plazaRefs: plazaRefs.length ? plazaRefs.map((item) => item.ref) : undefined,
      } satisfies Start);
      const d = await refresh();
      const nextSession = d.runs.find((item) => item.id === id)?.session;
      if (nextSession) {
        connectorDraftSession.current = nextSession;
        const nextSessionObj = d.sessions.find((item) => item.id === nextSession);
        setSession(nextSession);
        if (nextSessionObj) setWorkspace(nextSessionObj.workspace);
        setView("session");
        remember(nextSessionObj?.workspace ?? workspace, nextSession);
      }
      setPrompt("");
      setComposerVersion((value) => value + 1);
      setPicker(null);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setPending(false);
    }
  }
  async function followUp() {
    if (sessionObj?.agentId === "expert-builder" || (!sessionObj && draft)) {
      if (draft && !(draft.enabledVersion && draft.enabledRevision === draft.revision))
        await sendCreate();
      return;
    }
    if (!sessionObj || !followPrompt.trim() || pending || active) return;
    setPending(true);
    setError("");
    try {
      await api.start({
        requestId: crypto.randomUUID(),
        mode: lastRun?.mode ?? "do",
        agentId: nextSessionExpert || sessionObj.agentId,
        skills: nextSessionExpert ? skillsList : undefined,
        connectorSelections: connectorSelections.length
          ? connectorSelections.map((slug) => ({ slug, tools: [] }))
          : undefined,
        workspace: sessionObj.workspace,
        session: sessionObj.id,
        prompt: followPrompt.trim(),
        bases: [],
        connectorSelection: connectorDraftSession.current === sessionObj.id ? taskConnectorSelection() : undefined,
        plazaRefs: connectorDraftSession.current === sessionObj.id && plazaRefs.length ? plazaRefs.map((item) => item.ref) : undefined,
      });
      setFollowPrompt("");
      setNextSessionExpert("");
      await refresh();
      remember(sessionObj.workspace, sessionObj.id);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setPending(false);
    }
  }
  function openUpdate() {
    setUpdateOpen(true);
    setUpdateError("");
    if (!update)
      void api
        .update()
        .then(setUpdate)
        .catch(() => {});
  }
  async function updateAction(fn: () => Promise<UpdateState>) {
    setUpdateError("");
    try {
      setUpdate(await fn());
    } catch (e) {
      setUpdateError(friendlyError(e, "更新操作未完成，请检查网络后重试。"));
    }
  }
  function installUpdate(modeValue: "now" | "after-task") {
    return updateAction(async () => {
      await api.rememberUi({
        workspace,
        session,
        sidebarCollapsed: sidebarCollapsedRef.current,
      });
      return api.installUpdate(modeValue);
    });
  }
  function recentRuns(item: Session) {
    const runs = data.runs.filter((run) => run.session === item.id);
    return runs.at(-1);
  }
  function pickerContent() {
    if (!picker) return null;
    const rootGroup = picker;
    const query = pickerQuery.trim().toLowerCase();
    const matched = (...values: string[]) =>
      !query || values.join(" ").toLowerCase().includes(query);
    const experts = hiredExperts.filter((expert) =>
      matched(expert.name, expert.domain, expert.description),
    );
    const skillOptions = applicableSkills
      .filter(usableSkill)
      .filter((skill) => matched(skill.name, skill.description, skill.category));
    const connectors = managedCatalog.filter((connector) =>
      matched(
        connector.name,
        connector.system,
        connector.description,
        connector.scope,
      ),
    );
    const spaceBelow = pickerAnchor
      ? window.innerHeight - pickerAnchor.bottom - 12
      : 0;
    const spaceAbove = pickerAnchor ? pickerAnchor.top - 12 : 0;
    const openBelow =
      spaceBelow >= 322 || spaceBelow >= spaceAbove;
    const pickerStyle = pickerAnchor
      ? {
          left: Math.max(
            12,
            Math.min(pickerAnchor.left, window.innerWidth - 540),
          ),
          ...(openBelow
            ? { top: pickerAnchor.bottom + 8 }
            : {
                bottom: Math.max(
                  12,
                  window.innerHeight - pickerAnchor.top + 8,
                ),
              }),
        }
      : undefined;
    const rootButton = (
      id: "files" | "experts" | "skills" | "connectors",
      label: string,
      icon: PickerIconName,
    ) => (
      <button
        type="button"
        className={
          "pkroot" +
          (rootGroup === id || (picker === "root" && id === "files")
            ? " on"
            : "")
        }
        aria-expanded={rootGroup === id}
        onClick={() => void openPicker(id)}
      >
        <span className="pkrootic">
          <PickerIcon name={icon} />
        </span>
        <span className="pkrootname">{label}</span>
        <span className="pkrootarrow">
          <PickerIcon name="chevron" />
        </span>
      </button>
    );
    const search = (placeholder: string) => (
      <label className="pkfind">
        <PickerIcon name="search" />
        <input
          className="pkinput"
          type="search"
          value={pickerQuery}
          onChange={(event) => setPickerQuery(event.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          autoFocus
        />
      </label>
    );

    return (
      <>
        <div className="picker-backdrop" onClick={() => setPicker(null)} />
        <div
          className="pickwrap"
          style={pickerStyle}
          role="dialog"
          aria-label="添加任务内容"
        >
          <div className="pickmain">
            <div className="pkroots">{rootButton("files", "添加文件", "clip")}</div>
            <div className="pkroots">
              {rootButton("experts", "专家", "profile")}
              {rootButton("skills", "技能", "spark")}
              {rootButton("connectors", "连接器", "db")}
            </div>
          </div>
          {picker !== "root" && (
            <div className="picksub">
              {picker === "files" && (
                <div className="pklist">
                  <button
                    type="button"
                    className="pkrow"
                    onClick={() => void pickWorkspace()}
                  >
                    <span className="picker-symbol">＋</span>
                    <span className="pkcol">
                      <span className="pkname">选择资料文件夹</span>
                      <small>本轮任务读取该目录中的材料</small>
                    </span>
                  </button>
                  <button type="button" className="pkrow" onClick={openPlaza}>
                    <span className="picker-symbol" aria-hidden="true">广</span>
                    <span className="pkcol"><span className="pkname">知识广场</span><small>浏览并引用已分享的资料</small></span>
                  </button>
                  {github?.bindingId && <button type="button" className="pkrow"
                    onClick={() => { setPicker(null); setDocumentPicker(github.bindingId!); }}>
                    <span className="picker-symbol">G</span>
                    <span className="pkcol"><span className="pkname">GitHub</span><small>已接入的外部知识库</small></span>
                  </button>}
                  {fileWorkspaces.map((item) => (
                    <button
                      type="button"
                      className={
                        "pkrow" + (workspace === item.id ? " on" : "")
                      }
                      key={item.id}
                      onClick={() => {
                        setWorkspace(item.id);
                        setPicker(null);
                      }}
                    >
                      <span className="picker-symbol">
                        {lastSegment(item.root).slice(0, 1)}
                      </span>
                      <span className="pkcol">
                        <span className="pkname">{lastSegment(item.root)}</span>
                        <small>{item.root}</small>
                      </span>
                      {workspace === item.id && (
                        <span className="pktick" aria-hidden="true">
                          ✓
                        </span>
                      )}
                    </button>
                  ))}
                  {workspace && (
                    <button
                      type="button"
                      className="pkfootbtn"
                      onClick={() => {
                        setWorkspace("");
                        setPicker(null);
                      }}
                    >
                      <span className="pkfoot-arrow">×</span>
                      <span>移出本轮资料</span>
                    </button>
                  )}
                </div>
              )}
              {picker === "experts" && (
                <>
                  {search("搜索专家")}
                  <div className="pklist">
                    {experts.length ? (
                      experts.map((expert) => (
                        <button
                          type="button"
                          className={
                            "pkrow" + (expertId === expert.id ? " on" : "")
                          }
                          key={expert.id}
                          aria-pressed={expertId === expert.id}
                          onClick={() => selectExpert(expert.id)}
                        >
                          <span
                            className="pk-avatar"
                            style={{
                              background: pickerTint(expert.name),
                              color: pickerInk(expert.name),
                            }}
                          >
                            {expert.name.slice(0, 1)}
                          </span>
                          <span className="pkname">{expert.name}</span>
                          {expertId === expert.id && (
                            <span className="pktick" aria-hidden="true">
                              ✓
                            </span>
                          )}
                        </button>
                      ))
                    ) : (
                      <p className="pickempty">
                        {query ? "没有匹配的专家" : "还没有聘用专家"}
                      </p>
                    )}
                  </div>
                  <div className="pkfoot">
                    <button
                      type="button"
                      className="pkfootbtn"
                      onClick={() => goDirectory("专家")}
                    >
                      <span className="pkfoot-arrow">→</span>
                      <span>召唤更多专家</span>
                    </button>
                  </div>
                </>
              )}
              {picker === "skills" && (
                <>
                  {search("搜索技能")}
                  <div className="pklist">
                    {skillOptions.length ? (
                      skillOptions.map((skill) => (
                        <button
                          type="button"
                          className={
                            "pkrow" + (skillsList.includes(skill.id) ? " on" : "")
                          }
                          key={skill.id}
                          aria-pressed={skillsList.includes(skill.id)}
                          onClick={() => toggleSkill(skill.id)}
                        >
                          <span
                            className="pk-square"
                            style={{
                              background: pickerTint(skill.name),
                              color: pickerInk(skill.name),
                            }}
                          >
                            <PickerIcon name="spark" />
                          </span>
                          <span className="pkcol">
                            <span className="pkname">{skill.name}</span>
                            <small>{skill.description}</small>
                          </span>
                          {skillsList.includes(skill.id) && (
                            <span className="pktick" aria-hidden="true">
                              ✓
                            </span>
                          )}
                        </button>
                      ))
                    ) : (
                      <p className="pickempty">
                        {query ? "没有匹配的技能" : "当前上下文没有可选用技能"}
                      </p>
                    )}
                  </div>
                  <div className="pkfoot">
                    <button
                      type="button"
                      className="pkfootbtn"
                      onClick={() => goDirectory("技能")}
                    >
                      <span className="pkfoot-arrow">→</span>
                      <span>管理技能</span>
                    </button>
                  </div>
                </>
              )}
              {picker === "connectors" && (
                <>
                  {search("搜索连接器")}
                  {connectorMessage && <p role="status" className="pickempty">{connectorMessage}</p>}
                  {!connectorAccount && <button type="button" className="pkrow" onClick={() => void openSettings("connection")}>登录恩久账号</button>}
                  <div className="pklist">
                    {connectors.length ? (
                      connectors.map((connector) => {
                        const disabled = connectorPending || !connector.available;
                        return (
                          <button
                            type="button"
                            disabled={disabled}
                            className={
                              "pkrow" +
                              (connectorsList.includes(connector.id) ? " on" : "") +
                              (disabled ? " disabled" : "")
                            }
                            key={connector.id}
                            aria-pressed={connectorsList.includes(connector.id)}
                            onClick={() => toggleConnector(connector.id)}
                          >
                            <span
                              className="pk-square"
                              style={{
                                background: pickerTint(connector.system),
                                color: pickerInk(connector.system),
                              }}
                            >
                              {connector.system.slice(0, 1)}
                            </span>
                            <span className="pkcol">
                              <span className="pkname">{connector.name}</span>
                              <small>
                                {connector.unavailableReason || connector.scope}
                              </small>
                            </span>
                            {!connector.available ? <span>不可用</span> : !connector.bound &&
                              <span>{connectorStatus(connector) === "需重新授权" ? "重新授权" : "连接"}</span>}
                            {connectorsList.includes(connector.id) && (
                              <span className="pktick" aria-hidden="true">
                                ✓
                              </span>
                            )}
                          </button>
                        );
                      })
                    ) : (
                      <p className="pickempty">
                        {query ? "没有匹配的连接器" : "暂无可用连接器"}
                      </p>
                    )}
                  </div>
                  {connectorPlugins.length > 0 && (
                    <div className="pklist">
                      {connectorPlugins
                        .filter((item) =>
                          matched(item.displayName, item.description, item.category),
                        )
                        .map((item) => {
                          const connected = item.status === "已连接";
                          const disabled = !item.enabled || !connected;
                          return (
                            <button
                              type="button"
                              disabled={disabled}
                              className={
                                "pkrow" +
                                (connectorSelections.includes(item.slug) ? " on" : "") +
                                (disabled ? " disabled" : "")
                              }
                              key={item.slug}
                              aria-pressed={connectorSelections.includes(item.slug)}
                              onClick={() => toggleConnectorPlugin(item.slug)}
                            >
                              <span
                                className="pk-square"
                                style={{
                                  background: pickerTint(item.displayName),
                                  color: pickerInk(item.displayName),
                                }}
                              >
                                {item.displayName.slice(0, 1)}
                              </span>
                              <span className="pkcol">
                                <span className="pkname">{item.displayName}</span>
                                <small>
                                  {item.enabled ? item.status : "已停用"} · v{item.version}
                                </small>
                              </span>
                              {!connected && <span>未连接</span>}
                              {connectorSelections.includes(item.slug) && (
                                <span className="pktick" aria-hidden="true">
                                  ✓
                                </span>
                              )}
                            </button>
                          );
                        })}
                    </div>
                  )}
                  <div className="pkfoot">
                    <button
                      type="button"
                      className="pkfootbtn"
                      onClick={() => goDirectory("连接器")}
                    >
                      <span className="pkfoot-arrow">→</span>
                      <span>管理连接器</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </>
    );
  }
  function home() {
    const samples =
      (effectiveExpert?.samples?.length
        ? effectiveExpert.samples
        : hiredExperts[0]?.samples) ?? [];
    const sampleIcons = ["search", "file", "chat"] as const;
    const homeChips = [
      ...inlineChips.filter((chip) => chip.key === "space"),
      ...plazaRefs.map((item) => ({
        key: "plaza:" + item.ref, label: "广场 · " + item.name,
        onRemove: () => setPlazaRefs((items) => items.filter((entry) => entry.ref !== item.ref)),
      })),
      ...externalDocuments.map((item) => ({
        key: "external:" + item.ref,
        label: item.repository + " · " + item.path,
        onRemove: () => setExternalDocuments((items) => items.filter((entry) => entry.ref !== item.ref)),
      })),
    ];
    const recentAsks = normalSessions
      .filter((item) => recentRuns(item)?.mode === "ask")
      .slice(0, 3);
    const metaChips = (
      <>
        <select className="project-selector" aria-label="任务所属工作区" value={newProject} onChange={e=>setNewProject(e.target.value)}>
          <option value="">独立任务</option>{data.projects?.filter(p=>p.status==="active").map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {expertId && effectiveExpert && (
          <button
            type="button"
            className="entry-chip"
            onClick={(event) => void openPicker("experts", event.currentTarget)}
          >
            {effectiveExpert.name}
          </button>
        )}
        {connectorPills.map((connector) => (
          <span className="connector-pill" key={connector.id}>
            <button type="button" className="connector-pill-label"
              onClick={(event) => void openPicker("connectors", event.currentTarget)}>{connector.name}</button>
            <button
              type="button"
              onClick={() => toggleConnector(connector.id)}
              aria-label={"移出 " + connector.name}
            >
              ×
            </button>
          </span>
        ))}
        {connectorSelections.map((slug) => {
          const plugin = connectorPlugins.find((item) => item.slug === slug);
          const name = plugin?.displayName ?? slug;
          return (
            <span className="connector-pill" key={slug}>
              <button
                type="button"
                className="connector-pill-label"
                onClick={(event) => void openPicker("connectors", event.currentTarget)}
              >
                {name}
              </button>
              <button
                type="button"
                onClick={() => toggleConnectorPlugin(slug)}
                aria-label={"移出 " + name}
              >
                ×
              </button>
            </span>
          );
        })}
      </>
    );
    const hint = active
      ? "已有任务正在运行，请先回到会话处理"
      : mode === "do" && requiresLocalFiles && !hasFileAccess
        ? "该专家需要资料文件夹"
        : "";
    const plus = (
      <button
        type="button"
        className="plusbtn"
        aria-label="添加资料、专家、技能或连接器"
        title="添加资料、专家、技能或连接器"
        onClick={(event) => openPickerRoot(event.currentTarget)}
      >
        <EntryIcon name="plus" />
      </button>
    );
    const sendButton = (label: string) => (
      <button
        type="button"
        className="send"
        disabled={pending || createPending || Boolean(active)}
        onClick={() => void send()}
        aria-label={label}
        title={hint || label + "（Ctrl + Enter）"}
      >
        <EntryIcon name="arrow" />
      </button>
    );

    return (
      <section
        className={"entry " + (mode === "ask" ? "ask-entry" : "do-entry")}
      >
        <div className="entry-switch">
          <ModeSwitch mode={mode} onChange={switchMode} />
        </div>
        <div className="entry-core">
          <h1 className="entry-q">
            {mode === "ask" ? "有什么想先问清的？" : "这次要一起做什么？"}
          </h1>
          {mode === "ask" ? (
            <>
              <div className="askbox">
                <div className="askmain">
                  {plus}
                  <TokenInput
                    value={prompt}
                    version={composerVersion}
                    chips={homeChips}
                    placeholder="问问恩久：校本口径、材料要点"
                    disabled={Boolean(active) || createPending}
                    autoFocus={false}
                    onChange={setPrompt}
                    onSubmit={() => void send()}
                  />
                  {sendButton("提问")}
                </div>
                <div className="askmeta">{metaChips}</div>
              </div>
              {error && (
                <div className="inline-error entry-error" role="alert">
                  {error}
                </div>
              )}
              {hint && <div className="entry-hint">{hint}</div>}
              <div className="entry-list">
                <div className="entry-label">试试这样问</div>
                {samples.slice(0, 3).map((sample, index) => (
                  <button
                    type="button"
                    key={sample}
                    className="askline"
                    onClick={() => {
                      setPrompt(sample);
                      setComposerVersion((value) => value + 1);
                    }}
                  >
                    <span className="askline-ic">
                      <EntryIcon name={sampleIcons[index] ?? "chat"} />
                    </span>
                    <span>{sample}</span>
                  </button>
                ))}
              </div>
              {recentAsks.length > 0 && (
                <div className="entry-list recentbox">
                  <div className="entry-label">最近问过</div>
                  {recentAsks.map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      className="recentrow"
                      onClick={() => selectSession(item)}
                    >
                      <span>{item.title || "未命名会话"}</span>
                      <small>
                        {data.runs.filter((run) => run.session === item.id).length} 条对话
                      </small>
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="docard">
                <div className="do-row">
                  <TokenInput
                    value={prompt}
                    version={composerVersion}
                    chips={homeChips}
                    placeholder="说清要交什么：给谁看、做什么用、有什么要求"
                    disabled={Boolean(active) || createPending}
                    autoFocus={false}
                    onChange={setPrompt}
                    onSubmit={() => void send()}
                  />
                </div>
                <div className="dotools">
                  {plus}
                  {metaChips}
                  <span className="askgrow" />
                  {sendButton("开始工作")}
                </div>
              </div>
              {error && (
                <div className="inline-error entry-error" role="alert">
                  {error}
                </div>
              )}
              {hint && <div className="entry-hint">{hint}</div>}
              {!hiredExperts.length ? (
                <div className="cap-empty home-empty">
                  <b>未选择专家也可以直接开始</b>
                  <small>需要专用角色时，再到能力扩展聘用。</small>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => setView("directory")}
                  >
                    去能力扩展
                  </button>
                </div>
              ) : (
                <div className="taskgrid">
                  {directExperts.map((expert) => (
                    <button
                      type="button"
                      key={expert.id}
                      className="taskcard"
                      onClick={() => {
                        selectExpert(expert.id);
                        const sample = expert.samples?.[0];
                        if (sample) {
                          setPrompt(sample);
                          setComposerVersion((value) => value + 1);
                        }
                      }}
                    >
                      <span className="tasktop">
                        <span className="taskic">
                          <EntryIcon name="file" />
                        </span>
                        <em className="tryhint">试一试</em>
                      </span>
                      <b>{expert.name}</b>
                      <small>{expert.description || expert.domain}</small>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
        {pickerContent()}
      </section>
    );
  }
  function settingsView() {
    const tabs = [
      ["general", "通用"],
      ["connection", "连接"],
      ["memory", "记忆"],
      ["storage", "工作区与存储"],
      ["about", "关于"],
    ] as const;
    return (
      <section className="settings-page">
        <nav className="settings-menu" aria-label="设置分类">
          {tabs.map(([id, label]) => (
            <button
              type="button"
              key={id}
              className={settingsTab === id ? "on" : ""}
              onClick={() => {
                setSettingsTab(id);
                setError("");
                setNotice("");
              }}
            >
              <span>{label}</span>
              {id === "memory" && memory?.items.length ? (
                <small>{memory.items.length}</small>
              ) : null}
            </button>
          ))}
        </nav>
        <div className="settings-main">
          {(error || notice) && (
            <div className="settings-message">
              {error && <div className="inline-error" role="alert">{error}</div>}
              {notice && <div className="draft-notice">{notice}</div>}
            </div>
          )}
          <div className="settings-content">
          {settingsTab === "storage" && <StoragePanel/>}
          {settingsTab === "general" && (
            <>
              <section className="settings-card settings-profile-card">
                <span className="settings-avatar">本</span>
                <div>
                  <h2>本机用户</h2>
                  <p>个人工作台 · 本地账户</p>
                </div>
              </section>
              <section className="settings-card">
                <h3>工作台</h3>
                <dl className="settings-kv">
                  <div>
                    <dt>数据</dt>
                    <dd>会话、记忆和设置保存在本机</dd>
                  </div>
                  <div>
                    <dt>版本</dt>
                    <dd>v{update?.currentVersion ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>企业连接</dt>
                    <dd>使用“连接”中的企业地址和令牌</dd>
                  </div>
                </dl>
                <p className="settings-note">
                  当前版本未接入学校账号；如需使用企业知识库，请先在“连接”中完成配置。
                </p>
              </section>
            </>
          )}
          {settingsTab === "connection" && (
            <section className="settings-card">
              <h3>模型连接</h3>
              <p className="settings-note">
                模型 API Key 由 Windows 加密保存，留空保留已保存的 Key。
                DeepSeek 官方走内置适配器，其他服务商经 pi-ai 路由。
              </p>
              {config ? (
                <form
                  className="settings-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveConnection();
                  }}
                >
                  <label>
                    模型服务商
                    <select
                      value={modelProvider}
                      onChange={(event) => updateProvider(event.target.value)}
                    >
                      {modelProviders.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    模型名称
                    <input
                      value={config.model}
                      placeholder={modelMeta.hint}
                      onChange={(event) =>
                        setConfig({ ...config, model: event.target.value })
                      }
                    />
                  </label>
                  {modelProvider !== defaultProvider && (
                    <label>
                      Base URL
                      <input
                        value={modelConnection?.baseURL ?? ""}
                        placeholder={
                          modelMeta.custom
                            ? "https://example.com/v1"
                            : "留空使用官方端点，可填代理地址"
                        }
                        onChange={(event) =>
                          updateConnection({ baseURL: event.target.value })
                        }
                      />
                    </label>
                  )}
                  {modelMeta.custom && (
                    <>
                      <label>
                        上下文窗口（tokens）
                        <input
                          type="number"
                          min={1024}
                          value={modelConnection?.contextWindow ?? 131072}
                          onChange={(event) =>
                            updateConnection({
                              contextWindow: event.target.value
                                ? Number(event.target.value)
                                : undefined,
                            })
                          }
                        />
                      </label>
                      <label>
                        最大输出（tokens）
                        <input
                          type="number"
                          min={256}
                          value={modelConnection?.maxTokens ?? 16384}
                          onChange={(event) =>
                            updateConnection({
                              maxTokens: event.target.value
                                ? Number(event.target.value)
                                : undefined,
                            })
                          }
                        />
                      </label>
                    </>
                  )}
                  <label>
                    模型 API Key
                    <input
                      type="password"
                      value={modelConnection?.apiKey ?? ""}
                      placeholder={
                        modelConnection?.hasKey
                          ? "留空保留已保存的 Key"
                          : "填写该服务商的 API Key"
                      }
                      onChange={(event) =>
                        updateConnection({ apiKey: event.target.value })
                      }
                    />
                  </label>
                  <div className="settings-form-actions">
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => void openSettings("connection")}
                      disabled={settingsBusy}
                    >
                      重新读取
                    </button>
                    <button className="primary" disabled={settingsBusy}>
                      {settingsBusy ? "保存中…" : "保存连接"}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="settings-empty">
                  <p>正在读取连接设置…</p>
                  <button
                    type="button"
                    onClick={() => void openSettings("connection")}
                  >
                    重新读取
                  </button>
                </div>
              )}
            </section>
          )}
          {settingsTab === "connection" && (
            <ConnectorAccountSettings key={connectorAccount?.endpoint + ":" + connectorAccount?.username}
              account={connectorAccount}
              login={(endpoint, username, password) => changeConnectorAccount(() => api.connectorLogin(endpoint, username, password))}
              logout={() => changeConnectorAccount(() => api.connectorLogout())}
            />
          )}
          {settingsTab === "memory" && (
            <section className="settings-card">
              <div className="settings-card-head">
                <div>
                  <h3>长期记忆</h3>
                  <p>
                    手动添加的偏好会在之后的任务中作为背景参考；创建专家不会使用长期记忆。
                  </p>
                </div>
                <label className="settings-switch">
                  <input
                    type="checkbox"
                    checked={Boolean(memory?.enabled)}
                    disabled={!memory || settingsBusy}
                    onChange={(event) => void toggleMemory(event.target.checked)}
                  />
                  <span>{memory?.enabled ? "已启用" : "未启用"}</span>
                </label>
              </div>
              {memory ? (
                <>
                  <div className="memory-add">
                    <input
                      value={memoryText}
                      maxLength={200}
                      placeholder="如：交付物默认导出 Word"
                      onChange={(event) => setMemoryText(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") void addMemoryEntry();
                      }}
                    />
                    <button
                      type="button"
                      className="primary"
                      disabled={settingsBusy || !memoryText.trim()}
                      onClick={() => void addMemoryEntry()}
                    >
                      添加
                    </button>
                  </div>
                  {memory.items.length ? (
                    <div className="memory-list">
                      {memory.items.map((item) => (
                        <div className="memory-row" key={item.id}>
                          <div>
                            <b>{item.text}</b>
                            <small>
                              {item.createdAt} · {item.source}
                            </small>
                          </div>
                          <button
                            type="button"
                            className="quiet"
                            disabled={settingsBusy}
                            onClick={() => void removeMemoryEntry(item.id)}
                          >
                            删除
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="settings-empty">还没有长期记忆。</p>
                  )}
                  <p className="settings-note">
                    当前由你手动添加，不会自动从任务内容中提取；关闭后已有记忆保留，但不再参与新任务。
                  </p>
                </>
              ) : (
                <p className="settings-empty">正在读取记忆…</p>
              )}
            </section>
          )}
          {settingsTab === "about" && (
            <>
              <section className="settings-card">
                <h3>软件更新</h3>
                <div className="settings-update-row">
                  <span>{updateLabel(update)}</span>
                  <button type="button" onClick={openUpdate}>
                    打开更新
                  </button>
                </div>
                <p className="settings-note">
                  当前版本 v{update?.currentVersion ?? "—"}。安装版支持自动更新，便携版需重新下载安装包。
                </p>
              </section>
              <section className="settings-card">
                <h3>关于恩久工作台</h3>
                <p className="settings-note">
                  本地桌面智能体工作台。会话、记忆和连接凭据保存在本机；企业连接只上传任务所需内容。
                </p>
              </section>
            </>
          )}
          </div>
        </div>
      </section>
    );
  }

  function sessionView() {
    const creating = sessionObj?.agentId === "expert-builder" || (!sessionObj && Boolean(draft));
    const currentDraft = creating ? draft : null;
    const creatingSkill = Boolean(currentDraft && isSkillDraft(currentDraft.id));
    const enabled = Boolean(currentDraft?.enabledVersion && currentDraft.enabledRevision === currentDraft.revision);
    const historyOnly = creating && (!currentDraft || enabled);
    const canConfirmDraft = currentDraft && !enabled && !active &&
      currentDraft.name.trim() && currentDraft.description.trim() && currentDraft.instructions.trim();
    const taskTitle = sessionObj?.title || currentDraft?.name || (creatingSkill ? "创建技能" : creating ? "创建专家" : "未命名会话");
    const firstTurn = data.runs.findIndex((run) => run.session === session);
    const turns = currentDraft
      ? data.runs.filter((run, index) =>
          (session && run.session === session) ||
          (index > firstTurn && run.trial && run.draftId === currentDraft.id),
        )
      : sessionRuns;
    if (!sessionObj && !currentDraft)
      return (
        <section className="session">
          <div className="cap-empty">
            <b>会话不存在</b>
            <button type="button" className="primary" onClick={newTask}>
              新建任务
            </button>
          </div>
        </section>
      );
    return (
      <section className="session">
        <div className="session-bar">
          <button type="button" className="quiet" onClick={newTask}>
            ＋ 新建任务
          </button>
          {!creating && sessionObj && !sessionObj.trial && <button className="quiet" onClick={()=>void act(()=>api.projects.openTask(sessionObj.id))}>打开任务文件夹</button>}
          {!creating && (
            <button type="button" className="quiet" onClick={() => goDirectory("专家")}>
              {nextSessionExpert ? "下一轮使用 " + expertName(caps, nextSessionExpert) : "切换专家"}
            </button>
          )}
          <div>
            <b title={taskTitle}>{taskTitle}</b>
            {!creating && <span>{expertName(caps, sessionObj?.agentId)}</span>}
            {sessionObj?.trial && <span>试运行</span>}
            <span>{creating || sessionMode === "ask" ? "问一问" : "帮我做"}</span>
            {sessionObj?.expertVersion &&
              !["", "1", "builder"].includes(sessionObj.expertVersion) && (
                <span>
                  {sessionObj.expertVersion === "draft"
                    ? "草稿版本"
                    : "v" + sessionObj.expertVersion}
                </span>
              )}
            <span>
              {sessionObj?.projectId ? "工作区 · " + (data.projects?.find(p=>p.id===sessionObj.projectId)?.name ?? "已移除") : creating || sessionWorkspace?.kind === "ask"
                ? "问答空间 · 不读取本地文件"
                : sessionWorkspace
                  ? lastSegment(sessionWorkspace.root)
                  : "未知工作区"}
            </span>
            {lastRunSkillLabels.length > 0 && (
              <span>{lastRunSkillLabels.join(" · ")}</span>
            )}
          </div>
        </div>
        <section className="history" ref={history} onScroll={e => {
          const box = e.currentTarget;
          const nearEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 48;
          followLatest.current = nearEnd;
          setReadingHistory(!nearEnd);
        }}>
          {!turns.length && !creating && (
            <div className="intro">
              <h1>开始第一次工作</h1>
              <p>描述任务，恩久会按本轮专家和能力执行。</p>
            </div>
          )}
          {turns.map((run) => (
            <div className="turn" key={run.id}>
              <div className="prompt">{run.prompt}</div>
              <label>
                {run.trial ? "试运行 · 草稿 r" + run.draftRevision : expertName(caps, sessionObj?.agentId)} · {states[run.status]}
              </label>
              <TaskTurn run={run} events={eventsByRun.get(run.id) ?? []} drafts={answers.current}
                revise={active || run.trial || historyOnly || enabled || followPrompt.trim() ? undefined : () => {
                  setFollowPrompt(run.prompt);
                  followInput.current?.focus();
                }}
                answer={api.answer} errorText={friendlyError} artifactStates={data.artifactStates} fileAction={(id,action)=>void act(()=>api.projects.artifact(id,action))} exportReport={id => void act(() => api.exportReport(id))}/>
            </div>
          ))}
          {enabled && !sessionRuns.some((run) =>
            data.events.some((event) => event.run === run.id && event.type === "expert.enabled")
          ) && (
            <div className="turn"><p className="message">{creatingSkill ? "已安装技能" : "已启用专家"}「{currentDraft?.name}」 · v{currentDraft?.enabledVersion}，可在「{creatingSkill ? "我的技能" : "我的专家"}」使用。</p></div>
          )}
          {creating && notice && <p className="message" role="status">{notice}</p>}

        </section>
        {canConfirmDraft && (
          <div className="task-confirmation-row">
            <DraftConfirmation
              key={currentDraft.id + ":" + currentDraft.revision}
              name={currentDraft.name}
              skill={creatingSkill}
              busy={createPending}
              confirm={() => void enableDraft()}
              defer={() => followInput.current?.focus()}
            />
          </div>
        )}
        <footer>
          {readingHistory && <button className="task-jump" onClick={() => {
            const box = history.current;
            const waiting = box?.querySelector<HTMLElement>('[data-awaiting="true"]');
            if (waiting) { waiting.scrollIntoView({ block: "center" }); waiting.focus({ preventScroll: true }); }
            else if (box) box.scrollTop = box.scrollHeight;
          }}>{turns.some(r => r.status === "waiting") ? "有待处理的问题 · 前往" : "回到最新进度 ↓"}</button>}
          {error && <div className="inline-error" role="alert">{error}</div>}
          {!!lastRun?.plazaDocuments?.length && (
            <div className="base-chip-row" aria-label="上一轮引用的知识广场资料">
              {lastRun.plazaDocuments.map((item) => (
                <span key={item.id} title={item.version}>{item.title} · {item.name} · {item.version.slice(0, 8)}</span>
              ))}
            </div>
          )}
          {!!lastRun?.connectorDocuments?.length && (
            <div className="base-chip-row" aria-label="上一轮引用的外部资料">
              {lastRun.connectorDocuments.map((item) => (
                <span key={item.id} title={item.version}>{item.repository} · {item.path} · {item.version.slice(0, 8)}</span>
              ))}
            </div>
          )}
          {!historyOnly && <div className="follow-composer">
            <textarea
              ref={followInput}
              aria-label="继续任务"
              placeholder={creatingSkill ? "继续补充要求，或输入「确认安装」…" : creating ? "继续补充要求，或输入「确认启用」…" : "继续追问，或补充对这一版的要求…"}
              value={followPrompt}
              disabled={Boolean(active) || createPending || (creating && (!currentDraft || enabled))}
              onChange={(event) => setFollowPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.ctrlKey && event.key === "Enter" && !event.nativeEvent.isComposing && !active)
                  void followUp();
              }}
            />
            <div className="composer-actions">
              {(!creating || currentDraft?.connectors.includes("github")) && (
                <button type="button" onClick={(event) => {
                  if (sessionObj && connectorDraftSession.current !== sessionObj.id) {
                    resetConnectorDraft();
                    connectorDraftSession.current = sessionObj.id;
                  }
                  void openPicker("connectors", event.currentTarget);
                }}>连接器{connectorPills.length ? " · " + connectorPills.length : ""}</button>
              )}
              {currentDraft && !enabled && (
                  <details key={currentDraft.id} className="draft-tools">
                    <summary>更多操作</summary>
                    <div>
                      <button type="button" disabled={Boolean(active) || createPending} onClick={() => void addDraftResource()}>
                        添加模板或样例
                      </button>
                      {currentDraft.resources.map((resource) => (
                        <button type="button" key={resource.name} disabled={Boolean(active) || createPending}
                          aria-label={"移除 " + resource.name} onClick={() => void removeDraftResource(resource.name)}>
                          {resource.name} ×
                        </button>
                      ))}
                      {currentDraft.instructions.trim() && (
                        creatingSkill && !skillTrialExpert ? (
                          <span className="draft-tool-hint">{missingTrialExpert}</span>
                        ) : (
                          <>
                            {creatingSkill && skillTrialExpert && (
                              <select aria-label="试运行专家" disabled={Boolean(active) || createPending}
                                value={skillTrialExpert.id} onChange={(event) => setTrialExpertId(event.target.value)}>
                                {hiredExperts.map((expert) => <option key={expert.id} value={expert.id}>{expert.name}</option>)}
                              </select>
                            )}
                            <button type="button" disabled={Boolean(active) || createPending} onClick={() => void startTrial()}>
                              试运行
                            </button>
                          </>
                        )
                      )}
                      <button type="button" disabled={Boolean(active) || createPending}
                        onClick={() => void discardExpertCreation()}>放弃本次创建</button>
                    </div>
                  </details>
              )}
              {active ? (
                <button type="button" className="composer-submit" onClick={() => act(() => api.cancel(active.id))}>
                  停止任务
                </button>
              ) : (
                <button
                  type="button"
                  className="primary composer-submit"
                  disabled={pending || createPending || !followPrompt.trim() || (creating && (!currentDraft || enabled))}
                  onClick={() => void followUp()}
                >
                  继续发送 ↑
                </button>
              )}
            </div>
          </div>}
        </footer>
        {pickerContent()}
      </section>
    );
  }
  function updateBody() {
    if (!update) return <p>正在读取更新状态…</p>;
    switch (update.phase) {
      case "disabled":
        return <p>{update.reason || "此安装包未配置更新源。"}</p>;
      case "idle":
        return <p>点击“检查更新”获取最新版本。</p>;
      case "checking":
        return <p>正在检查更新…</p>;
      case "up-to-date":
        return <p>已是最新版本。</p>;
      case "available":
      case "downloading": {
        const progress = update.progress ?? 0;
        return (
          <>
            <p>正在后台下载 v{update.version ?? ""}，可以继续使用。</p>
            <div className="meter"><span style={{ width: progress + "%" }} /></div>
            <p className="muted">{progress}%{speedText(update.bytesPerSecond)}</p>
          </>
        );
      }
      case "verifying":
        return <p>下载完成，正在校验安装包…</p>;
      case "ready":
        return (
          <>
            <p className="new-version">新版本 v{update.version} 已就绪</p>
            <p className="muted">{signatures[update.signature ?? "unknown"]}</p>
            {update.notes ? (
              <pre className="notes">{update.notes}</pre>
            ) : (
              <p className="muted">本次更新未提供详细说明。</p>
            )}
          </>
        );
      case "scheduled":
        return <p>已安排更新，当前任务结束后会自动重启并安装。</p>;
      case "installing":
        return <p>正在安装更新，应用即将自动重启。</p>;
      case "error":
        return (
          <>
            <p role="alert">
              {friendlyError(update.error, "更新失败，请稍后重试。")}
            </p>
            <p className="muted">当前版本 v{update.currentVersion} 未受影响。</p>
          </>
        );
    }
  }
  function updateActions() {
    if (!update)
      return (
        <button type="button" onClick={() => void updateAction(() => api.update())}>
          刷新
        </button>
      );
    if (update.phase === "ready") {
      if (active)
        return (
          <>
            <button type="button" onClick={() => setUpdateOpen(false)}>
              继续工作
            </button>
            <button
              className="primary"
              type="button"
              onClick={() => void installUpdate("after-task")}
            >
              任务完成后更新
            </button>
          </>
        );
      return (
        <>
          <button type="button" onClick={() => setUpdateOpen(false)}>
            稍后
          </button>
          <button
            className="primary"
            type="button"
            onClick={() => void installUpdate("now")}
          >
            重启并更新
          </button>
        </>
      );
    }
    if (update.phase === "scheduled")
      return (
        <button
          type="button"
          onClick={() => void updateAction(() => api.cancelScheduledUpdate())}
        >
          取消安排
        </button>
      );
    if (["idle", "up-to-date", "error"].includes(update.phase))
      return (
        <button
          type="button"
          onClick={() => void updateAction(() => api.checkUpdate())}
        >
          {update.phase === "error" ? "重试" : "检查更新"}
        </button>
      );
    return null;
  }
  const modelProvider = config?.provider ?? defaultProvider,
    modelMeta = providerMeta(modelProvider),
    modelConnection = config?.providers?.[modelProvider];
  return (
    <main>
      <header className="app-titlebar" aria-label="恩久">
        <img
          className="app-titlebar-logo"
          src="brand.png"
          alt=""
          draggable={false}
        />
        <strong>恩久</strong>
      </header>
      <div
        className={"app-body" + (sidebarCollapsed ? " sidebar-collapsed" : "")}
      >
      <aside className="shell-sidebar" id="app-sidebar">
        <button
          type="button"
          className="sidebar-toggle"
          onClick={toggleSidebar}
          title={sidebarCollapsed ? "展开侧栏" : "收起侧栏"}
          aria-label={sidebarCollapsed ? "展开侧栏" : "收起侧栏"}
          aria-controls="app-sidebar"
          aria-expanded={!sidebarCollapsed}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
            {sidebarCollapsed ? (
              <>
                <rect
                  x="15.9"
                  y="5.9"
                  width="3.1"
                  height="12.2"
                  rx="1.1"
                  fill="currentColor"
                  stroke="none"
                  opacity="0.28"
                />
                <path d="M15 4.5v15" />
              </>
            ) : (
              <>
                <rect
                  x="4.9"
                  y="5.9"
                  width="3.1"
                  height="12.2"
                  rx="1.1"
                  fill="currentColor"
                  stroke="none"
                  opacity="0.28"
                />
                <path d="M9 4.5v15" />
              </>
            )}
          </svg>
        </button>
        <nav className="primary-nav" aria-label="主导航">
          <button
            type="button"
            className={view === "home" ? "on" : ""}
            onClick={newTask}
            data-label="新建任务"
            aria-label="新建任务"
          >
            <span className="nav-icon" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M4 12h16M12 4v16" />
              </svg>
            </span>
            <span className="nav-label">新建任务</span>
          </button>
          <button
            type="button"
            className={view === "directory" ? "on" : ""}
            onClick={() => {
              setView("directory");
              setPicker(null);
              setDetail(null);
            }}
            data-label="能力扩展"
            aria-label="能力扩展"
          >
            <span className="nav-icon" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3.5" y="3.5" width="7" height="7" rx="1.8" />
                <rect x="13.5" y="3.5" width="7" height="7" rx="1.8" />
                <rect x="3.5" y="13.5" width="7" height="7" rx="1.8" />
                <rect x="13.5" y="13.5" width="7" height="7" rx="1.8" />
              </svg>
            </span>
            <span className="nav-label">能力扩展</span>
          </button>
          <button type="button" aria-label="工作区" data-label="工作区" className={view==="projects"?"on":""} onClick={()=>{setView("projects");setPicker(null);setDetail(null);}}>
            <span className="nav-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round"><path d="M3 7V5.5C3 4.7 3.7 4 4.5 4H10l2.1 2.5h7.4c.8 0 1.5.7 1.5 1.5V18c0 1.1-.9 2-2 2H5c-1.1 0-2-.9-2-2V7Z"/></svg></span><span className="nav-label">工作区</span>
          </button>
          <button className={view === "schedule" ? "on" : ""}
            type="button" data-label="定时工作" aria-label="定时工作" onClick={openSchedules}>
            <span className="nav-icon" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="8.5" />
                <path d="M12 7.5V12l3 2" />
              </svg>
            </span>
            <span className="nav-label">定时工作</span>
          </button>
          <button type="button" className={view === "plaza" ? "on" : ""} aria-label="知识广场"
            data-label="知识广场" onClick={openPlaza}>
            <span className="nav-icon" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 21h18" />
                <path d="M5 21V9" />
                <path d="M9.5 21V9" />
                <path d="M14.5 21V9" />
                <path d="M19 21V9" />
                <path d="m12 3 8 5H4z" />
              </svg>
            </span><span className="nav-label">知识广场</span>
          </button>
        </nav>
        <div className="recent-head">
          <span>最近</span>
        </div>
        <nav className="recent-list" aria-label="最近">
          {normalSessions.slice(0, 12).map((item) => {
            const run = recentRuns(item);
            return (
              <button
                type="button"
                key={item.id}
                className={session === item.id && view === "session" ? "current" : ""}
                onClick={() => selectSession(item)}
              >
                <b>{item.title || "未命名会话"}</b>
                <small>
                  {expertName(caps, item.agentId)} ·{" "}
                  {run?.mode === "ask" ? "问一问" : "帮我做"}
                </small>
              </button>
            );
          })}
        </nav>
        <button
          className={"update-entry " + (update?.phase ?? "")}
          onClick={openUpdate}
          title="软件更新"
        >
          <span className="dot" />
          <span className="update-label">{updateLabel(update)}</span>
        </button>
        <button
          type="button"
          className={"account-card" + (accountOpen ? " on" : "")}
          aria-expanded={accountOpen}
          aria-haspopup="menu"
          onClick={() => setAccountOpen((value) => !value)}
        >
          <span className="account-avatar" aria-hidden="true">
            本
          </span>
          <span className="account-text">
            <b>本机用户</b>
            <small>个人工作台</small>
          </span>
          <span className="account-chevron" aria-hidden="true">
            ⌄
          </span>
        </button>
        {accountOpen && (
          <>
            <div
              className="account-backdrop"
              onClick={() => setAccountOpen(false)}
            />
            <div className="account-pop" role="menu" aria-label="用户菜单">
              <button
                type="button"
                role="menuitem"
                className="account-pop-item"
                onClick={() => void openSettings("general")}
              >
                <span className="account-pop-label">
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="3.2" />
                    <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.64 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z" />
                  </svg>
                  设置
                </span>
                <span className="account-pop-arrow" aria-hidden="true">
                  ›
                </span>
              </button>
            </div>
          </>
        )}
      </aside>
      <article
        className={
          "shell-content" +
          (view === "home" ? " entry-content" : "")
        }
      >
        {view === "directory" && error && (
          <div className="inline-error global-error" role="alert">{error}</div>
        )}
        {view === "directory" && notice && (
          <div className="draft-notice global-notice">{notice}</div>
        )}
        {view === "home" && home()}
        {view === "plaza" && <PlazaPage key={connectorAccount ? connectorAccount.endpoint + ":" + connectorAccount.username : "public"}
          account={connectorAccount} onLogin={() => void openSettings("connection")} onQuote={quoteFromPlaza} />}
        {view === "projects" && <ProjectsPage state={data} refresh={refresh} select={s=>selectSession(s)} start={id=>{newTask();setNewProject(id);}} schedules={id=>{openSchedules();setScheduleProject(id);}}/>}
        {view === "schedule" && <SchedulePage projectId={scheduleProject} state={data} catalog={caps ?? undefined} connector={github}
          openSession={(id) => void act(async () => {
            const fresh = await refresh();
            const item = fresh.sessions.find((entry) => entry.id === id);
            if (!item) throw Error("结果会话不存在或当前账号无权查看");
            selectSession(item, fresh.runs);
          })} />}
        {view === "directory" &&
          (caps ? (
            <CapabilityDirectory
              catalog={{ ...caps, connectors: managedCatalog }}
              tab={directoryTab}
              onTabChange={setDirectoryTab}
              detail={detail}
              onDetail={setDetail}
              onRealHire={hireReal}
              market={market}
              marketDetail={marketDetail}
              recommendations={recommendations}
              skillMarket={skillMarket}
              skillMarketStatus={skillMarketStatus}
              skillMarketDisabled={skillMarketConfig?.disabled ?? []}
              skillMarketBusy={skillMarketBusy}
              skillMarketError={skillMarketError}
              connectorSignedIn={Boolean(connectorAccount)}
              connectorPlugins={connectorPlugins}
              connectorMarket={connectorMarket}
              connectorMarketConfig={connectorMarketConfig}
              connectorMarketBusy={connectorMarketBusy}
              connectorMarketError={connectorMarketError}
              connectorOAuthBusy={connectorOAuthBusy}
              onConnectorMarketRefresh={() => void loadConnectorMarket()}
              onConnectorInstall={installConnectorPlugin}
              onConnectorUninstall={uninstallConnectorPlugin}
              onConnectorEnable={toggleConnectorPluginEnabled}
              onConnectorConnect={(slug, authType) => void connectConnectorPlugin(slug, authType)}
              onConnectorDisconnect={(slug) => void disconnectConnectorPlugin(slug)}
              onSkillMarketRefresh={() => void loadSkillMarket()}
              onSkillMarketInstall={installSkillMarket}
              onSkillMarketUninstall={uninstallSkillMarket}
              marketBusy={marketBusy}
              onMarketInstall={installMarket}
              onMarketUpdate={updateMarket}
              onMarketUninstall={uninstallMarket}
              onMarketRefresh={() => void loadMarket()}
              onMarketDetail={openMarketDetail}
              onMarketShareInstall={installMarketShare}
              onMarketShare={shareMarketExpert}
              onMarketPublish={publishExpert}
              onUseExpert={useRealExpert}
              onUseSkill={useSkill}
              onUseConnector={useConnector}
              onConnectorAction={(action) => void connectorAction(action)}
              connectorMessage={connectorMessage}
              connectorPending={connectorPending}
              onOpenDraft={(id) => void openDraft(id)}
              onSettings={() => void openSettings("connection")}
              errorText={friendlyError}
              onCreate={createIntent}
              onSkillPackage={skillPackage}
            />
          ) : (
            <div className="cap-empty"><b>正在读取能力目录…</b></div>
          ))}
        {view === "settings" && settingsView()}
        {view === "session" && sessionView()}
      </article>
      </div>
      {connectorApiKeyTarget && (
        <ConnectorApiKeyDialog
          name={connectorApiKeyTarget.displayName}
          close={() => setConnectorApiKeyTarget(null)}
          errorText={friendlyError}
          save={async (key) => {
            await api.connectorApiKey(connectorApiKeyTarget.slug, key);
            setConnectorPlugins(await api.connectorPlugins());
            setNotice("连接器已连接");
          }}
        />
      )}
      {documentPicker && <ConnectorDocumentPicker bindingId={documentPicker}
        close={() => setDocumentPicker(null)} add={(document) => {
          if (externalDocuments.length >= 8 && !externalDocuments.some((item) => item.repository === document.repository))
            throw Error("本轮最多引用 8 份外部资料");
          setExternalDocuments((items) => [...items.filter((item) => item.repository !== document.repository), document]);
          setDocumentPicker(null);
        }} />}
      {updateOpen && (
        <div
          className="overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setUpdateOpen(false);
          }}
        >
          <section className="update-panel" role="dialog" aria-label="软件更新">
            <h2>软件更新</h2>
            <p className="muted">当前版本 v{update?.currentVersion ?? "—"}</p>
            {updateBody()}
            {updateError && <p role="alert">{updateError}</p>}
            {update?.phase === "ready" && active && (
              <p className="muted">任务仍在运行，可选择任务完成后自动更新。</p>
            )}
            <div className="actions">
              <button type="button" onClick={() => setUpdateOpen(false)}>
                关闭
              </button>
              {updateActions()}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
