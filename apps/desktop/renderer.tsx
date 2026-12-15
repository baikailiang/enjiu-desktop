import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { DraftConfirmation, TaskTurn } from "./task-turn";
import { draftReplyText } from "./task-timeline";
import { mediaFormat, type MediaPreviewRequest } from "../../packages/contracts/media";
import { AttachmentCards, type AttachmentCard } from "./attachment-cards";
import { attachmentChunkBytes, attachmentMaxCount } from "../../packages/contracts/attachments";
import { TaskMediaPreview } from "./task-media-preview";
import { ArtifactPreview } from "./artifact-preview";
import { ConversationOutline } from "./conversation-outline";
import type {
  CapabilityCatalog,
  CapabilityIntent,
  CapabilityIntentKind,
  ConnectorAccount,
  ConversationGroup,
  ConnectorMarketConfigInfo,
  ConnectorMarketDetailInfo,
  ConnectorMarketListInfo,
  ConnectorOAuthAttemptInfo,
  ConnectorPluginInfo,
  Entry,
  ExpertDraft,
  ExpertInfo,
  ExpertMarketDetail,
  ExpertMarketList,
  MaterialPick,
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
  ApprovalMode,
} from "../../packages/contracts";
import { approvalModeLabels, defaultApprovalMode, isApprovalMode, isPendingTask } from "../../packages/contracts";
import { localPathInputs } from "../../packages/contracts/local-path-input";
import { pendingKindLabels, type PendingItem } from "../../packages/contracts/pending";
import { fullAccessRestricted } from "../../packages/contracts/security";
import { toolGroup } from "../../packages/capabilities";
import type { SkillMarketConfig, SkillMarketList } from "./skill-market-service";
import { UsageView } from "./usage-view";

import {
  defaultProvider,
  modelProviders,
  providerMeta,
} from "../../packages/model-providers";
import {
  CapabilityDirectory,
  type Detail,
  type MarketSort,
  type MarketTab,
} from "./capability-view";
import { ModeSwitch, OwnershipBar, TaskComposer, type OwnershipChoice, type OwnershipOption } from "./composer";
import { TaskApprovalControl } from "./task-approval-control";
import { TaskReferenceControl, useTaskReferenceDraft } from "./task-reference-composer";
import { ConnectorApiKeyDialog } from "./connector-view";
import { DesktopLoginGate } from "./desktop-login-view";
import { LocalConnectorDialog } from "./local-connector-view";
import { connectorDraftFromMessage } from "./local-connector-draft";
import type { PlazaReference } from "../../packages/contracts/plaza";
import { PlazaPage } from "./plaza-view";
import { CollabPage } from "./collab-view";
import { SchedulePage } from "./schedule-view";
import { ScheduleEditor } from "./schedule-editor";
import type { ScheduleOptions, ScheduleRecognition } from "../../packages/contracts/schedule";
import { LibraryView } from "./library-view";
import "./style.css";
import { StoragePanel } from "./project-view";import { StartupSettingsPanel } from "./startup-settings";
import { GroupTree, SessionRow, WorkspaceActionDialog, WorkspaceEditor, WorkspaceGlyph, type SidebarTaskState } from "./workspace-navigation";
import type { Project } from "../../packages/contracts/projects";
import "./shell.css";
import { EmptyState, FeedbackProvider, HelpText, InlineMessage, StatusText, friendlyError, useFeedback } from "./feedback";
import { SecurityCenter } from "./security-center";
import { SettingsRow, SettingsSection } from "./settings-ui";
import { LearnedMemoryView } from "./learned-memory-view";

/** 草稿里的附件比历史多带一个来源标记，用来做粘贴去重。 */
type DraftAttachment = AttachmentCard & { source?: string };

/** 会话输入区的草稿：切换页面/会话后回来时恢复已选内容。 */
type SessionComposerDraft = {
  skills: string[];
  nextExpert: string;
  skillsChanged: boolean;
  connectors: string[];
  materialFiles: Array<{ id: string; name: string }>;
  plazaRefs: PlazaReference[];
  attachments: DraftAttachment[];
  attachmentSources: string[];
};

const api = window.desk,  empty: Snapshot = { groups: [], workspaces: [], sessions: [], runs: [], events: [] };
const hasLocalPathInput = (message: string) => localPathInputs(message, /^Win/i.test(navigator.platform)).length > 0;
const marketPageSize = 24;
const enableNewTeamExecution = false;
const states: Record<string, string> = {
  queued: "排队中",
  preparing: "准备中",
  running: "执行中",
  waiting: "等待回复",
  cancelling: "正在停止",
  cancelled: "已停止",
  completed: "已完成",
  failed: "失败",
  interrupted: "待重试",
};
const signatures: Record<string, string> = {
  verified: "安装包签名已校验",
  unsigned: "安装包未签名（内部试用）",
  unknown: "安装包签名未校验",
};
const fileTools = ["list_materials", "read_text", "read_excel", "search_materials", "transform_table"];
const defaultAskSamples = [
  "校本课程的口径怎么统一？",
  "帮我提炼材料里的关键要点",
  "家长会通知怎么写更清楚？",
];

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
type EntryIconName = "plus" | "arrow" | "search" | "file" | "folder" | "archive" | "chat";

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
    folder: <path d="M3 19V5h6l2 2h10v12z" />,
    archive: (
      <>
        <path d="M12 3.5 20.5 8 12 12.5 3.5 8z" />
        <path d="m3.5 12 8.5 4.5 8.5-4.5" />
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

function messageTime(at?: number | null) {
  if (!at) return "";
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function PromptBubble({ text, at, copied, onCopy }: {
  text: string; at?: number | null; copied: boolean; onCopy: () => void;
}) {
  const time = messageTime(at);
  return (
    <div className="prompt-wrap">
      <div className="prompt">{text}</div>
      <div className="prompt-meta">
        {time && <time dateTime={new Date(at!).toISOString()}>{time}</time>}
        <button type="button" className="prompt-copy" title={copied ? "已复制" : "复制"}
          aria-label={copied ? "已复制" : "复制这条消息"} onClick={onCopy}>
          {copied
            ? <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
                strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m3.4 8.3 2.9 2.9 6.3-6.3" />
              </svg>
            : <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
                strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="5.2" y="5.2" width="7.6" height="7.6" rx="1.5" />
                <path d="M10.8 5.2V3.6A1.4 1.4 0 0 0 9.4 2.2H3.6A1.4 1.4 0 0 0 2.2 3.6v5.8a1.4 1.4 0 0 0 1.4 1.4h1.6" />
              </svg>}
        </button>
      </div>
    </div>
  );
}

type PickerIconName =
  | "clip"
  | "file"
  | "upload"
  | "profile"
  | "spark"
  | "db"
  | "chevron"
  | "search"
  | "library"
  | "workspace";

function pickerHue(value: string) {
  let hue = 0;
  for (const char of value) hue = (hue * 29 + char.charCodeAt(0)) % 360;
  return hue;
}
const pickerTint = (value: string) => "hsl(" + pickerHue(value) + " 45% 90%)";
const pickerInk = (value: string) => "hsl(" + pickerHue(value) + " 38% 33%)";

function LibraryGlyph({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="4" width="4.6" height="16" rx="1.5" />
      <rect x="10" y="4" width="4.6" height="16" rx="1.5" />
      <g transform="rotate(-13 17.9 12)">
        <rect x="15.6" y="4" width="4.6" height="16" rx="1.5" />
        <rect x="16.75" y="7.2" width="1.3" height="3.6" rx="0.65" />
      </g>
    </svg>
  );
}

function PickerIcon({ name }: { name: PickerIconName }) {
  const paths: Record<PickerIconName, React.ReactNode> = {
    clip: (
      <path d="m20 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.4 3.4 0 0 1 4.8 4.8l-8.5 8.5a1.8 1.8 0 1 1-2.5-2.5l7.9-7.9" />
    ),
    file: (
      <>
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
        <path d="M14 3v5h5" />
      </>
    ),
    upload: (
      <>
        <path d="M12 16V4" />
        <path d="m7.5 8.5 4.5-4.5 4.5 4.5" />
        <path d="M5 20h14" />
      </>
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
    workspace: (
      <>
        <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
        <path d="M3.5 10.5h17" />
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
  if (!id) return "";
  if (id === "expert-builder") return "Steplume";
  return caps?.experts.find((expert) => expert.id === id)?.name ?? id;
}

const skillInstallationCommand = /^(?:确认安装(?:技能)?|安装(?:这个|该)?技能)[。！!]?$/u;
const isSkillDraft = (id: string) => /^skill-[a-f0-9]{8}$/.test(id);
type ApprovalPreferences = { task: ApprovalMode; localRead: ApprovalMode };
const defaultApprovalPreferences: ApprovalPreferences = { task: defaultApprovalMode, localRead: defaultApprovalMode };
const sessionApprovalKey = (session: string) => "steplume-session-approval:" + session;

function readSessionApprovals(session: string): ApprovalPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(sessionApprovalKey(session)) ?? "null");
    return {
      task: isApprovalMode(saved?.task) ? saved.task : defaultApprovalMode,
      localRead: isApprovalMode(saved?.localRead) ? saved.localRead : defaultApprovalMode,
    };
  } catch {
    return defaultApprovalPreferences;
  }
}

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

function draftOptions(text: string): { question: string; options: string[] } {
  try {
    const value = JSON.parse(text) as { question?: unknown; options?: unknown };
    return {
      question: typeof value.question === "string" ? value.question : "",
      options: Array.isArray(value.options)
        ? value.options.filter((item): item is string => typeof item === "string").slice(0, 6)
        : [],
    };
  } catch {
    return { question: "", options: [] };
  }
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

function App({ account }: { account: ConnectorAccount }) {
  type AppView = "home" | "directory" | "session" | "settings" | "schedule" | "plaza" | "collab" | "library";
  const { notify } = useFeedback();
  const [data, setData] = useState(empty),
    [caps, setCaps] = useState<CapabilityCatalog | null>(null),
    [market, setMarket] = useState<ExpertMarketList | null>(null),
    [marketDetail, setMarketDetail] = useState<ExpertMarketDetail | null>(null),
    [marketBusy, setMarketBusy] = useState<string | null>(null),
    [marketError, setMarketError] = useState(""),
    [skillMarket, setSkillMarket] = useState<SkillMarketList | null>(null),
    [skillMarketConfig, setSkillMarketConfig] = useState<SkillMarketConfig | null>(null),
    [skillMarketStatus, setSkillMarketStatus] = useState<Array<{ slug: string; version: string }>>([]),
    [skillMarketBusy, setSkillMarketBusy] = useState<string | null>(null),
    [skillMarketError, setSkillMarketError] = useState(""),
    [view, setView] = useState<AppView>("home"),
    [sidebarCollapsed, setSidebarCollapsed] = useState(false),
    [sidebarWidth, setSidebarWidth] = useState(252),
    [settingsTab, setSettingsTab] = useState<
      "general" | "connection" | "memory" | "archived" | "security" | "usage" | "about"
    >("general"),
    [settingsQuery, setSettingsQuery] = useState(""),
    [settingsMenuWidth, setSettingsMenuWidth] = useState(240),
    [accountOpen, setAccountOpen] = useState(false),
    [darkMode, setDarkMode] = useState(() => {
      try {
        return localStorage.getItem("steplume-theme") === "dark";
      } catch {
        return false;
      }
    }),
    [memory, setMemory] = useState<MemoryState | null>(null),
    [memoryText, setMemoryText] = useState(""),
    [editingMemory, setEditingMemory] = useState<string>(),
    [deletingMemory, setDeletingMemory] = useState(""),
    [settingsBusy, setSettingsBusy] = useState(false),
    [editingKey, setEditingKey] = useState(false),
    [directoryTab, setDirectoryTab] = useState<MarketTab>("专家"),
    [mode, setMode] = useState<TaskMode>("ask"),
    [teamExecution, setTeamExecution] = useState(false),
    [draftApprovals, setDraftApprovals] = useState(defaultApprovalPreferences),
    [savedApprovals, setSavedApprovals] = useState(new Map<string, ApprovalPreferences>()),
    [prompt, setPrompt] = useState(""),
    [copiedMessage, setCopiedMessage] = useState(""),
    [composerVersion, setComposerVersion] = useState(0),
    [composerEpoch, setComposerEpoch] = useState(0),
    [ownership, setOwnership] = useState<OwnershipChoice>({ kind: "none" }),
    [ownershipPicking, setOwnershipPicking] = useState(false),
    [nextSessionExpert, setNextSessionExpert] = useState(""),
    [scheduleProject,setScheduleProject] = useState(""),
    [schedulePlan, setSchedulePlan] = useState(""),
    [conversationSchedule, setConversationSchedule] = useState<(ScheduleRecognition & { id: string; defaults: ScheduleOptions })>(),
    [workspaceTree, setWorkspaceTree] = useState({ workspaceTreeOpen: false, expandedWorkspaceIds: [] as string[] }),
    [recentShown, setRecentShown] = useState(12),
    [groupsTree, setGroupsTree] = useState({ groupsOpen: true, expandedGroupIds: [] as string[] }),
    [groupDialog, setGroupDialog] = useState<{ group: ConversationGroup }>(),
    [workspaceDialog, setWorkspaceDialog] = useState<
      { kind: "editor"; project?: Project; group?: ConversationGroup; select?: boolean } |
      { kind: "archiveWorkspace" | "deleteWorkspace"; project: Project } |
      { kind: "renameTask" | "deleteTask"; task: Session }
    >(),
    [workspace, setWorkspace] = useState(""),
    [mediaPreview, setMediaPreview] = useState<MediaPreviewRequest>(),
    [artifactPreview, setArtifactPreview] = useState<{ id: string; title: string }>(),
    [previewWidth, setPreviewWidth] = useState<number>(),
    [materialFiles, setMaterialFiles] = useState<Array<{ id: string; name: string }>>([]),
    [draftAttachments, setDraftAttachments] = useState<DraftAttachment[]>([]),
    [session, setSession] = useState(""),
    [expertId, setExpertId] = useState(""),
    [skillsList, setSkillsList] = useState<string[]>([]),
    [connectorPlugins, setConnectorPlugins] = useState<ConnectorPluginInfo[]>([]),
    [connectorSelections, setConnectorSelections] = useState<string[]>([]),
    [connectorMarket, setConnectorMarket] = useState<ConnectorMarketListInfo | null>(null),
    [connectorMarketDetail, setConnectorMarketDetail] = useState<ConnectorMarketDetailInfo | null>(null),
    [connectorMarketConfig, setConnectorMarketConfig] = useState<ConnectorMarketConfigInfo | null>(null),
    [connectorMarketBusy, setConnectorMarketBusy] = useState<string | null>(null),
    [connectorMarketError, setConnectorMarketError] = useState(""),
    [connectorOAuthBusy, setConnectorOAuthBusy] = useState<string | null>(null),
    [connectorApiKeyTarget, setConnectorApiKeyTarget] = useState<ConnectorPluginInfo | null>(null),
    [localConnectorDraft, setLocalConnectorDraft] = useState<{
      seed: ReturnType<typeof connectorDraftFromMessage>; message?: string; session?: string;
    }>(),
    [connectorAccount, setConnectorAccount] = useState<ConnectorAccount | null>(account),
    [plazaRefs, setPlazaRefs] = useState<PlazaReference[]>([]),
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
    [followDrafts, setFollowDrafts] = useState(new Map<string, string>()),
    [composerOwner, setComposerOwner] = useState(""),
    [draft, setDraft] = useState<ExpertDraft | null>(null),
    [createPending, setCreatePending] = useState(false),
    [draftConfirmationError, setDraftConfirmationError] = useState<{ id: string; revision: number; message: string }>(),
    [trialWorkspace, setTrialWorkspace] = useState(""),
    [libraryPick, setLibraryPick] = useState<((files: MaterialPick[]) => void) | null>(null),
    [readingHistory, setReadingHistory] = useState(false),
    /** 侧栏「待处理」列表：任务名、事项类型与等待时间。 */
    [pendingOpen, setPendingOpen] = useState(false),
    [pendingAnchor, setPendingAnchor] = useState<{ left: number; top: number } | null>(null),
    /** 桌面端在前台、用户在其他页面时显示一次的应用内提示。 */
    [pendingNotice, setPendingNotice] = useState<{ id: string; title: string; kind: PendingItem["kind"]; session: string; run: string } | null>(null),
    [error, setError] = useState(""),
    [config, setConfig] = useState<Settings | null>(null),
    [update, setUpdate] = useState<UpdateState | null>(null),
    [updateOpen, setUpdateOpen] = useState(false),
    [updateError, setUpdateError] = useState(""),
    [skillUninstallConfirm, setSkillUninstallConfirm] = useState<{
      affected: string[];
      resolve: (ok: boolean) => void;
    } | null>(null),
    [discardConfirm, setDiscardConfirm] = useState<{
      skill: boolean;
      resolve: (ok: boolean) => void;
    } | null>(null),
    [pending, setPending] = useState(false),
    [pendingTurn, setPendingTurn] = useState<{ message: string; mode: TaskMode; session?: string; runId?: string; attachments?: AttachmentCard[] } | null>(null),
    /** 正在判断这条输入的意图：判断期间禁止重复提交。 */
    [intentPending, setIntentPending] = useState(false),
    /** 从创建入口进来时的引导类型；只影响标题/占位，不参与意图判断。 */
    [entryIntent, setEntryIntent] = useState<Exclude<MarketTab, "连接器"> | "">(""),
    /** 页面内草稿：会话页不切换，草稿在右侧面板里完成。 */
    [inPageDraft, setInPageDraft] = useState<{
      draft: ExpertDraft;
      session: string;
      origin: string;
      runs: Run[];
      events: Entry[];
    } | null>(null),
    [draftPanelOpen, setDraftPanelOpen] = useState(false),
    [panelPrompt, setPanelPrompt] = useState(""),
    [panelBusy, setPanelBusy] = useState(false),
    /** 会话里发起、但仍留在当前页面显示的草稿请求。 */
    [inPageRequests, setInPageRequests] = useState<Array<{ id: string; session: string; message: string; draftId: string }>>([]);
  const version = useRef(0),
    history = useRef<HTMLElement>(null),
    sessionInput = useRef<HTMLDivElement>(null),
    /** 入口发起创建时记住当时的输入模式，没有历史运行记录时也沿用入口样式。 */
    creationModes = useRef(new Map<string, "ask" | "do">()),
    entrySwitch = useRef<HTMLDivElement>(null),
    entryCore = useRef<HTMLDivElement>(null),
    entrySwitchStart = useRef<number | null>(null),
    entryModeAnimations = useRef<Animation[]>([]),
    followLatest = useRef(true),
    answers = useRef(new Map<string, { choice: string; text: string }>()),
    eventCache = useRef({ key: "", events: [] as Entry[], after: 0 }),
    scopeRef = useRef({ session: "", draftId: undefined as string | undefined, key: "" }),
    viewRef = useRef(view),
    /** 刚提交、正在切过去的会话：状态快照到位前不能显示「会话不存在」。 */
    pendingSessionRef = useRef(""),
    /** 意图判断的导航编号：切换会话/新建后，迟到的判断结果直接丢弃。 */
    classifyNav = useRef(0),
    draftNavigation = useRef(0),
    connectorOperation = useRef(0),
    connectorDraftSession = useRef(""),
    followSkillsChanged = useRef(false),
    plazaTaskSession = useRef(""),
    draftRef = useRef<ExpertDraft | null>(null),
    sidebarCollapsedRef = useRef(false),
    workspaceTreeRef = useRef(workspaceTree),
    groupsTreeRef = useRef(groupsTree),
    attachmentSeq = useRef(0),
    attachmentSources = useRef(new Set<string>()),
    removedAttachmentKeys = useRef(new Set<string>()),
    draftAttachmentsRef = useRef<DraftAttachment[]>([]),
    composerOwnerRef = useRef(""),
    sessionComposerDrafts = useRef(new Map<string, SessionComposerDraft>()),
    sidebarWidthRef = useRef(252),
    settingsMenuWidthRef = useRef(240),
    settingsReturn = useRef<Exclude<AppView, "settings">>("home"),
    sidebarReturn = useRef<boolean | null>(null),
    /** 已经用应用内提示提醒过的事项，同一事项只提示一次。 */
    announcedPending = useRef(new Set<string>()),
    noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  draftRef.current = draft;
  viewRef.current = view;
  draftAttachmentsRef.current = draftAttachments;

  // 新建草稿只有一处归属选择：普通分组传 groupId，关联本地文件夹的分组传 projectId。
  const newGroupId = ownership.kind === "group" ? ownership.id : "";
  const newProject = ownership.kind === "project" ? ownership.id : "";
  const newTeamExecution = enableNewTeamExecution && Boolean(newProject) && teamExecution;
  function chooseOwnership(next: OwnershipChoice) {
    setOwnership(next);
    setTeamExecution(false);
  }

  const visibleSession = view === "session" ? session : "";
  const linkedDraftId = data.sessions.find(item => item.id === visibleSession)?.hostDraftId;
  const followPrompt = followDrafts.get(session) ?? "";
  function setFollowPrompt(value: string) {
    setFollowDrafts(current => {
      const next = new Map(current);
      if (value) next.set(session, value);
      else next.delete(session);
      return next;
    });
  }
  function changeComposerOwner(owner: string) {
    composerOwnerRef.current = owner;
    setComposerOwner(owner);
  }
  function saveComposerDraft(owner = composerOwnerRef.current) {
    if (!owner) return;
    sessionComposerDrafts.current.set(owner, {
      skills: skillsList,
      nextExpert: nextSessionExpert,
      skillsChanged: followSkillsChanged.current,
      connectors: connectorSelections,
      materialFiles,
      plazaRefs,
      attachments: draftAttachmentsRef.current,
      attachmentSources: [...attachmentSources.current],
    });
  }
  function restoreComposerDraft(owner: string, fallbackSkills: string[]) {
    const saved = sessionComposerDrafts.current.get(owner);
    if (saved) {
      setSkillsList(saved.skills);
      setNextSessionExpert(saved.nextExpert);
      followSkillsChanged.current = saved.skillsChanged;
      setConnectorSelections(saved.connectors);
      setMaterialFiles(saved.materialFiles);
      setPlazaRefs(saved.plazaRefs);
      draftAttachmentsRef.current = saved.attachments;
      attachmentSources.current = new Set(saved.attachmentSources);
      setDraftAttachments(saved.attachments);
    } else {
      setSkillsList(fallbackSkills);
      setNextSessionExpert("");
      followSkillsChanged.current = false;
      setConnectorSelections([]);
      setMaterialFiles([]);
      setPlazaRefs([]);
      draftAttachmentsRef.current = [];
      attachmentSources.current.clear();
      setDraftAttachments([]);
    }
    connectorDraftSession.current = owner;
    changeComposerOwner(owner);
  }
  useEffect(() => {
    if (!composerOwner) return;
    saveComposerDraft(composerOwner);
  }, [composerOwner, skillsList, nextSessionExpert, connectorSelections, materialFiles, plazaRefs, draftAttachments]);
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
  /** 点击待处理事项或系统通知：先加载会话，等卡片渲染后再定位。 */
  async function revealInteraction(targetSession: string, run: string, interactionId: string) {
    try {
      const next = await refresh();
      const trial = next.runs.find(item => item.id === run && item.trial && item.draftId);
      const host = trial && next.sessions.find(item => item.hostDraftId === trial.draftId);
      const found = host ?? next.sessions.find(item => item.id === targetSession);
      if (!found) {
        setError("待处理事项所在会话已不存在");
        return;
      }
      selectSession(found, next.runs);
      locateInteraction(run, interactionId);
    } catch (e) {
      setError(friendlyError(e));
    }
  }
  function locateInteraction(run: string, interactionId: string, attempt = 0) {
    requestAnimationFrame(() => {
      const box = history.current;
      const card = box?.querySelector<HTMLElement>(
        `[data-run-id="${run}"] [data-interaction-id="${interactionId}"]`,
      ) ?? document.querySelector<HTMLElement>(`[data-interaction-id="${interactionId}"]`);
      if (!card) {
        if (attempt < 45) locateInteraction(run, interactionId, attempt + 1);
        return;
      }
      followLatest.current = false;
      card.scrollIntoView({ block: "center" });
      card.focus({ preventScroll: true });
      card.classList.add("interaction-flash");
      setTimeout(() => card.classList.remove("interaction-flash"), 1600);
    });
  }
  function gotoPending(item: PendingItem) {
    setPendingOpen(false);
    setPendingAnchor(null);
    if (item.kind.startsWith("web-")) {
      // 网页人工操作没有可定位的卡片，优先回到对应的网页操作窗口。
      void api.revealWebPrompt().then(revealed => {
        if (!revealed) void revealInteraction(item.session, item.run, item.id);
      }).catch(() => void revealInteraction(item.session, item.run, item.id));
      return;
    }
    void revealInteraction(item.session, item.run, item.id);
  }
  function pendingElapsed(item: PendingItem) {
    const ms = item.state === "waiting" ? Date.now() - item.createdAt : item.waitedMs;
    const minutes = Math.max(0, Math.floor(ms / 60_000));
    if (minutes < 1) return "不到 1 分钟";
    if (minutes < 60) return minutes + " 分钟";
    const hours = Math.floor(minutes / 60);
    return hours + " 小时" + (minutes % 60 ? " " + (minutes % 60) + " 分钟" : "");
  }
  function pendingStateLabel(item: PendingItem) {
    if (item.state === "waiting") return "待处理";
    if (item.state === "interrupted") return "执行已中断";
    return item.kind === "approval" ? "审批已超时" : "等待超时";
  }
  function remember(nextWorkspace: string, nextSession: string) {
    void api
      .rememberUi({
        workspace: nextWorkspace,
        session: nextSession,
        sidebarCollapsed: sidebarCollapsedRef.current,
        sidebarWidth: sidebarWidthRef.current,
        ...workspaceTreeRef.current,
        ...groupsTreeRef.current,
      })
      .catch(() => {});
  }
  function changeWorkspaceTree(next: typeof workspaceTree) {
    workspaceTreeRef.current = next;
    setWorkspaceTree(next);
  }
  function changeGroupsTree(next: typeof groupsTree) {
    groupsTreeRef.current = next;
    setGroupsTree(next);
  }
  function toggleGroupsSection() {
    if (sidebarCollapsed) toggleSidebar();
    changeGroupsTree({ ...groupsTreeRef.current, groupsOpen: sidebarCollapsed || !groupsTreeRef.current.groupsOpen });
    remember(workspace, session);
  }
  function toggleGroup(id: string) {
    const current = groupsTreeRef.current;
    changeGroupsTree({
      ...current,
      groupsOpen: true,
      expandedGroupIds: current.expandedGroupIds.includes(id)
        ? current.expandedGroupIds.filter(value => value !== id)
        : [id, ...current.expandedGroupIds].slice(0, 200),
    });
    remember(workspace, session);
  }
  function revealGroup(id: string) {
    const current = groupsTreeRef.current;
    changeGroupsTree({
      groupsOpen: true,
      expandedGroupIds: current.expandedGroupIds.includes(id)
        ? current.expandedGroupIds : [id, ...current.expandedGroupIds].slice(0, 200),
    });
    remember(workspace, session);
  }
  function composeInGroup(mode: TaskMode, kind: "group" | "project", id: string) {
    if (mode === "ask") newChat();
    else newTaskDo();
    chooseOwnership({ kind, id });
    if (kind === "group") revealGroup(id);
    else expandWorkspace(id);
  }
  function toggleTaskPin(task: Session) {
    return act(async () => {
      await api.projects.pinTask(task.id, !task.pinnedAt);
      await refresh();
    });
  }
  function restoreTask(task: Session) {
    return act(async () => {
      await api.projects.archiveTask(task.id, false);
      await refresh();
    });
  }
  function archiveTask(task: Session) {
    return act(async () => {
      await api.projects.archiveTask(task.id, true);
      if (viewRef.current === "session" && scopeRef.current.session === task.id) newTask();
      notify("已归档，可在「设置 → 已归档」中查看和恢复");
      await refresh();
    });
  }
  function toggleGroupPin(group: ConversationGroup) {
    return act(async () => {
      await api.groups.pin(group.id, !group.pinnedAt);
      await refresh();
    });
  }
  function pinProject(project: Project) {
    return act(async () => {
      await api.projects.pin(project.id, !project.pinnedAt);
      await refresh();
    });
  }
  function archiveGroup(group: ConversationGroup) {
    return act(async () => {
      await api.groups.archive(group.id, true);
      if (newGroupId === group.id) chooseOwnership({ kind: "none" });
      const current = groupsTreeRef.current;
      changeGroupsTree({ ...current, expandedGroupIds: current.expandedGroupIds.filter(value => value !== group.id) });
      notify("已归档，可在「设置 → 已归档」中查看和恢复");
      remember(workspace, session);
      await refresh();
    });
  }
  function restoreProject(project: Project) {
    return act(async () => {
      await api.projects.change(project.id, "restore");
      expandWorkspace(project.id);
      await refresh();
    });
  }
  function restoreGroup(group: ConversationGroup) {
    return act(async () => {
      await api.groups.archive(group.id, false);
      revealGroup(group.id);
      await refresh();
    });
  }
  function expandWorkspace(id: string) {
    const current = workspaceTreeRef.current;
    changeWorkspaceTree({
      ...current,
      expandedWorkspaceIds: current.expandedWorkspaceIds.includes(id)
        ? current.expandedWorkspaceIds : [id, ...current.expandedWorkspaceIds].slice(0, 200),
    });
    if (!groupsTreeRef.current.groupsOpen) changeGroupsTree({ ...groupsTreeRef.current, groupsOpen: true });
  }
  function startWorkspaceTask(id: string) {
    expandWorkspace(id);
    newTask();
    chooseOwnership({ kind: "project", id });
  }
  async function loadCapabilities() {
    const value = await api.capabilities();
    setCaps(value);
    return value;
  }

  const marketParams = useRef({ q: "", sort: "综合" as MarketSort, page: 1 });
  const marketRequest = useRef(0);
  const [marketMore, setMarketMore] = useState(false);
  const [marketHasMore, setMarketHasMore] = useState(false);
  const skillMarketParams = useRef({ q: "", sort: "综合" as MarketSort, page: 1 });
  const skillMarketRequest = useRef(0);
  const [skillMarketMore, setSkillMarketMore] = useState(false);
  const [skillMarketHasMore, setSkillMarketHasMore] = useState(false);
  const connectorMarketParams = useRef({ q: "", page: 1 });
  const connectorMarketRequest = useRef(0);
  const [connectorMarketMore, setConnectorMarketMore] = useState(false);
  const [connectorMarketHasMore, setConnectorMarketHasMore] = useState(false);

  async function loadMarket(options: {
    q?: string;
    sort?: MarketSort;
    page?: number;
    append?: boolean;
  } = {}) {
    const q = options.q ?? marketParams.current.q;
    const sort = options.sort ?? marketParams.current.sort;
    const page = Math.max(1, options.page ?? 1);
    const append = Boolean(options.append);
    marketParams.current = { q, sort, page };
    const token = ++marketRequest.current;
    if (append) setMarketMore(true);
    else setMarketMore(false);
    try {
      const value = await api.expertMarket({
        q,
        sort: sort === "最热" ? "installs" : "updated",
        page,
        page_size: marketPageSize,
      });
      if (token !== marketRequest.current) return undefined;
      setMarket((previous) => {
        if (!append || !previous) return value;
        const seen = new Set(previous.items.map((item) => item.bundle));
        return {
          ...value,
          items: [...previous.items, ...value.items.filter((item) => !seen.has(item.bundle))],
        };
      });
      setMarketHasMore(value.page * value.page_size < value.total);
      setMarketError("");
      return value;
    } catch (cause) {
      if (token !== marketRequest.current) return undefined;
      if (!append) {
        setMarket(null);
        setMarketHasMore(false);
      }
      const message = friendlyError(cause);
      setMarketError(message);
      notify(message, "error");
      return undefined;
    } finally {
      if (token === marketRequest.current) setMarketMore(false);
    }
  }

  async function loadSkillMarket(options: {
    q?: string;
    sort?: MarketSort;
    page?: number;
    append?: boolean;
  } = {}) {
    const q = options.q ?? skillMarketParams.current.q;
    const sort = options.sort ?? skillMarketParams.current.sort;
    const page = Math.max(1, options.page ?? 1);
    const append = Boolean(options.append);
    const withMeta = !append;
    skillMarketParams.current = { q, sort, page };
    const token = ++skillMarketRequest.current;
    if (append) setSkillMarketMore(true);
    else setSkillMarketMore(false);
    try {
      const [value, status, config] = await Promise.all([
        api.skillMarket({
          q,
          sort: sort === "最热" ? "installs" : "updated",
          page,
          page_size: marketPageSize,
        }),
        withMeta ? api.skillMarketStatus() : Promise.resolve(null),
        withMeta ? api.skillMarketConfig().catch(() => null) : Promise.resolve(null),
      ]);
      if (token !== skillMarketRequest.current) return;
      setSkillMarket((previous) => {
        if (!append || !previous) return value;
        const seen = new Set(previous.items.map((item) => item.slug));
        return {
          ...value,
          items: [...previous.items, ...value.items.filter((item) => !seen.has(item.slug))],
        };
      });
      if (status) setSkillMarketStatus(status);
      if (config) setSkillMarketConfig(config);
      setSkillMarketHasMore(value.page * value.page_size < value.total);
      setSkillMarketError("");
      if (config?.disabled.length) await loadCapabilities();
    } catch (cause) {
      if (token !== skillMarketRequest.current) return;
      if (!append) {
        setSkillMarket(null);
        setSkillMarketStatus([]);
        setSkillMarketHasMore(false);
      }
      notify("");
      setSkillMarketError(friendlyError(cause));
    } finally {
      if (token === skillMarketRequest.current) setSkillMarketMore(false);
    }
  }

  async function installSkillMarket(slug: string, version: string) {
    if (skillMarketBusy) return;
    const config = skillMarketConfig ?? await api.skillMarketConfig().catch(() => null);
    if (config?.disabled.includes(slug)) {
      notify("");
      setSkillMarketError("该技能已被管理员停用");
      return;
    }
    const needsApproval = Boolean(config?.approval_rules?.[slug]);
    if (needsApproval && !confirm("该技能需要审批，确认安装？")) return;
    setSkillMarketBusy(slug);
    try {
      await api.skillMarketInstall(slug, version, needsApproval);
      await Promise.all([loadSkillMarket(), loadCapabilities()]);
      notify("已安装技能");
    } catch (cause) {
      notify("");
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
      notify("已卸载技能");
    } catch (cause) {
      notify("");
      setSkillMarketError(friendlyError(cause));
    } finally {
      setSkillMarketBusy(null);
    }
  }

  // 深色模式：把主题状态同步到 <html data-theme>，仅影响样式，不涉及任何业务逻辑
  useEffect(() => {
    if (darkMode) document.documentElement.dataset.theme = "dark";
    else delete document.documentElement.dataset.theme;
    // 系统绘制的窗口控制按钮不读 CSS，需要通知主进程同步配色
    void window.desk.setWindowTheme?.(darkMode ? "dark" : "light");
  }, [darkMode]);

  const toggleDarkMode = () => {
    setDarkMode((current) => {
      const next = !current;
      try {
        localStorage.setItem("steplume-theme", next ? "dark" : "light");
      } catch {}
      return next;
    });
  };

  useEffect(() => {
    // 进入「专家」市场：重置搜索词与排序，从第 1 页重新拉
    if (view !== "directory" || directoryTab !== "专家") return;
    marketParams.current = { q: "", sort: "综合", page: 1 };
    void loadMarket({ q: "", sort: "综合", page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, directoryTab]);

  useEffect(() => {
    // 进入「技能」市场：重置搜索词与排序，从第 1 页重新拉
    if (view !== "directory" || directoryTab !== "技能") return;
    skillMarketParams.current = { q: "", sort: "综合", page: 1 };
    void loadSkillMarket({ q: "", sort: "综合", page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, directoryTab]);

  useEffect(() => {
    if (!detail) setMarketDetail(null);
  }, [detail]);

  useEffect(() => {
    if (!detail || detail.kind !== "connector") setConnectorMarketDetail(null);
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
    notify("已通过分享码安装：" + resolved.item.display_name);
  }
  async function shareMarketExpert(id: string) {
    const info = await api.expertMarketShare(id);
    notify("分享码已复制：" + info.code + "（有效期至 " +
      (info.expires_at ? new Date(info.expires_at).toLocaleDateString() : "长期") + "）");
  }
  async function publishExpert(id: string, version: string, changelog: string) {
    const result = await api.expertMarketPublish(id, version, changelog);
    notify(result.status === "pending"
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
      notify("专家已更新");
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
      }
      await loadMarket();
      notify("专家已卸载");
    } finally {
      setMarketBusy(null);
    }
  }

  async function refreshConnectorAccount() {
    const operation = connectorOperation.current;
    const account = await api.connectorAccount();
    if (operation === connectorOperation.current) setConnectorAccount(account);
  }

  async function loadConnectorPlugins() {
    try {
      setConnectorPlugins(await api.connectorPlugins());
    } catch (cause) {
      setConnectorMarketError(friendlyError(cause));
    }
  }

  async function loadConnectorMarket(options: { q?: string; page?: number; append?: boolean } = {}) {
    const operation = connectorOperation.current;
    const q = options.q ?? connectorMarketParams.current.q;
    const page = Math.max(1, options.page ?? 1);
    const append = Boolean(options.append);
    connectorMarketParams.current = { q, page };
    const token = ++connectorMarketRequest.current;
    if (append) setConnectorMarketMore(true);
    else setConnectorMarketMore(false);
    const stale = () =>
      operation !== connectorOperation.current || token !== connectorMarketRequest.current;
    try {
      const account = await api.connectorAccount();
      if (stale()) return;
      if (!account) {
        setConnectorMarket(null);
        setConnectorMarketConfig(null);
        setConnectorMarketHasMore(false);
        setConnectorMarketError("");
        return;
      }
      const [list, config] = await Promise.all([
        api.connectorMarket({ q, page, page_size: marketPageSize }),
        append ? Promise.resolve(null) : api.connectorMarketConfig().catch(() => null),
      ]);
      if (stale()) return;
      setConnectorMarket((previous) => {
        if (!append || !previous) return list;
        const seen = new Set(previous.items.map((item) => item.slug));
        return {
          ...list,
          items: [...previous.items, ...list.items.filter((item) => !seen.has(item.slug))],
        };
      });
      if (config) setConnectorMarketConfig(config);
      setConnectorMarketHasMore(list.page * list.page_size < list.total);
      setConnectorMarketError("");
    } catch (cause) {
      if (stale()) return;
      if (!append) {
        setConnectorMarket(null);
        setConnectorMarketConfig(null);
        setConnectorMarketHasMore(false);
      }
      setConnectorMarketError(friendlyError(cause));
    } finally {
      if (token === connectorMarketRequest.current) setConnectorMarketMore(false);
    }
  }

  async function openConnectorDetail(slug: string) {
    setConnectorMarketDetail(null);
    try {
      setConnectorMarketDetail(await api.connectorMarketDetail(slug));
    } catch {}
  }

  async function installConnectorPlugin(slug: string, version = "") {
    if (connectorMarketBusy) return;
    setConnectorMarketBusy(slug);
    setConnectorMarketError("");
    try {
      const plugins = await api.connectorMarketInstall(slug, version || undefined);
      setConnectorPlugins(plugins);
      const installed = plugins.find(plugin => plugin.slug === slug && (!version || plugin.version === version));
      if (!installed) {
        setConnectorMarketError("暂未确认连接器安装结果，请刷新后查看。");
        return;
      }
      notify("已安装连接器「" + (installed.displayName || installed.name) + "」 · v" + installed.version + "。当前状态为「" + installed.status + "」。");
    } catch (cause) {
      setConnectorMarketError("连接器安装失败。" + friendlyError(cause, "请重试。"));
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
      notify("连接器已卸载");
    } catch (cause) {
      setConnectorMarketError(friendlyError(cause, "连接器卸载失败，请重试"));
    } finally {
      setConnectorMarketBusy(null);
    }
  }

  async function toggleConnectorPluginEnabled(slug: string, enabled: boolean) {
    if (connectorMarketBusy) return;
    setConnectorMarketBusy(slug);
    setConnectorMarketError("");
    try {
      setConnectorPlugins(await api.connectorMarketEnable(slug, enabled));
      if (!enabled) setConnectorSelections((list) => list.filter((item) => item !== slug));
      notify(enabled ? "连接器已启用" : "连接器已停用");
    } catch (cause) {
      setConnectorMarketError(friendlyError(cause, "连接器启停失败，请重试"));
    } finally {
      setConnectorMarketBusy(null);
    }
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
      notify("请在浏览器完成连接器授权，完成后回到桌面。", "info");
      const until = Date.now() + 300_000;
      while (Date.now() < until) {
        const attempt: ConnectorOAuthAttemptInfo = await api.connectorOAuthAttempt(slug, started.id);
        if (attempt.status === "completed") {
          await loadConnectorPlugins();
          notify("连接器已连接");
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
      setConnectorMarketError(friendlyError(cause, "连接器连接失败，请重试"));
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
      notify("连接器已断开");
    } catch (cause) {
      setConnectorMarketError(friendlyError(cause, "连接器断开失败，请重试"));
    } finally {
      setConnectorMarketBusy(null);
    }
  }

  useEffect(() => {
    void refreshConnectorAccount().catch(() => undefined);
    void loadConnectorPlugins();
    const resume = () => {
      void refreshConnectorAccount().catch(() => undefined);
      void loadConnectorPlugins();
    };
    window.addEventListener("focus", resume);
    return () => window.removeEventListener("focus", resume);
  }, []);

  useEffect(() => {
    if (view !== "directory" || directoryTab !== "连接器") return;
    void refreshConnectorAccount().catch(() => undefined);
    void loadConnectorPlugins();
    connectorMarketParams.current = { q: "", page: 1 };
    void loadConnectorMarket({ q: "", page: 1 });
  }, [view, directoryTab]);

  function resetConnectorDraft() {
    connectorDraftSession.current = "";
    setConnectorSelections([]);
    setPlazaRefs([]);
  }

  async function leaveAccount(switchAccount = false) {
    try {
      await api.desktopAuthLogout();
      if (switchAccount) await api.desktopAuthStart();
    } catch (error) {
      notify(friendlyError(error, "暂时无法退出登录，请重试。"), "error");
    }
  }

  async function openSettings(
    tab: typeof settingsTab = "general",
  ) {
    if (view !== "settings") settingsReturn.current = view;
    setSettingsTab(tab);
    setSettingsQuery("");
    setAccountOpen(false);
    setView("settings");
    setPicker(null);
    setDetail(null);
    setError("");
    notify("");
    setEditingKey(false);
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

  function closeSettings() {
    setView(settingsReturn.current);
    setSettingsQuery("");
    setError("");
    notify("");
  }

  async function saveConnection() {
    if (!config || settingsBusy) return;
    setSettingsBusy(true);
    setError("");
    notify("");
    try {
      await api.configure(config);
      setConfig(await api.settings());
      setEditingKey(false);
      await loadCapabilities();
      notify("连接设置已保存");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setSettingsBusy(false);
    }
  }

  function updateProvider(provider: string) {
    const meta = providerMeta(provider);
    setEditingKey(false);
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
      setMemory(await (editingMemory ? api.editMemory(editingMemory, memoryText.trim()) : api.addMemory(memoryText.trim())));
      setMemoryText("");
      setEditingMemory(undefined);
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
      setDeletingMemory("");
      if (editingMemory === id) {
        setMemoryText("");
        setEditingMemory(undefined);
      }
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
    draftRef.current = next;
    setDraft(next);
  }

  async function openDraft(id: string) {
    const navigation = ++draftNavigation.current;
    const next = await api.expertDraft(id);
    if (navigation !== draftNavigation.current) return;
    const target = next.hostSessionId ?? next.sessionId ?? "";
    setDraft(next);
    setFollowPrompt("");
    setComposerVersion((value) => value + 1);
    setSession(target);
    setWorkspace(data.sessions.find((item) => item.id === target)?.workspace ?? "");
    setTrialWorkspace("");
    setView("session");
    setDetail(null);
    setPicker(null);
    setError("");
    notify("");
    if (target) {
      const snapshot = await api.state({ session: target, draftId: next.id, after: 0 });
      if (navigation !== draftNavigation.current) return;
      const host = snapshot.sessions.find((item) => item.id === target);
      if (host) setWorkspace(host.workspace);
      setData(snapshot);
      eventCache.current = {
        key: JSON.stringify([target, next.id]),
        events: snapshot.events,
        after: snapshot.events.at(-1)?.seq ?? 0,
      };
    }
  }

  async function classifyIntent(
    message: string,
    turnMode: TaskMode,
    sessionId?: string,
    draftId?: string,
  ): Promise<{ intent: CapabilityIntent | null; cancelled: boolean }> {
    const nav = ++classifyNav.current;
    setError("");
    setPicker(null);
    followLatest.current = true;
    setReadingHistory(false);
    setPendingTurn({ message, mode: turnMode, session: sessionId });
    setIntentPending(true);
    let routedCreation = false;
    try {
      const intent = await api.classifyCapabilityIntent({ message, session: sessionId, draftId });
      routedCreation = intent.action === "clarify" || (intent.action === "create" && Boolean(intent.kind));
      return { intent, cancelled: nav !== classifyNav.current };
    } catch {
      return { intent: null, cancelled: nav !== classifyNav.current };
    } finally {
      if (nav === classifyNav.current) {
        setIntentPending(false);
        if (!routedCreation) setPendingTurn(null);
      }
    }
  }

  async function clarifyCreation(message: string, question?: string, host?: Session) {
    const navigation = draftNavigation.current;
    setPending(true);
    try {
      const groupId = !host ? newGroupId || undefined : undefined;
      const submission = await api.clarifyCapabilityCreation({
        requestId: crypto.randomUUID(), prompt: message, question,
        mode: host ? sessionMode : mode, session: host?.id, groupId,
        projectId: !host ? newProject || undefined : undefined,
        workspace: host?.workspace ?? (workspaceObj?.kind === "files" ? workspace : undefined),
      });
      if (host) {
        if (navigation === draftNavigation.current) {
          setFollowPrompt("");
          setComposerVersion(value => value + 1);
          setPendingTurn(turn => turn ? { ...turn, runId: submission.runId } : turn);
        }
        await refresh();
      } else if (await showFirstRun(submission, navigation, groupId)) {
        setPrompt("");
        setComposerVersion(value => value + 1);
        setEntryIntent("");
      } else if (navigation === draftNavigation.current) {
        setPendingTurn(null);
      }
    } catch (error) {
      if (navigation === draftNavigation.current) {
        setPendingTurn(null);
        setError(friendlyError(error));
      }
    } finally {
      setPending(false);
    }
  }

  async function routeCapabilityCreation(message: string, kind: CapabilityIntentKind, intent?: CapabilityIntent) {
    try {
      if (kind === "connector") {
        setLocalConnectorDraft({ seed: connectorDraftFromMessage(message, intent), message,
          session: view === "session" ? session : undefined });
        return;
      }
      await startInPageDraft(message, kind === "skill");
    } finally {
      setPendingTurn(turn => turn?.message === message && !turn.runId ? null : turn);
    }
  }

  async function refreshInPageDraft(sessionId: string, draftId: string) {
    const [state, latest] = await Promise.all([
      api.state({ session: sessionId, after: 0 }),
      api.expertDraft(draftId).catch(() => null),
    ]);
    setInPageDraft((current) => {
      if (!current || current.session !== sessionId) return current;
      return {
        ...current,
        draft: latest ?? current.draft,
        runs: state.runs.filter((run) => run.session === sessionId),
        events: state.events,
      };
    });
  }

  async function reopenInPageDraft(draftId: string, origin: string) {
    try {
      const draft = await api.expertDraft(draftId);
      setInPageDraft({ draft, session: draft.sessionId ?? "", origin, runs: [], events: [] });
      setDraftPanelOpen(true);
      if (draft.sessionId) await refreshInPageDraft(draft.sessionId, draft.id);
    } catch (e) {
      setError(friendlyError(e));
    }
  }

  /** 发起创建：草稿内联到同一条可见会话，不换页面、不再多一个侧栏聊天。 */
  async function startInPageDraft(message: string, forSkill: boolean) {
    if (createPending) return;
    if (draft && !(draft.enabledVersion && draft.enabledRevision === draft.revision)) {
      setError("当前会话已有进行中的创建，请先完成或放弃");
      return;
    }
    setCreatePending(true);
    setError("");
    const navigation = draftNavigation.current;
    try {
      const host = view === "session" && session && !sessionObj?.trial &&
        !sessionObj?.scheduled && sessionObj?.execution !== "team" ? session : undefined;
      const next = forSkill ? await api.startSkillCreation(message, host) : await api.startExpertCreation(message, host);
      const hostSession = next.hostSessionId;
      if (hostSession && !host && view === "home") rememberSessionApprovals(hostSession, draftApprovals);
      if (navigation !== draftNavigation.current || viewRef.current !== view) return;
      if (hostSession) creationModes.current.set(hostSession, host ? sessionMode : mode);
      if (!hostSession) {
        // 兼容没有宿主会话的旧草稿：退回页内面板。
        const sessionId = next.sessionId ?? "";
        setInPageDraft({ draft: next, session: sessionId, origin: session, runs: [], events: [] });
        setInPageRequests((list) => [...list, { id: next.id, session, message, draftId: next.id }]);
        setDraftPanelOpen(true);
        setPanelPrompt("");
        setFollowPrompt("");
        setPrompt("");
        setEntryIntent("");
        setComposerVersion((value) => value + 1);
        if (sessionId) await refreshInPageDraft(sessionId, next.id);
        return;
      }
      const snapshot = await api.state({ session: hostSession, draftId: next.id, after: 0 });
      if (navigation !== draftNavigation.current || viewRef.current !== view) return;
      const hostInfo = snapshot.sessions.find((item) => item.id === hostSession);
      if (view === "home") setDraftApprovals(defaultApprovalPreferences);
      setDraft(next);
      setSession(hostSession);
      setWorkspace(hostInfo?.workspace ?? workspace);
      setView("session");
      setInPageDraft(null);
      setDraftPanelOpen(false);
      setPanelPrompt("");
      setFollowPrompt("");
      setPrompt("");
      setEntryIntent("");
      setComposerVersion((value) => value + 1);
      setData(snapshot);
      setPendingTurn(null);
      eventCache.current = {
        key: JSON.stringify([hostSession, next.id]),
        events: snapshot.events,
        after: snapshot.events.at(-1)?.seq ?? 0,
      };
      remember(hostInfo?.workspace ?? workspace, hostSession);
      await loadCapabilities();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setCreatePending(false);
    }
  }

  async function sendInPageDraft() {
    const message = panelPrompt.trim();
    if (!inPageDraft || !message || panelBusy) return;
    setPanelBusy(true);
    setError("");
    try {
      await api.start({
        requestId: crypto.randomUUID(),
        mode: "ask",
        agentId: "expert-builder",
        builderDraftId: inPageDraft.draft.id,
        session: inPageDraft.session || undefined,
        prompt: message,
        bases: [],
      });
      setPanelPrompt("");
      if (inPageDraft.session)
        await refreshInPageDraft(inPageDraft.session, inPageDraft.draft.id);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setPanelBusy(false);
    }
  }

  async function answerInPageDraft(runId: string, interactionId: string, value: string) {
    if (!inPageDraft || panelBusy) return;
    setPanelBusy(true);
    try {
      await api.answer(runId, interactionId, value);
      if (inPageDraft.session)
        await refreshInPageDraft(inPageDraft.session, inPageDraft.draft.id);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setPanelBusy(false);
    }
  }

  async function confirmDraft(value: ExpertDraft) {
    const { id, revision } = value;
    setDraftConfirmationError(undefined);
    try {
      return await api.enableExpert({ id, revision });
    } catch (error) {
      const action = isSkillDraft(id) ? "安装技能" : "启用专家";
      setDraftConfirmationError({ id, revision, message: action + "失败。" + friendlyError(error, "请重试。") });
      return undefined;
    }
  }

  function confirmationErrorFor(value: ExpertDraft) {
    if (draftConfirmationError?.id === value.id && draftConfirmationError.revision === value.revision)
      return draftConfirmationError.message;
  }

  async function enableInPageDraft() {
    if (!inPageDraft || panelBusy) return;
    setPanelBusy(true);
    setError("");
    try {
      const result = await confirmDraft(inPageDraft.draft);
      if (!result) return;
      setCaps(result.catalog);
      setInPageDraft((current) => current?.draft.id === result.draft.id ? { ...current, draft: result.draft } : current);
      notify(isSkillDraft(inPageDraft.draft.id) ? "技能已安装" : "专家已启用");
    } finally {
      setPanelBusy(false);
    }
  }

  function confirmDiscardCreation(skill: boolean) {
    return new Promise<boolean>((resolve) => setDiscardConfirm({ skill, resolve }));
  }

  async function discardInPageDraft() {
    if (!inPageDraft || panelBusy) return;
    const skill = isSkillDraft(inPageDraft.draft.id);
    if (!(await confirmDiscardCreation(skill))) return;
    setPanelBusy(true);
    try {
      const { id, revision, generation, sessionId } = inPageDraft.draft;
      await api.discardExpertCreation({ id, revision, generation, sessionId });
      setInPageDraft(null);
      setDraftPanelOpen(false);
      setInPageRequests((list) => list.filter((item) => item.draftId !== id));
      notify("已放弃本次创建");
      await Promise.all([refresh(), loadCapabilities()]);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setPanelBusy(false);
    }
  }

  async function addDraftResource() {
    if (!draft) return;
    const navigation = draftNavigation.current;
    try {
      const next = await api.addExpertResource(draft.id);
      if (next && navigation === draftNavigation.current && draftRef.current?.id === next.id) {
        applyRemoteDraft(next);
        notify("资源已加入草稿");
        await loadCapabilities();
      }
    } catch (e) {
      if (navigation === draftNavigation.current) setError(friendlyError(e));
    }
  }

  async function removeDraftResource(name: string) {
    if (!draft) return;
    const navigation = draftNavigation.current;
    try {
      const next = await api.removeExpertResource(draft.id, name);
      if (navigation === draftNavigation.current && draftRef.current?.id === next.id) {
        applyRemoteDraft(next);
        notify("资源已移除");
      }
    } catch (e) {
      if (navigation === draftNavigation.current) setError(friendlyError(e));
    }
  }

  async function chooseDraftWordTemplate(wordTemplate: string | null) {
    if (!draft || createPending || active) return;
    const navigation = draftNavigation.current;
    setCreatePending(true);
    setError("");
    try {
      const next = await api.saveExpertDraft({ id: draft.id, revision: draft.revision, patch: { wordTemplate } });
      if (navigation === draftNavigation.current && draftRef.current?.id === next.id) applyRemoteDraft(next);
    } catch (e) {
      if (navigation === draftNavigation.current) setError(friendlyError(e));
    } finally {
      setCreatePending(false);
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
    setComposerVersion((value) => value + 1);
    const run = state.runs.find((item) => item.id === runId);
    if (current.hostSessionId) {
      // 创建回合仍在独立会话里跑，但界面留在宿主线程。
      setSession(current.hostSessionId);
      setView("session");
      const host = state.sessions.find((item) => item.id === current.hostSessionId);
      if (host) {
        setWorkspace(host.workspace);
        remember(host.workspace, host.id);
      }
    } else {
      const created = state.sessions.find((item) => item.id === run?.session);
      if (created) {
        setSession(created.id);
        setWorkspace(created.workspace);
        remember(created.workspace, created.id);
      }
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

  async function startTrial(message?: string) {
    if (!draft || active || createPending) return;
    const forSkill = isSkillDraft(draft.id);
    if (!draft.instructions.trim()) {
      setError(forSkill ? "请先在对话中说明技能要怎么做，再试运行" : "请先在对话中说明专家要怎么做，再试运行");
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
      await api.start({
        requestId: crypto.randomUUID(),
        mode: workspaceId ? "do" : "ask",
        ...(forSkill ? { trialSkillDraftId: draft.id } : { trialDraftId: draft.id, agentId: draft.id, expertId: draft.id }),
        draftRevision: draft.revision,
        workspace: workspaceId || undefined,
        prompt: message?.trim() || (forSkill ? "按本轮载入的技能试运行，并说明结果。" : "用测试材料试运行这个专家。"),
        bases: [],
        skills: forSkill ? [] : skills,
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
    if (!draft || createPending) return;
    const navigation = draftNavigation.current;
    if (!(await confirmDiscardCreation(isSkillDraft(draft.id)))) return;
    if (navigation !== draftNavigation.current || draftRef.current?.id !== draft.id) return;
    setCreatePending(true);
    setError("");
    try {
      const { id, revision, generation, sessionId } = draft;
      // 从当前会话页放弃时保留会话本身，页面和已有对话继续展示。
      await api.discardExpertCreation({ id, revision, generation, sessionId, keepHost: true });
      if (navigation === draftNavigation.current) {
        draftRef.current = null;
        setDraft(null);
        setFollowPrompt("");
        setComposerVersion((value) => value + 1);
      }
      notify("已放弃本次创建");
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
      const result = await confirmDraft(draft);
      if (!result) return;
      setCaps(result.catalog);
      applyRemoteDraft(result.draft);
      setFollowPrompt("");
      setComposerVersion((value) => value + 1);
      notify(isSkillDraft(result.draft.id) ? "技能已安装" : "专家已启用");
      await refresh();
    } catch (e) {
      setError(friendlyError(e, "确认已完成，刷新会话失败。"));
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
        const restoredWidth = clampSidebarWidth(saved.sidebarWidth);
        sidebarWidthRef.current = restoredWidth;
        setSidebarWidth(restoredWidth);
        changeWorkspaceTree({
          workspaceTreeOpen: saved.workspaceTreeOpen === true,
          expandedWorkspaceIds: saved.expandedWorkspaceIds ?? [],
        });
        changeGroupsTree({
          groupsOpen: saved.groupsOpen !== false,
          expandedGroupIds: saved.expandedGroupIds ?? [],
        });
        const found = saved.session
          ? d.sessions.find((item) => item.id === saved.session)
          : undefined;
        if (found) {
          if (found.projectId && d.projects?.some(project => project.id === found.projectId && project.status === "active")) {
            expandWorkspace(found.projectId);
          }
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
    const onResize = () => {
      const next = clampSidebarWidth(sidebarWidthRef.current);
      if (next !== sidebarWidthRef.current) {
        sidebarWidthRef.current = next;
        setSidebarWidth(next);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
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
    return api.onOpenInteraction((target) => {
      void revealInteraction(target.session, target.run, target.interactionId);
    });
  }, []);
  useEffect(() => {
    void api.update().then(setUpdate).catch(() => {});
    return api.onUpdate(setUpdate);
  }, []);
  useLayoutEffect(() => {
    const start = entrySwitchStart.current;
    entrySwitchStart.current = null;
    const switcher = entrySwitch.current;
    const core = entryCore.current;
    if (start === null || !switcher || !core) return;

    // Start from the displayed position, including an interrupted switch.
    const offset = start - switcher.getBoundingClientRect().top;
    const translate = [`0 ${offset}px`, "0 0"];
    const timing = { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" };
    const animations = [
      switcher.animate({ translate }, timing),
      core.animate({ translate, opacity: [0.8, 1] }, timing),
    ];
    entryModeAnimations.current = animations;
    return () => {
      for (const animation of animations) animation.cancel();
      entryModeAnimations.current = [];
    };
  }, [mode, view]);
  useLayoutEffect(() => {
    followLatest.current = true;
    setReadingHistory(false);
  }, [scopeKey]);
  useEffect(() => {
    void act(refresh);
  }, [scopeKey]);
  useEffect(() => {
    if (!linkedDraftId || draftRef.current?.id === linkedDraftId) return;
    let current = true;
    void api.expertDraft(linkedDraftId).then(next => {
      if (current && next.hostSessionId === visibleSession) applyRemoteDraft(next);
    }).catch(() => undefined);
    return () => { current = false; };
  }, [visibleSession, linkedDraftId]);
  useEffect(() => {
    // 新会话的第一轮已经进入状态快照后，撤掉「启动中」的临时标记和乐观占位。
    const runId = pendingTurn?.runId;
    if (!runId) return;
    if (!data.runs.some((run) => run.id === runId)) return;
    pendingSessionRef.current = "";
    setPendingTurn(null);
  }, [pendingTurn, data.runs]);
  useEffect(() => {
    if (!inPageDraft || !draftPanelOpen || !inPageDraft.session) return;
    let alive = true;
    const tick = () => {
      if (alive) void refreshInPageDraft(inPageDraft.session, inPageDraft.draft.id).catch(() => undefined);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [inPageDraft?.session, inPageDraft?.draft.id, draftPanelOpen]);
  useEffect(() => {
    if (inPageDraft && inPageDraft.origin !== session) {
      setInPageDraft(null);
      setDraftPanelOpen(false);
      setPanelPrompt("");
    }
  }, [session, inPageDraft?.origin]);
  useLayoutEffect(() => {
    const box = history.current;
    if (!box) return;
    if (followLatest.current && !box.contains(document.activeElement)) {
      box.scrollTop = box.scrollHeight;
    } else {
      setReadingHistory(box.scrollHeight - box.scrollTop - box.clientHeight >= 48);
    }
  }, [data.events.at(-1)?.seq, data.runs, pendingTurn?.message, scopeKey, Boolean(artifactPreview)]);
  useEffect(() => setArtifactPreview(undefined), [view, session]);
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

  const workspaceObj = data.workspaces.find((item) => item.id === workspace);
  const sessionObj = data.sessions.find((item) => item.id === session);
  const sessionProject = data.projects?.find(project => project.id === sessionObj?.projectId);
  const workspaceHistory = view === "session" && sessionObj?.projectId && sessionProject?.status !== "active"
    ? sessionProject?.status === "archived" ? "此工作区已归档，恢复后可以继续任务。" : "此工作区已移除，仍可查看任务记录和已保存的成果。"
    : "";
  const referenceSession = view === "session" ? sessionObj?.id : undefined;
  const referenceProject = (view === "session" ? sessionObj?.projectId : newProject) || undefined;
  const taskReferenceDraft = useTaskReferenceDraft(
    JSON.stringify([view, referenceSession, referenceProject, connectorAccount?.endpoint, connectorAccount?.username]),
    (view === "session" ? followPrompt : prompt).trim(),
    { sessionId: referenceSession, projectId: referenceProject }, api.taskReferences,
    Boolean(sessionObj && !sessionObj.trial && !sessionObj.scheduled && sessionObj.agentId !== "expert-builder" && !workspaceHistory &&
      materialFiles.length + plazaRefs.length !== 1),
  );
  const hasFileAccess = Boolean(
    (view === "session" ? sessionObj?.projectId : newProject) ||
    materialFiles.length || taskReferenceDraft.selected?.kind === "artifact" || workspaceObj?.kind === "files",
  );
  const sessionRuns = data.runs.filter((item) => item.session === session);
  const hostThread = Boolean(draft && draft.hostSessionId === session);
  // 宿主会话下的创建子会话，即使草稿已放弃也保留在宿主线程里展示。
  const childThreadSessions = new Set(
    data.sessions.filter((item) => item.hostSessionId === session).map((item) => item.id),
  );
  // 宿主线程把创建会话的 run 一起算进来；创建助手仍然是独立身份。
  const threadRuns = data.runs.filter((run) =>
    run.session === session ||
    childThreadSessions.has(run.session) ||
    (draft && (draft.hostSessionId === session || draft.sessionId === session) && run.draftId === draft.id),
  );
  const lastRun = threadRuns.at(-1);
  // 未读按整条线程计算：宿主会话与它内联的创建子会话共用同一个蓝点。
  const unreadKey = view === "session"
    ? threadRuns.filter(run => run.status === "completed" && run.unread).map(run => run.id).join(",")
    : "";
  useEffect(() => {
    if (!unreadKey) return;
    const box = history.current;
    if (!box) return;
    const anchors = Array.from(box.querySelectorAll<HTMLElement>("[data-unread-run]"));
    const done = new Set<string>();
    const visible = (el: HTMLElement) => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return false;
      const rect = el.getBoundingClientRect(), area = box.getBoundingClientRect();
      return rect.bottom > area.top && rect.top < area.bottom;
    };
    const confirm = () => {
      for (const el of anchors) {
        const run = el.dataset.unreadRun;
        if (!run || done.has(run) || !visible(el)) continue;
        done.add(run);
        void api.markRead(session, run).catch(() => done.delete(run));
      }
    };
    const observer = new IntersectionObserver(confirm, { root: box });
    for (const el of anchors) observer.observe(el);
    window.addEventListener("focus", confirm);
    document.addEventListener("visibilitychange", confirm);
    box.addEventListener("scroll", confirm, { passive: true });
    confirm();
    return () => {
      observer.disconnect();
      window.removeEventListener("focus", confirm);
      document.removeEventListener("visibilitychange", confirm);
      box.removeEventListener("scroll", confirm);
    };
  }, [view, session, unreadKey]);
  const taskStatuses = new Map(data.runs.filter(run => isPendingTask(run.status)).map(run => [run.session, run.status]));
  const taskIndicators = new Map<string, SidebarTaskState>();
  for (const run of data.runs) {
    const state = taskIndicators.get(run.session) ?? {};
    if (isPendingTask(run.status)) state.status = run.status;
    else state.terminal = run.status;
    if (run.status === "completed" && run.unread) state.unread = true;
    taskIndicators.set(run.session, state);
  }
  // 子会话不单独出现在侧栏，把它的运行状态转给宿主行。
  for (const child of data.sessions) {
    if (child.agentId !== "expert-builder" || !child.hostSessionId) continue;
    const state = taskIndicators.get(child.id);
    if (!state) continue;
    const hostState = taskIndicators.get(child.hostSessionId) ?? {};
    taskIndicators.set(child.hostSessionId, {
      status: hostState.status ?? state.status,
      terminal: hostState.terminal ?? state.terminal,
      unread: hostState.unread || state.unread,
    });
  }
  const active = view === "session" ? threadRuns.find(run => isPendingTask(run.status)) : undefined;
  const anyActive = [...taskStatuses.values()].some(status => status !== "queued");
  // 待处理摘要来自主进程；这里只做展示和定位，不改变事项状态。
  const pendingItems = data.pending ?? [];
  const pendingWaiting = pendingItems.filter(item => item.state === "waiting");
  const sessionPending = pendingWaiting.filter(item => item.session === session);
  const pendingById = new Map(pendingItems.map(item => [item.id, item]));
  const pendingKey = pendingWaiting.map(item => item.id).join(",");
  useEffect(() => {
    // 桌面端在前台、用户正在其他页面时显示一次应用内提示；失焦时由主进程发系统通知。
    const threadRunIds = new Set(threadRuns.map(run => run.id));
    for (const item of pendingWaiting) {
      if (announcedPending.current.has(item.id)) continue;
      announcedPending.current.add(item.id);
      if (!document.hasFocus()) continue;
      // 创建回合跑在子会话里，卡片却显示在当前宿主线程中；这种情况用户已经在看，不再弹提醒。
      if (viewRef.current === "session" &&
          (scopeRef.current.session === item.session || threadRunIds.has(item.run))) continue;
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
      setPendingNotice({
        id: item.id, title: item.title, kind: item.kind,
        session: item.session, run: item.run,
      });
      noticeTimer.current = setTimeout(() => setPendingNotice(null), 6000);
    }
  }, [pendingKey]);
  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);
  const sessionAgent = sessionObj?.agentId;
  const effectiveExpertId = view === "session" ? nextSessionExpert || sessionAgent || "" : expertId;
  const effectiveExpert = caps?.experts.find(
    (expert) => expert.id === effectiveExpertId,
  );
  const archivedSessions = data.sessions.filter(item => !item.trial && item.archivedAt &&
    !(item.agentId === "expert-builder" && item.hostSessionId));
  const normalSessions = data.sessions.filter((item) => !item.trial && !item.archivedAt &&
    !(item.agentId === "expert-builder" && item.hostSessionId));
  const allGroups = data.groups ?? [];
  const archivedGroups = allGroups.filter(group => group.archivedAt);
  const conversationGroups = allGroups.filter(group => !group.archivedAt);
  const ungroupedSessions = normalSessions.filter((item) => !item.groupId);
  // 最近任务悬停时间：按展示线程取宿主与其创建子会话里最新的一次执行时间。
  const latestTaskAt = useMemo(() => {
    const hosts = new Map<string, string>();
    for (const item of data.sessions) if (item.hostSessionId) hosts.set(item.id, item.hostSessionId);
    const latest = new Map<string, number>();
    for (const item of data.sessions) {
      if (!item.updatedAt) continue;
      const key = hosts.get(item.id) ?? item.id;
      if ((latest.get(key) ?? 0) < item.updatedAt) latest.set(key, item.updatedAt);
    }
    return latest;
  }, [data.sessions]);
  const pinnedRecentSessions = ungroupedSessions.filter(item => item.pinnedAt);
  const activeRecentSessions = ungroupedSessions.filter((item) => {
    if (item.pinnedAt) return false;
    const state = taskIndicators.get(item.id);
    return Boolean(state?.status || state?.unread);
  });
  const idleRecentSessions = ungroupedSessions.filter((item) => {
    if (item.pinnedAt) return false;
    const state = taskIndicators.get(item.id);
    return !state?.status && !state?.unread;
  });
  const groupDeleteCount = groupDialog
    ? data.sessions.filter(item => item.groupId === groupDialog.group.id &&
        !(item.agentId === "expert-builder" && item.hostSessionId)).length : 0;
  const expertNeedsFiles = Boolean(
    effectiveExpert?.tools.some((tool) => fileTools.includes(tool)),
  );
  const skillOwner = effectiveExpert ?? hiredExperts[0];
  const applicableSkills = [
    ...(skillOwner ? packageSkillInfos(skillOwner) : []),
    ...(caps?.skills ?? []).filter((skill) => skill.installed && skill.source !== "expert" &&
      (!skillOwner || skill.applicableTo.includes(skillOwner.id))),
  ];
  const sessionMode = hostThread || childThreadSessions.size > 0
    ? (sessionRuns.at(-1)?.mode ?? creationModes.current.get(session) ?? "do")
    : (lastRun?.mode ?? "do");
  const sessionSupportsLocalApproval = sessionObj?.execution !== "team" &&
    !sessionObj?.trial && !sessionObj?.scheduled && sessionObj?.agentId !== "expert-builder";
  const sessionSupportsApproval = sessionMode === "do" && sessionSupportsLocalApproval;
  const sessionApprovals = useMemo(() => session
    ? savedApprovals.get(session) ?? readSessionApprovals(session)
    : defaultApprovalPreferences, [session, savedApprovals]);
  const fullAccessDraft = useRef<{ token: string; session?: string; readOnly: boolean } | undefined>(undefined);
  const pendingFullFollow = useRef(false);
  const followUpRef = useRef<((force?: boolean) => void) | undefined>(undefined);
  const [fullAccessPending, setFullAccessPending] = useState(false);
  const [fullAccessAsk, setFullAccessAsk] = useState<{ session?: string; navigation: number; readOnly: boolean }>();

  function takeFullAccess() {
    const token = fullAccessDraft.current?.token;
    fullAccessDraft.current = undefined;
    pendingFullFollow.current = false;
    return token;
  }

  function revokeFullAccess(token?: string) {
    if (token) void api.revokeFullAccess(token).catch(() => undefined);
  }

  function discardFullAccess() {
    revokeFullAccess(takeFullAccess());
  }

  function rememberSessionApprovals(targetSession: string, prefs: ApprovalPreferences) {
    setSavedApprovals(previous => new Map(previous).set(targetSession, prefs));
    try { localStorage.setItem(sessionApprovalKey(targetSession), JSON.stringify(prefs)); } catch {}
  }

  function saveApprovalMode(value: ApprovalMode, readOnly: boolean, targetSession?: string) {
    const field = readOnly ? "localRead" : "task";
    if (targetSession) {
      const previous = savedApprovals.get(targetSession) ?? readSessionApprovals(targetSession);
      rememberSessionApprovals(targetSession, { ...previous, [field]: value });
    } else setDraftApprovals(previous => ({ ...previous, [field]: value }));
  }

  function copyMessage(id: string, text: string) {
    void api.copyText(text).then(() => {
      setCopiedMessage(id);
      window.setTimeout(() => setCopiedMessage(current => current === id ? "" : current), 1400);
    }).catch(() => undefined);
  }

  useEffect(() => {
    const grant = fullAccessDraft.current;
    if (!grant) return;
    const sameDraft = grant.session === undefined
      ? view === "home" && mode === (grant.readOnly ? "ask" : "do") && !newTeamExecution
      : view === "session" && grant.session === session && sessionSupportsLocalApproval &&
        sessionMode === (grant.readOnly ? "ask" : "do");
    if (!sameDraft) discardFullAccess();
  }, [view, mode, newTeamExecution, session, sessionMode, sessionSupportsLocalApproval]);

  async function chooseApprovalMode(value: ApprovalMode, targetSession?: string, readOnly = false) {
    if (value !== "full") {
      discardFullAccess();
      saveApprovalMode(value, readOnly, targetSession);
      return;
    }
    // 已经是完全访问档位时不再重复确认；只有从其他档位切换过来才弹授权。
    const preferences = targetSession ? sessionApprovals : draftApprovals;
    if (preferences[readOnly ? "localRead" : "task"] === "full" || fullAccessPending) return;
    const navigation = draftNavigation.current;
    try {
      if (fullAccessRestricted(await api.securityRules())) throw Error("设备规则已关闭完全访问");
      if (navigation === draftNavigation.current) setFullAccessAsk({ session: targetSession, navigation, readOnly });
    } catch (error) {
      if (navigation === draftNavigation.current) setError(friendlyError(error));
    }
  }

  async function confirmFullAccess() {
    const ask = fullAccessAsk;
    if (!ask || fullAccessPending) return;
    // 上一轮发送因缺少本轮授权而挂起时，确认后继续发出。
    const resume = pendingFullFollow.current;
    pendingFullFollow.current = false;
    setFullAccessAsk(undefined);
    setFullAccessPending(true);
    try {
      const token = await api.requestFullAccess(ask.session, ask.readOnly ? "local-read" : undefined);
      if (!token) return;
      if (ask.navigation !== draftNavigation.current || viewRef.current !== (ask.session ? "session" : "home")) {
        revokeFullAccess(token);
        return;
      }
      fullAccessDraft.current = { token, session: ask.session, readOnly: ask.readOnly };
      saveApprovalMode("full", ask.readOnly, ask.session);
      if (resume) setTimeout(() => {
        if (ask.navigation === draftNavigation.current) followUpRef.current?.(true);
      }, 0);
    } catch (error) {
      setError(friendlyError(error));
    } finally {
      setFullAccessPending(false);
    }
  }

  const usableSkill = (skill: SkillInfo) => {
    if (
      (view === "session" ? sessionMode : mode) === "ask" &&
      !hasFileAccess &&
      skill.tools.some((tool) =>
        ["list_materials", "read_text", "read_excel"].includes(tool),
      )
    )
      return false;
    return true;
  };
  const hasConnectorInput = connectorSelections.length > 0 || plazaRefs.length > 0;
  const canWriteReport = effectiveExpert?.tools.some(tool => toolGroup(tool) === "report");
  const requiresLocalFiles = expertNeedsFiles && !canWriteReport && !hasConnectorInput;

  function switchMode(next: TaskMode) {
    if (next !== mode && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      entrySwitchStart.current = entrySwitch.current?.getBoundingClientRect().top ?? null;
    }
    setMode(next);
    setPicker(null);
    if (next === "ask" && !expertId) setSkillsList([]);
    if (next === "do" && !expertId && hiredExperts.length) setExpertId("");
  }
  function selectExpert(id: string) {
    const expert = caps?.experts.find((item) => item.id === id);
    if (view === "session") {
      setNextSessionExpert(id === sessionObj?.agentId ? "" : id);
      followSkillsChanged.current = true;
    } else setExpertId(id);
    setSkillsList(skillIdsFor(expert));
    if (view !== "session" && workspaceObj?.kind === "ask") setWorkspace("");
    setPicker(null);
    setError("");
  }
  function removeExpert() {
    setExpertId("");
    setNextSessionExpert("");
    setSkillsList([]);
    setPicker(null);
    setError("");
  }
  function toggleSkill(id: string) {
    if (view === "session") followSkillsChanged.current = true;
    setSkillsList((list) =>
      list.includes(id) ? list.filter((item) => item !== id) : [...list, id],
    );
  }
  function toggleConnectorPlugin(slug: string) {
    setConnectorSelections((list) =>
      list.includes(slug) ? list.filter((item) => item !== slug) : [...list, slug],
    );
  }
  function anchorPicker(anchor: HTMLElement) {
    for (const animation of entryModeAnimations.current) animation.finish();
    setPickerAnchor(anchor.getBoundingClientRect());
  }
  async function openPicker(
    group: NonNullable<typeof picker>,
    anchor?: HTMLElement,
  ) {
    setError("");
    if (anchor) anchorPicker(anchor);
    setPickerQuery("");
    setPicker(group);
  }
  function openPickerRoot(anchor: HTMLElement) {
    taskReferenceDraft.close();
    setError("");
    anchorPicker(anchor);
    setPickerQuery("");
    setPicker("files");
  }
  function openPlaza(forTask = false) {
    plazaTaskSession.current = forTask && view === "session" ? session : "";
    setView("plaza"); setPicker(null); setDetail(null); setError(""); notify("");
    void refreshConnectorAccount().catch(() => undefined);
  }
  function quoteFromPlaza(reference: PlazaReference) {
    if (plazaRefs.length >= 8 && !plazaRefs.some((item) => item.kbId === reference.kbId && item.name === reference.name))
      throw Error("本轮最多引用 8 份知识广场资料");
    setPlazaRefs((items) => [...items.filter((item) => item.kbId !== reference.kbId || item.name !== reference.name), reference]);
    const target = plazaTaskSession.current;
    plazaTaskSession.current = "";
    connectorDraftSession.current = target;
    setView(target && target === session ? "session" : "home");
    setPicker(null); setDetail(null); setError("");
  }

  function openSchedules(projectId = "", planId = "") {
    setScheduleProject(projectId);
    setSchedulePlan(planId);
    setView("schedule");
    setPicker(null);
    setDetail(null);
    setError("");
    notify("");
  }

  function openConversationSchedule(id: string) {
    void act(async () => {
      const entry = await api.conversationSchedule(id);
      if (entry.planId) {
        openSchedules(entry.draft.projectId || "", entry.planId);
        return;
      }
      const snapshot = await api.schedules({ projectId: entry.draft.projectId });
      setConversationSchedule({ ...entry, id, defaults: snapshot.defaults });
    });
  }

  async function openResultSession(id: string) {
    const fresh = await refresh();
    const item = fresh.sessions.find(entry => entry.id === id);
    if (!item) throw Error("结果会话不存在或当前账号无权查看");
    selectSession(item, fresh.runs);
  }

  useEffect(() => api.onOpenSchedules(openSchedules), []);

  // 切换账号后，主进程已经回收未发送的副本；界面上的草稿卡片一并作废
  const accountKey = connectorAccount ? connectorAccount.endpoint + "|" + connectorAccount.username : "";
  const accountKeyRef = useRef(accountKey);
  useEffect(() => {
    if (accountKeyRef.current === accountKey) return;
    accountKeyRef.current = accountKey;
    clearDraftAttachments();
    for (const draft of sessionComposerDrafts.current.values())
      for (const item of draft.attachments)
        if (item.id) void api.removeAttachment(item.id).catch(() => undefined);
    sessionComposerDrafts.current.clear();
  }, [accountKey]);

  function goDirectory(tab: MarketTab) {
    setDirectoryTab(tab);
    setPicker(null);
    setDetail(null);
    setError("");
    setView("directory");
  }
  async function pickFolderGroup() {
    if (ownershipPicking) return;
    setOwnershipPicking(true);
    setError("");
    try {
      const project = await api.projects.pickFolderGroup();
      if (!project) return;
      await refresh();
      chooseOwnership({ kind: "project", id: project.id });
      expandWorkspace(project.id);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setOwnershipPicking(false);
    }
  }
  function appendMaterialFiles(files: MaterialPick[]) {
    setMaterialFiles((list) => {
      const next = [...list];
      for (const file of files)
        if (next.length < 20 && !next.some((entry) => entry.id === file.id))
          next.push({ id: file.id, name: file.name });
      return next;
    });
  }

  function attachmentName(path: string) {
    return path.split(/[\\/]/).pop() || path;
  }

  function attachmentSlots() {
    return attachmentMaxCount - draftAttachmentsRef.current.filter((item) => item.state !== "error").length;
  }

  function attachmentCardFrom(
    key: string,
    result: { ok: boolean; name: string; attachment?: { id: string; name: string; size: number; mime?: string; kind?: "image" | "audio" | "video"; readable: boolean }; error?: string },
    source?: string,
  ): DraftAttachment {
    if (result.ok && result.attachment)
      return {
        key,
        id: result.attachment.id,
        name: result.attachment.name,
        size: result.attachment.size,
        ...(result.attachment.kind ? { kind: result.attachment.kind } : {}),
        ...(result.attachment.mime ? { mime: result.attachment.mime } : {}),
        readable: result.attachment.readable,
        state: "ready",
        ...(source ? { source } : {}),
      };
    return { key, name: result.name, size: 0, state: "error", error: result.error || "添加失败", ...(source ? { source } : {}) };
  }

  /** 一次粘贴/选择的所有路径走同一条导入链路；同一路径只添加一次。 */
  async function importAttachmentPaths(paths: string[]) {
    const seen = new Set<string>();
    const fresh: string[] = [];
    for (const path of paths) {
      if (!path || seen.has(path) || attachmentSources.current.has(path)) continue;
      seen.add(path);
      attachmentSources.current.add(path);
      fresh.push(path);
    }
    if (!fresh.length) return;
    const provisional = fresh.map((path) => ({
      key: "draft-" + ++attachmentSeq.current,
      name: attachmentName(path),
      size: 0,
      state: "adding" as const,
      source: path,
    }));
    setDraftAttachments((list) => [...list, ...provisional]);
    try {
      const results = await api.attachFiles(fresh);
      const byIndex = new Map(results.map((item) => [item.index, item]));
      const orphans: string[] = [];
      provisional.forEach((item, index) => {
        const result = byIndex.get(index);
        if (result?.ok && result.attachment && removedAttachmentKeys.current.has(item.key)) {
          removedAttachmentKeys.current.delete(item.key);
          orphans.push(result.attachment.id);
        }
      });
      for (const id of orphans) void api.removeAttachment(id).catch(() => undefined);
      setDraftAttachments((list) =>
        list.map((item) => {
          const index = provisional.findIndex((entry) => entry.key === item.key);
          if (index < 0) return item;
          const result = byIndex.get(index);
          if (!result) return { ...item, state: "error", error: "附件添加失败，请重试" };
          if (!result.ok && item.source) attachmentSources.current.delete(item.source);
          return attachmentCardFrom(item.key, result, item.source);
        }),
      );
      const failed = results.filter((item) => !item.ok);
      if (failed.length) setError(failed[0]?.error || "部分附件添加失败");
    } catch (e) {
      for (const item of provisional) if (item.source) attachmentSources.current.delete(item.source);
      const message = friendlyError(e);
      setDraftAttachments((list) =>
        list.map((item) =>
          provisional.some((entry) => entry.key === item.key) ? { ...item, state: "error", error: message } : item,
        ),
      );
      setError(message);
    }
  }

  /** 浏览器只给了字节时按块传回主进程，卡片在接收完成前保持「正在添加」。 */
  async function uploadAttachmentFile(file: File) {
    const source = "bytes:" + (file.name || "附件") + ":" + file.size + ":" + file.lastModified;
    if (attachmentSources.current.has(source)) return;
    if (attachmentSlots() <= 0) {
      const key = "draft-" + ++attachmentSeq.current;
      setDraftAttachments((list) => [
        ...list,
        { key, name: file.name || "附件", size: file.size, state: "error", error: "一次最多添加 " + attachmentMaxCount + " 个附件" },
      ]);
      return;
    }
    attachmentSources.current.add(source);
    const key = "draft-" + ++attachmentSeq.current;
    setDraftAttachments((list) => [
      ...list,
      { key, name: file.name || "附件", size: file.size, state: "adding", source },
    ]);
    let uploadId = "";
    try {
      const begin = await api.attachmentUploadBegin({
        name: file.name || "附件",
        size: file.size,
        mime: file.type || undefined,
      });
      uploadId = begin.id;
      for (let offset = 0; offset < file.size; offset += attachmentChunkBytes) {
        if (removedAttachmentKeys.current.has(key)) {
          await api.attachmentUploadAbort(uploadId);
          removedAttachmentKeys.current.delete(key);
          return;
        }
        const bytes = new Uint8Array(
          await file.slice(offset, offset + attachmentChunkBytes).arrayBuffer(),
        );
        await api.attachmentUploadChunk(uploadId, offset, bytes);
      }
      const attachment = await api.attachmentUploadFinish(uploadId);
      uploadId = "";
      if (removedAttachmentKeys.current.has(key)) {
        removedAttachmentKeys.current.delete(key);
        await api.removeAttachment(attachment.id);
        return;
      }
      setDraftAttachments((list) =>
        list.map((item) => (item.key === key ? attachmentCardFrom(key, { ok: true, name: attachment.name, attachment }, source) : item)),
      );
    } catch (e) {
      if (uploadId) void api.attachmentUploadAbort(uploadId).catch(() => undefined);
      attachmentSources.current.delete(source);
      const message = friendlyError(e);
      setDraftAttachments((list) =>
        list.map((item) => (item.key === key ? { ...item, state: "error", error: message } : item)),
      );
      setError(message);
    }
  }

  /** 粘贴：有磁盘路径的走快照复制，只有字节的走分块传输。 */
  async function addAttachmentFiles(files: File[]) {
    const withPath: Array<{ file: File; path: string }> = [];
    const bytesOnly: File[] = [];
    for (const file of files) {
      let path = "";
      try {
        path = api.filePathOf(file) || "";
      } catch {
        path = "";
      }
      if (path) withPath.push({ file, path });
      else bytesOnly.push(file);
    }
    if (withPath.length) await importAttachmentPaths(withPath.map((item) => item.path));
    for (const file of bytesOnly) await uploadAttachmentFile(file);
  }

  /** 资源管理器复制只留下 CF_HDROP 时，由主进程读出文件再走同一导入链路。 */
  async function pasteClipboardAttachments() {
    try {
      const results = await api.attachFromClipboard();
      if (!results.length) return;
      const cards = results.map((result) => attachmentCardFrom("draft-" + ++attachmentSeq.current, result));
      setDraftAttachments((list) => [...list, ...cards]);
      const failed = results.filter((item) => !item.ok);
      if (failed.length) setError(failed[0]?.error || "部分附件添加失败");
    } catch (e) {
      setError(friendlyError(e));
    }
  }

  async function pickAttachments() {
    setPicker(null);
    try {
      const results = await api.pickAttachments();
      if (!results.length) return;
      const cards = results.map((result) => attachmentCardFrom("draft-" + ++attachmentSeq.current, result));
      setDraftAttachments((list) => [...list, ...cards]);
      const failed = results.filter((item) => !item.ok);
      setError(failed.length ? failed[0]?.error || "部分附件添加失败" : "");
      setPicker(null);
    } catch (e) {
      setError(friendlyError(e));
    }
  }

  function removeDraftAttachment(key: string) {
    const item = draftAttachments.find((entry) => entry.key === key);
    removedAttachmentKeys.current.add(key);
    setDraftAttachments((list) => list.filter((entry) => entry.key !== key));
    if (item?.source) attachmentSources.current.delete(item.source);
    if (item?.id) void api.removeAttachment(item.id).catch(() => undefined);
  }

  /** 换任务、换会话或发送成功后清空草稿附件；已发送的副本由任务记录接管。 */
  function clearDraftAttachments(preserveStored = false) {
    const items = draftAttachmentsRef.current;
    for (const item of items) if (item.state === "adding") removedAttachmentKeys.current.add(item.key);
    draftAttachmentsRef.current = [];
    attachmentSources.current.clear();
    setDraftAttachments([]);
    if (!preserveStored)
      for (const item of items) if (item.id) void api.removeAttachment(item.id).catch(() => undefined);
  }

  function saveAttachment(item: AttachmentCard, runId?: string) {
    if (!item.id) return;
    void act(() => api.saveAttachment(item.id!, runId));
  }
  function openLibraryPicker(onPick: (files: MaterialPick[]) => void) {
    setLibraryPick(() => onPick);
  }
  async function hireReal(id: string, hired: boolean) {
    const value = await api.setExpertHired(id, hired);
    setCaps(value);
    if (!hired && expertId === id) {
      setExpertId("");
      setSkillsList([]);
    }
    return value;
  }
  async function useRealExpert(id: string, sample?: string) {
    const value = await api.capabilities();
    setCaps(value);
    const expert = value.experts.find((item) => item.id === id);
    if (!expert?.hired) throw Error("专家尚未聘用，请重新聘用后再开工");
    // 点击展示案例：总是新开一个「新建任务」并把案例文案填进输入框。
    if (sample !== undefined) {
      newTask();
      setMode("do");
      setExpertId(id);
      setSkillsList(skillIdsFor(expert));
      setPrompt(sample);
      setComposerVersion((value) => value + 1);
      return;
    }
    const switchingSession = Boolean(sessionObj && sessionObj.agentId !== "expert-builder" && !sessionObj.trial);
    if (switchingSession) {
      setNextSessionExpert(id === sessionObj?.agentId ? "" : id);
    } else if (session) {
      newTask();
    }
    setMode("do");
    setExpertId(id);
    setSkillsList(skillIdsFor(expert));
    if (!switchingSession && workspaceObj?.kind === "ask") setWorkspace("");
    if (sample) {
      if (switchingSession) setFollowPrompt(sample);
      else setPrompt(sample);
    }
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
      const ok = await new Promise<boolean>((resolve) => {
        setSkillUninstallConfirm({ affected, resolve });
      });
      if (!ok) return false;
    }
    const value = await api.skillPackage(action, id);
    // 保存对话框点「取消」时不算成功，也不刷新目录
    if (!value) return false;
    setCaps(value);
    if (id && (action === "disable" || action === "uninstall"))
      setSkillsList((list) => list.filter((key) => !key.startsWith(id + "@")));
    return true;
  }
  function useSkill(id: string, sample?: string) {
    // 点击展示案例：新开一个「新建任务」，输入框填入对应文案。
    if (sample !== undefined) {
      newTask();
      setMode("do");
      const owner = hiredExperts[0];
      const info = caps?.skills.find((skill) => skill.id === id);
      if (info && (!owner || info.applicableTo.includes(owner.id))) setSkillsList([id]);
      setPrompt(sample);
      setComposerVersion((value) => value + 1);
      return;
    }
    if (!applicableSkills.some((skill) => skill.id === id)) {
      setError("该技能不适用于当前专家，请先选择对应专家");
      return;
    }
    setSkillsList((list) => (list.includes(id) ? list : [...list, id]));
    setView("home");
    setDetail(null);
    setError("");
  }
  function createIntent(tab: Exclude<MarketTab, "连接器">) {
    newTask();
    setMode("ask");
    setExpertId("");
    setSkillsList([]);
    setWorkspace("");
    // 入口只改标题、占位和示例；不预填内容，也不提前创建草稿。
    setEntryIntent(tab);
    setPrompt("");
    setComposerVersion((value) => value + 1);
  }
  function selectSession(source: Session, runs = data.runs, initialDraft: ExpertDraft | null = null) {
    // 创建会话只是宿主线程的执行子会话；从通知或旧记录点进来时回到宿主。
    const item = source.agentId === "expert-builder" && source.hostSessionId
      ? data.sessions.find((entry) => entry.id === source.hostSessionId) ?? source
      : source;
    classifyNav.current++;
    setIntentPending(false);
    setPendingTurn(null);
    const previousOwner = composerOwnerRef.current;
    if (previousOwner) saveComposerDraft(previousOwner);
    else if (viewRef.current !== "session") clearDraftAttachments();
    if (fullAccessDraft.current && fullAccessDraft.current.session !== item.id)
      discardFullAccess();
    if (item.projectId && !item.trial && !item.scheduled) {
      const project = data.projects?.find(entry => entry.id === item.projectId);
      if (project) expandWorkspace(item.projectId);
    }
    restoreComposerDraft(item.id, runs.findLast((run) => run.session === item.id)?.skills ?? []);
    setComposerVersion((value) => value + 1);
    const navigation = ++draftNavigation.current;
    setDraft(initialDraft);
    if (!initialDraft && item.agentId !== "expert-builder") {
      void api.expertDraftForSession(item.id).then((next) => {
        if (navigation === draftNavigation.current) setDraft(next ?? null);
      }).catch(() => undefined);
    }
    setTrialWorkspace("");
    setSession(item.id);
    setWorkspace(item.workspace);
    setView("session");
    notify("");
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

  function clampSidebarWidth(value: number) {
    const max = Math.min(480, Math.floor(window.innerWidth * 0.42));
    return Math.max(200, Math.min(max, Math.round(value)));
  }

  function applySidebarWidth(value: number) {
    const next = clampSidebarWidth(value);
    sidebarWidthRef.current = next;
    setSidebarWidth(next);
  }

  function beginSidebarResize(event: React.PointerEvent<HTMLDivElement>) {
    if (sidebarCollapsed) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    document.body.classList.add("resizing-sidebar");
    const move = (e: PointerEvent) =>
      applySidebarWidth(startWidth + e.clientX - startX);
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      document.body.classList.remove("resizing-sidebar");
      remember(workspace, session);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  function resetSidebarWidth() {
    applySidebarWidth(252);
    remember(workspace, session);
  }

  function resizeSidebarKey(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    applySidebarWidth(
      sidebarWidthRef.current + (event.key === "ArrowRight" ? 16 : -16),
    );
    remember(workspace, session);
  }

  function clampSettingsMenuWidth(value: number) {
    const max = Math.min(420, Math.floor(window.innerWidth * 0.5));
    return Math.max(180, Math.min(max, Math.round(value)));
  }

  function applySettingsMenuWidth(value: number) {
    const next = clampSettingsMenuWidth(value);
    settingsMenuWidthRef.current = next;
    setSettingsMenuWidth(next);
  }

  function beginSettingsMenuResize(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = settingsMenuWidthRef.current;
    document.body.classList.add("resizing-settings-menu");
    const move = (e: PointerEvent) =>
      applySettingsMenuWidth(startWidth + e.clientX - startX);
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      document.body.classList.remove("resizing-settings-menu");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  function resetSettingsMenuWidth() {
    applySettingsMenuWidth(240);
  }

  function resizeSettingsMenuKey(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    applySettingsMenuWidth(
      settingsMenuWidthRef.current + (event.key === "ArrowRight" ? 16 : -16),
    );
  }

  function newTask() {
    discardFullAccess();
    setDraftApprovals(defaultApprovalPreferences);
    pendingSessionRef.current = "";
    classifyNav.current++;
    setIntentPending(false);
    setEntryIntent("");
    if (viewRef.current !== "session") taskReferenceDraft.clear();
    const previousOwner = composerOwnerRef.current;
    if (previousOwner) saveComposerDraft(previousOwner);
    clearDraftAttachments(Boolean(previousOwner));
    changeComposerOwner("");
    setPendingTurn(null);
    followSkillsChanged.current = false;
    setOwnership({ kind: "none" });
    setTeamExecution(false);
    setMaterialFiles([]);
    setNextSessionExpert("");
    setExpertId("");
    setSkillsList([]);
    setConnectorSelections([]);
    setWorkspace("");
    resetConnectorDraft();
    draftNavigation.current++;
    setSession("");
    setView("home");
    setDraft(null);
    notify("");
    setPicker(null);
    setDetail(null);
    setPrompt("");
    setComposerVersion((value) => value + 1);
    // 新建即换了一个输入框：正在录音/转写的语音输入随之作废
    setComposerEpoch((value) => value + 1);
    setError("");
    remember("", "");
  }
  function newChat() {
    // 从其他页面返回「新建聊天」时保留已输入的草稿；已经在首页再点才视为新建并清空
    const draft = view !== "home" && mode === "ask" ? prompt : "";
    newTask();
    setMode("ask");
    if (draft) {
      setDraftApprovals(draftApprovals);
      setPrompt(draft);
      setComposerVersion((value) => value + 1);
    }
  }
  function newTaskDo() {
    const draft = view !== "home" && mode === "do" ? prompt : "";
    newTask();
    setMode("do");
    if (draft) {
      setDraftApprovals(draftApprovals);
      setPrompt(draft);
      setComposerVersion((value) => value + 1);
    }
  }
  async function showFirstRun({ runId, sessionId }: { runId: string; sessionId: string }, navigation: number, groupId?: string) {
    rememberSessionApprovals(sessionId, draftApprovals);
    const d = await refresh();
    if (navigation !== draftNavigation.current || viewRef.current !== "home") return false;
    setPendingTurn(turn => turn ? { ...turn, session: sessionId, runId } : turn);
    taskReferenceDraft.clear();
    connectorDraftSession.current = sessionId;
    const nextSession = d.sessions.find(item => item.id === sessionId);
    if (nextSession?.projectId) expandWorkspace(nextSession.projectId);
    if (groupId) {
      const groups = groupsTreeRef.current;
      changeGroupsTree({ groupsOpen: true, expandedGroupIds: groups.expandedGroupIds.includes(groupId)
        ? groups.expandedGroupIds : [groupId, ...groups.expandedGroupIds].slice(0, 200) });
    }
    setSession(sessionId);
    setDraftApprovals(defaultApprovalPreferences);
    if (nextSession) setWorkspace(nextSession.workspace);
    pendingSessionRef.current = sessionId;
    changeComposerOwner(sessionId);
    setView("session");
    remember(nextSession?.workspace ?? workspace, sessionId);
    return true;
  }
  async function send() {
    if (pending || createPending || intentPending || fullAccessPending) return;
    if (!prompt.trim()) {
      setError("请输入任务或问题");
      return;
    }
    if (draftAttachments.some((item) => item.state === "adding")) {
      setError("附件正在添加，请稍候再发送");
      return;
    }
    if (newGroupId && !conversationGroups.some(group => group.id === newGroupId)) {
      setOwnership({ kind: "none" });
      setTeamExecution(false);
      setError("目标分组已被删除，请重新选择分组");
      return;
    }
    if (newProject && !(data.projects ?? []).some(project => project.id === newProject && project.status === "active")) {
      setOwnership({ kind: "none" });
      setTeamExecution(false);
      setError("目标分组已归档或移除，请重新选择分组");
      return;
    }
    const message = prompt.trim();
    const groupId = newGroupId || undefined;
    const projectId = newProject || undefined;
    const approvalMode = mode === "do" && !newTeamExecution ? draftApprovals.task : undefined;
    const hasTypedSources = hasLocalPathInput(message);
    const localReadApprovalMode = mode === "ask" && hasTypedSources ? draftApprovals.localRead : undefined;
    // 入口只提供输入引导；这条消息到底走哪条流程，由统一意图判断决定。
    const { intent, cancelled } = await classifyIntent(message, mode, undefined, draft?.id);
    if (cancelled) return;
    if (intent?.action === "clarify") {
      await clarifyCreation(message, intent.question);
      return;
    }
    if (intent?.action === "create" && intent.kind) {
      await routeCapabilityCreation(message, intent.kind, intent);
      return;
    }
    const chosen = expertId;
    const expert = chosen ? caps?.experts.find((item) => item.id === chosen) : undefined;
    if (chosen && !expert?.hired) {
      setError("该专家未聘用，请先到能力扩展聘用");
      return;
    }
    if (!taskReferenceDraft.ready(message, materialFiles.length + plazaRefs.length === 1)) return;
    const reference = taskReferenceDraft.selected;
    if (mode === "do" && requiresLocalFiles && !hasFileAccess && !hasTypedSources) {
      setError("请输入本地文件路径，或通过＋添加资料");
      return;
    }
    // 档位已选为完全访问时直接签发本轮授权；只有从其他档位切换时才需要手动确认。
    const navigation = draftNavigation.current;
    let fullAccessToken: string | undefined;
    if (approvalMode === "full" || localReadApprovalMode === "full") {
      const readOnly = localReadApprovalMode === "full";
      const grant = fullAccessDraft.current;
      fullAccessToken = grant && !grant.session && grant.readOnly === readOnly ? takeFullAccess() : undefined;
      if (!fullAccessToken) {
        try {
          fullAccessToken = (await api.requestFullAccess(undefined, readOnly ? "local-read" : undefined)) ?? undefined;
          if (!fullAccessToken) throw Error("未能获取完全访问授权，请重新选择「完全访问」并确认");
        } catch (error) { setError(friendlyError(error)); return; }
      }
      if (navigation !== draftNavigation.current || viewRef.current !== "home") {
        revokeFullAccess(fullAccessToken);
        return;
      }
    }
    setPending(true);
    setError("");
    setPicker(null);
    followLatest.current = true;
    setReadingHistory(false);
    setPendingTurn({
      message,
      mode,
      attachments: draftAttachments.filter((item) => item.state === "ready" && item.id),
    });
    // 新任务切到会话后，乐观占位要留到真正的任务记录进入状态快照，
    // 否则中间会闪一帧「未命名会话 / 开始第一次工作」。
    let switched = false;
    try {
      const requestId = crypto.randomUUID();
      const submission = await api.submitTask({
        requestId,
        mode,
        execution: newTeamExecution ? "team" : undefined,
        approvalMode,
        localReadApprovalMode,
        expertId: chosen || undefined,
        projectId,
        groupId,
        workspace: workspaceObj?.kind === "files" ? workspace : undefined,
        prompt: prompt.trim(),
        bases: [],
        skills: skillsList,
        connectorSelections: connectorSelections.length
          ? connectorSelections.map((slug) => ({ slug, tools: [] }))
          : undefined,
        plazaRefs: plazaRefs.length ? plazaRefs.map((item) => item.ref) : undefined,
        fileRefs: materialFiles.length ? materialFiles.map((item) => item.id) : undefined,
        attachments: draftAttachments.some((item) => item.state === "ready" && item.id)
          ? draftAttachments.filter((item) => item.state === "ready" && item.id).map((item) => item.id!)
          : undefined,
        taskReference: reference ? { kind: reference.kind, id: reference.id } : undefined,
      } satisfies Start, fullAccessToken);
      switched = await showFirstRun(submission, navigation, groupId);
      if (!switched) return;
      setPrompt("");
      setComposerVersion((value) => value + 1);
      clearDraftAttachments();
      setPicker(null);
      setEntryIntent("");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      revokeFullAccess(fullAccessToken);
      setPending(false);
      if (!switched) setPendingTurn(null);
    }
  }

  async function followUp(force = false) {
    if (workspaceHistory) return;
    const draftOpen = Boolean(draft && !(draft.enabledVersion && draft.enabledRevision === draft.revision));
    // 宿主线程里的创建回合仍然走创建助手；启用后自动回到普通任务。
    if (sessionObj?.agentId === "expert-builder" || (!sessionObj && draft) ||
        (draft?.hostSessionId === session && draftOpen)) {
      if (draft && draftOpen) await sendCreate();
      return;
    }
    if (!sessionObj || !followPrompt.trim() || pending || active || intentPending || (!force && fullAccessPending)) return;
    if (draftAttachments.some((item) => item.state === "adding")) {
      setError("附件正在添加，请稍候再发送");
      return;
    }
    const message = followPrompt.trim();
    // 会话里每次输入都判断；创建意图在当前页面打开草稿面板，不切换会话。
    const { intent, cancelled } = await classifyIntent(message, sessionMode, sessionObj.id, draft?.id);
    if (cancelled) return;
    if (intent?.action === "clarify") {
      await clarifyCreation(message, intent.question, sessionObj);
      return;
    }
    if (intent && ["continue", "trial", "enable"].includes(intent.action) && draft &&
        draft.hostSessionId === session &&
        draft.enabledVersion && draft.enabledRevision === draft.revision) {
      setError(isSkillDraft(draft.id)
        ? "当前技能已安装，不能继续修改草稿；请在「我的技能」创建新版本。"
        : "当前专家已启用，不能继续修改草稿；请在「我的专家」创建新版本。");
      return;
    }
    if (intent?.action === "create" && intent.kind) {
      await routeCapabilityCreation(message, intent.kind, intent);
      return;
    }
    const supportsReference = !sessionObj.trial && !sessionObj.scheduled;
    const followFileCount = materialFiles.length + (connectorDraftSession.current === sessionObj.id ? plazaRefs.length : 0);
    if (supportsReference && !taskReferenceDraft.ready(message, followFileCount === 1)) return;
    const reference = supportsReference ? taskReferenceDraft.selected : undefined;
    const approvalMode = sessionSupportsApproval ? sessionApprovals.task : undefined;
    const localReadApprovalMode = sessionMode === "ask" && sessionSupportsLocalApproval && hasLocalPathInput(message)
      ? sessionApprovals.localRead : undefined;
    // 档位已选为完全访问时直接签发本轮授权；只有从其他档位切换时才需要手动确认。
    let fullAccessToken: string | undefined;
    if (approvalMode === "full" || localReadApprovalMode === "full") {
      const readOnly = localReadApprovalMode === "full";
      const grant = fullAccessDraft.current;
      fullAccessToken = grant?.session === sessionObj.id && grant.readOnly === readOnly ? takeFullAccess() : undefined;
      if (!fullAccessToken) {
        try {
          fullAccessToken = (await api.requestFullAccess(sessionObj.id, readOnly ? "local-read" : undefined)) ?? undefined;
          if (!fullAccessToken) throw Error("未能获取完全访问授权，请重新选择「完全访问」并确认");
        } catch (error) { setError(friendlyError(error)); return; }
      }
      if (viewRef.current !== "session" || scopeRef.current.session !== sessionObj.id) {
        revokeFullAccess(fullAccessToken);
        return;
      }
    }
    setPending(true);
    setError("");
    setPicker(null);
    followLatest.current = true;
    setReadingHistory(false);
    setPendingTurn({
      message,
      mode: sessionMode,
      session: sessionObj.id,
      attachments: draftAttachments.filter((item) => item.state === "ready" && item.id),
    });
    setComposerVersion((value) => value + 1);
    try {
      const { runId: id } = await api.submitTask({
        requestId: crypto.randomUUID(),
        mode: sessionMode,
        approvalMode,
        localReadApprovalMode,
        agentId: nextSessionExpert || sessionObj.agentId,
        skills: followSkillsChanged.current || nextSessionExpert ? skillsList : undefined,
        connectorSelections: connectorSelections.length
          ? connectorSelections.map((slug) => ({ slug, tools: [] }))
          : undefined,
        workspace: sessionObj.workspace,
        session: sessionObj.id,
        prompt: message,
        bases: [],
        plazaRefs: connectorDraftSession.current === sessionObj.id && plazaRefs.length ? plazaRefs.map((item) => item.ref) : undefined,
        fileRefs: materialFiles.length ? materialFiles.map((item) => item.id) : undefined,
        attachments: draftAttachments.some((item) => item.state === "ready" && item.id)
          ? draftAttachments.filter((item) => item.state === "ready" && item.id).map((item) => item.id!)
          : undefined,
        taskReference: reference ? { kind: reference.kind, id: reference.id } : undefined,
      }, fullAccessToken);
      setPendingTurn((turn) => turn ? { ...turn, runId: id } : turn);
      setFollowPrompt("");
      clearDraftAttachments();
      if (viewRef.current !== "session" || scopeRef.current.session !== sessionObj.id) {
        await refresh();
        return;
      }
      taskReferenceDraft.clear();
      setNextSessionExpert("");
      followSkillsChanged.current = false;
      await refresh();
      remember(sessionObj.workspace, sessionObj.id);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      revokeFullAccess(fullAccessToken);
      setPending(false);
      setPendingTurn(null);
      setComposerVersion((value) => value + 1);
    }
  }
  followUpRef.current = followUp;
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
        sidebarWidth: sidebarWidthRef.current,
        ...workspaceTreeRef.current,
        ...groupsTreeRef.current,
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
    const spaceBelow = pickerAnchor
      ? window.innerHeight - pickerAnchor.bottom - 12
      : 0;
    const spaceAbove = pickerAnchor ? pickerAnchor.top - 12 : 0;
    const openBelow =
      spaceBelow >= 220 || spaceBelow >= spaceAbove;
    const pickSpace = Math.max(160, (openBelow ? spaceBelow : spaceAbove) - 8);
    const pickerStyle = pickerAnchor
      ? ({
          left: Math.max(
            12,
            Math.min(pickerAnchor.left, window.innerWidth - 640),
          ),
          alignItems: openBelow ? "flex-start" : "flex-end",
          ["--pick-space" as string]: pickSpace + "px",
          ...(openBelow
            ? { top: pickerAnchor.bottom + 8 }
            : {
                bottom: Math.max(
                  12,
                  window.innerHeight - pickerAnchor.top + 8,
                ),
              }),
        } as import("react").CSSProperties)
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
            <div className="pkroots">
              {rootButton("files", "添加文件", "clip")}
            </div>
            <div className="pkroots">
              {rootButton("experts", "专家", "profile")}
              {rootButton("skills", "技能", "spark")}
              {rootButton("connectors", "连接器", "db")}
            </div>
          </div>
          {picker !== "root" && (
            <div className={"picksub" + (picker === "files" ? " compact" : "")}>
              {picker === "files" && (
                <div className="pklist">
                  <button
                    type="button"
                    className="pkrow"
                    onClick={() => void pickAttachments()}
                  >
                    <span className="picker-symbol">
                      <PickerIcon name="upload" />
                    </span>
                    <span className="pkcol">
                      <span className="pkname">本地文件</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="pkrow"
                    onClick={() => { setPicker(null); openLibraryPicker((files) => appendMaterialFiles(files)); }}
                  >
                    <span className="picker-symbol"><LibraryGlyph className="pkico-svg" /></span>
                    <span className="pkcol">
                      <span className="pkname">资料库</span>
                    </span>
                  </button>
                  {(view === "home" || (view === "session" && sessionObj && !sessionObj.trial && !sessionObj.scheduled && sessionObj.agentId !== "expert-builder" && !workspaceHistory)) &&
                    <button type="button" className="pkrow" onClick={() => {
                      setPicker(null);
                      void taskReferenceDraft.open();
                    }}>
                      <span className="picker-symbol"><PickerIcon name="file" /></span>
                      <span className="pkcol"><span className="pkname">历史任务或产物</span></span>
                    </button>}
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
                            "pkrow" + (effectiveExpertId === expert.id ? " on" : "")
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
                          {effectiveExpertId === expert.id && (
                            <span className="pktick" aria-hidden="true">
                              ✓
                            </span>
                          )}
                        </button>
                      ))
                    ) : (
                      <EmptyState compact>
                        {query ? "没有匹配的专家" : "还没有聘用专家"}
                      </EmptyState>
                    )}
                  </div>
                  <div className="pkfoot">
                    <button
                      type="button"
                      className="pkfootbtn"
                      onClick={() => goDirectory("专家")}
                    >
                      <span className="pkfoot-arrow">→</span>
                      <span>聘请更多专家</span>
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
                          onClick={() => { toggleSkill(skill.id); setPicker(null); }}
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
                      <EmptyState compact>
                        {query ? "没有匹配的技能" : "当前上下文没有可选用技能"}
                      </EmptyState>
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
                  {!connectorPlugins.length && (
                    <div className="pklist">
                      <EmptyState compact>请先从连接器市场安装连接器。</EmptyState>
                    </div>
                  )}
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
                              onClick={() => { toggleConnectorPlugin(item.slug); setPicker(null); }}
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
  function taskComposer(inSession = false, creation?: { creating: boolean; locked: boolean }) {
    const bound = inSession && view === "session" && Boolean(sessionObj);
    const approvalPreferences = bound ? sessionApprovals : draftApprovals;
    const pendingHere = pendingTurn && (pendingTurn.session === session || !bound && !pendingTurn.session);
    const composerMode = inSession ? pendingHere && pendingTurn ? pendingTurn.mode : sessionMode : mode;
    // 创建回合跑在同一条线程的子会话里，停止/排队状态按整条线程显示。
    const currentRun = bound && active ? active : undefined;
    const readOnlyApproval = composerMode === "ask" && !creation?.creating &&
      hasLocalPathInput(inSession ? currentRun?.prompt ?? followPrompt : prompt);
    const waitingTrial = currentRun?.trial && currentRun.status === "waiting";
    const canSelectTeamExecution = enableNewTeamExecution && !bound &&
      data.projects?.some((item) => item.id === newProject);
    const existingTeam = bound && sessionObj?.execution === "team";
    const materialObj = workspaceObj?.kind === "files" ? workspaceObj : undefined;
    const ownershipOptions: OwnershipOption[] = [
      ...conversationGroups.map(group => ({ kind: "group" as const, id: group.id, name: group.name, icon: group.icon, color: group.color })),
      ...(data.projects ?? [])
        .filter(project => project.status === "active")
        .map(project => ({ kind: "project" as const, id: project.id, name: project.name, path: project.root, icon: project.icon, color: project.color })),
    ];
    const ownershipBar = !inSession ? (
      <OwnershipBar
        options={ownershipOptions}
        value={ownership}
        disabled={pending || createPending || intentPending}
        picking={ownershipPicking}
        onSelect={chooseOwnership}
        onCreateGroup={() => setWorkspaceDialog({ kind: "editor", select: true })}
        onPickFolder={() => void pickFolderGroup()}
      />
    ) : undefined;
    const hasSelection = Boolean(
      materialObj || materialFiles.length || plazaRefs.length || taskReferenceDraft.selected,
    );
    const referenceTag = taskReferenceDraft.selected ? (() => {
      const reference = taskReferenceDraft.selected;
      const label = reference.kind === "reply" ? reference.taskTitle + "的答复" : reference.title;
      return (
        <span className="selection-tag reference-tag" key="task-reference">
          <EntryIcon name="archive" />
          <button
            type="button"
            className="selection-tag-name"
            title={label}
            onClick={() => {
              if (reference.kind !== "artifact") return;
              setArtifactPreview({ id: reference.id, title: label });
            }}
          >
            {label}
          </button>
          <button type="button" aria-label={"移除引用 " + label} onClick={() => taskReferenceDraft.remove()}>
            ×
          </button>
        </span>
      );
    })() : null;
    const selectionTags = (
      <>
        {referenceTag}
        {plazaRefs.map((item) => (
          <span className="selection-tag" key={"plaza:" + item.ref}>
            <EntryIcon name="archive" />
            <span title={"广场 · " + item.name}>广场 · {item.name}</span>
            <button
              type="button"
              aria-label={"移出 广场 · " + item.name}
              onClick={() => setPlazaRefs((items) => items.filter((entry) => entry.ref !== item.ref))}
            >
              ×
            </button>
          </span>
        ))}
        {materialFiles.map((file) => (
          <span className="selection-tag" key={file.id}>
            <EntryIcon name="file" />
            {mediaFormat(file.name) ?
              <button type="button" className="task-media-chip-name" title={file.name}
                aria-label={"预览媒体 " + file.name} onClick={() => setMediaPreview({ ref: file.id })}>{file.name}</button> :
              <span title={file.name}>{file.name}</span>}
            <button
              type="button"
              aria-label={"移除文件 " + file.name}
              onClick={() =>
                setMaterialFiles((list) =>
                  list.filter((item) => item.id !== file.id),
                )
              }
            >
              ×
            </button>
          </span>
        ))}
        {materialObj && (
          <span className="selection-tag">
            <EntryIcon name="archive" />
            <span title={materialObj.root}>{lastSegment(materialObj.root)}</span>
            {!bound && <button
              type="button"
              aria-label="移除资料文件夹"
              onClick={() => setWorkspace("")}
            >
              ×
            </button>}
          </span>
        )}
      </>
    );
    const selectedSkills = skillsList.flatMap((id) => {
      const skill = applicableSkills.find((item) => item.id === id)
        ?? caps?.skills?.find((item) => item.id === id);
      return skill ? [skill] : [];
    });
    const hasMetaChips = Boolean(
      effectiveExpert || connectorSelections.length || selectedSkills.length,
    );
    const metaChips = (
      <>
        {effectiveExpert && (
          <span className="connector-pill" data-kind="expert" title={effectiveExpert.name}>
            <span className="connector-pill-kind" aria-hidden="true">
              <PickerIcon name="profile" /><em>专家</em>
            </span>
            <button
              type="button"
              className="connector-pill-label"
              onClick={(event) => void openPicker("experts", event.currentTarget)}
            >
              {effectiveExpert.name}
            </button>
            <button
              type="button"
              onClick={removeExpert}
              aria-label={"移出 " + effectiveExpert.name}
            >
              ×
            </button>
          </span>
        )}
        {connectorSelections.map((slug) => {
          const plugin = connectorPlugins.find((item) => item.slug === slug);
          const name = plugin?.displayName ?? slug;
          return (
            <span className="connector-pill" data-kind="connector" key={slug}>
              <span className="connector-pill-kind" aria-hidden="true">
                <PickerIcon name="db" /><em>连接器</em>
              </span>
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
        {selectedSkills.map((skill) => (
          <span className="connector-pill" data-kind="skill" key={"skill:" + skill.id} title={skill.name}>
            <span className="connector-pill-kind" aria-hidden="true">
              <PickerIcon name="spark" /><em>技能</em>
            </span>
            <button
              type="button"
              className="connector-pill-label"
              onClick={(event) => void openPicker("skills", event.currentTarget)}
            >
              {skill.name}
            </button>
            <button
              type="button"
              onClick={() => toggleSkill(skill.id)}
              aria-label={"移出 " + skill.name}
            >
              ×
            </button>
          </span>
        ))}
      </>
    );
    const hint = intentPending
      ? "正在判断这条消息的去向…"
      : currentRun?.status === "queued"
      ? "排队中，可以先写下一条"
      : currentRun ? "可以先写下一条，本轮结束后发送"
      : composerMode === "do" && requiresLocalFiles && !hasFileAccess && !inSession
        ? "可输入本地资料路径，或通过＋添加资料"
        : "";
    const plus = (
      <button
        type="button"
        className="plusbtn"
        aria-label="添加文件、专家、技能或连接器"
        title="添加文件、专家、技能或连接器"
        disabled={pending || Boolean(currentRun) || Boolean(creation?.creating)}
        onClick={(event) => openPickerRoot(event.currentTarget)}
      >
        <EntryIcon name="plus" />
      </button>
    );
    const label = composerMode === "ask" ? "提问" : "开始工作";
    const stopLabel = currentRun?.status === "queued" ? "取消排队" : "停止任务";
    const submit = () => void (inSession ? followUp() : send());
    const submitButton = (
      <button
        type="button"
        className="send"
        disabled={currentRun ? currentRun.status === "cancelling" : pending || createPending || intentPending || Boolean(creation?.locked)}
        onClick={() => currentRun ? void act(() => api.cancel(currentRun.id)) : submit()}
        aria-label={currentRun ? stopLabel : label}
        title={currentRun ? stopLabel : hint || label + "（Enter 发送，Alt + Enter 换行）"}
      >
        {currentRun ? <span className="task-stop-icon" aria-hidden="true" /> : <EntryIcon name="arrow" />}
      </button>
    );
    const attachmentEnabled =
      !creation?.creating &&
      (!inSession ||
        Boolean(sessionObj && !sessionObj.trial && !sessionObj.scheduled && sessionObj.agentId !== "expert-builder"));
    const attachmentCards = draftAttachments.length ? (
      <AttachmentCards
        items={draftAttachments}
        showSize={false}
        onRemove={removeDraftAttachment}
        onPreview={(item) => { if (item.id) setMediaPreview({ attachmentId: item.id }); }}
        loadThumb={api.taskMediaSource}
      />
    ) : undefined;
    return <TaskComposer
      mode={composerMode}
      value={inSession ? pendingHere ? "" : followPrompt : prompt}
      version={composerVersion}
      placeholder={waitingTrial ? "请在试运行的卡片里回复或确认操作" : inSession && creation?.creating
        ? "继续补充要求…"
        : !inSession && entryIntent
          ? `描述你想创建的${entryIntent}；也可以直接问别的`
          : composerMode === "ask" ? "问问 Steplume：校本口径、材料要点" : "说清要交什么：给谁看、做什么用、有什么要求"}
      label={inSession ? "继续任务" : undefined}
      inputRef={inSession ? sessionInput : undefined}
      disabled={pending || createPending || intentPending || Boolean(creation?.locked) || Boolean(waitingTrial)}
      onChange={inSession ? setFollowPrompt : setPrompt}
      onSubmit={submit}
      add={plus}
      approval={(composerMode === "do" || readOnlyApproval) && (inSession ? sessionSupportsLocalApproval : !newTeamExecution) &&
        <TaskApprovalControl
          key={bound ? session : "new"}
          value={readOnlyApproval ? approvalPreferences.localRead : approvalPreferences.task}
          readOnly={readOnlyApproval}
          disabled={pending || createPending || intentPending || fullAccessPending || Boolean(currentRun)}
          hint={creation?.creating ? "所选档位用于后续的普通任务。创建草稿使用专用流程。"
            : currentRun?.approvalMode && currentRun.approvalMode !== approvalPreferences.task
              ? `正在运行的任务使用「${approvalModeLabels[currentRun.approvalMode]}」，所选档位用于后续任务。`
              : readOnlyApproval ? "此档位用于聊天中点名的本地资料读取" : undefined}
          onOpen={() => { setPicker(null); taskReferenceDraft.close(); }}
          onChange={value => void chooseApprovalMode(value, bound ? session : undefined, readOnlyApproval)}
        />}
      send={submitButton}
      ownership={ownershipBar}
      controls={hasMetaChips || canSelectTeamExecution || existingTeam ? <>
        {metaChips}
        {canSelectTeamExecution && <button className="connector-pill-label" type="button"
          aria-pressed={teamExecution} disabled={pending || createPending}
          onClick={() => setTeamExecution(value => !value)}>
          {teamExecution ? "✓ 团队执行" : "团队执行"}
        </button>}
        {existingTeam && <span className="connector-pill">本地 Team</span>}
      </> : undefined}
      selection={hasSelection ? selectionTags : undefined}
      attachments={attachmentEnabled ? attachmentCards : undefined}
      onPasteFiles={attachmentEnabled ? (files) => void addAttachmentFiles(files) : undefined}
      onPasteClipboard={attachmentEnabled ? () => void pasteClipboardAttachments() : undefined}
      dictation={{ draft: inSession && session ? "session:" + session : "new:" + composerMode + ":" + composerEpoch }}
      references={<TaskReferenceControl draft={taskReferenceDraft} disabled={pending || createPending || Boolean(currentRun)}
        openArtifact={id => void act(() => api.projects.artifact(id, "open"))} />}
    />;
  }

  function home() {
    const taskCardCount = 3;
    const directExperts = hiredExperts.slice(0, taskCardCount);
    const expertSamples =
      (effectiveExpert?.samples?.length ? effectiveExpert.samples : hiredExperts[0]?.samples) ?? [];
    const creationSamples = entryIntent === "专家"
      ? ["把一类固定工作沉淀成可复用的专家", "创建一个会议纪要验收专家", "把报价审核的做法做成专家"]
      : entryIntent === "技能"
        ? ["把这套审核规则保存成技能", "把这段处理流程做成可安装技能", "把常见问答整理成技能"]
        : [];
    const samples = creationSamples.length ? creationSamples : expertSamples.length ? expertSamples : defaultAskSamples;
    const sampleIcons = ["search", "file", "chat"] as const;
    const recentAsks = normalSessions.filter((item) => recentRuns(item)?.mode === "ask").slice(0, 3);
    const hint = mode === "do" && requiresLocalFiles && !hasFileAccess ? "可输入本地资料路径，或通过＋添加资料" : "";

    return (
      <section
        className={"entry " + (mode === "ask" ? "ask-entry" : "do-entry") + (inPageDraft && draftPanelOpen ? " with-draft-panel" : "")}
      >
        <div className="entry-core" ref={entryCore}>
          <h1 className="entry-q">
            {entryIntent
              ? `创建${entryIntent}：先说说你的需求`
              : mode === "ask" ? "有什么想先问清的？" : "这次要一起做什么？"}
          </h1>
          {inPageDraft && (
            <div className="draft-bar">
              <span>{isSkillDraft(inPageDraft.draft.id) ? "技能草稿" : "专家草稿"} · {inPageDraft.draft.name || "未命名"}</span>
              <button type="button" onClick={() => setDraftPanelOpen((open) => !open)}>
                {draftPanelOpen ? "收起" : "展开"}
              </button>
            </div>
          )}
          {inPageRequests.filter((item) => item.session === "").map((item) => (
            <div className="in-page-request-card" key={item.id}>
              <span>{item.message}</span>
              <button type="button" onClick={() => void reopenInPageDraft(item.draftId, "")}>
                查看草稿
              </button>
            </div>
          ))}
          {taskComposer()}
          {error && <InlineMessage tone="error" className="entry-error">{error}</InlineMessage>}
          {hint && <HelpText>{hint}</HelpText>}
          {mode === "ask" ? (
            <>
              {samples.length > 0 && (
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
              )}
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
              {Array.from({ length: taskCardCount - directExperts.length }, (_, index) => (
                <div className="taskcard taskcard-placeholder" key={index} aria-hidden="true">
                  <span className="tasktop">
                    <span className="taskic">
                      <EntryIcon name="file" />
                    </span>
                    <span className="tryhint" />
                  </span>
                  <span className="task-placeholder-line" />
                  <span className="task-placeholder-line" />
                  <span className="task-placeholder-line" />
                </div>
              ))}
            </div>
          )}
        </div>
        {inPageDraft && draftPanelOpen && inPageDraftPanel()}
        {pickerContent()}
      </section>
    );
  }
  function settingsView() {
    const tabs = [
      ["general", "通用", ["通用", "开机自启", "启动", "存储", "任务文件", "保存位置", "应用存储", "缓存", "清理", "数据目录", "文件夹"]],
      ["connection", "连接", ["连接", "模型", "服务商", "模型名称", "API Key", "密钥", "连接器"]],
      ["memory", "记忆", ["记忆", "长期记忆", "偏好"]],
      ["security", "安全中心", ["安全中心", "AI 安全防护", "模型安全复核", "任务访问控制", "完全访问",
        "执行前风险审查", "工具内容注入防护", "敏感信息外发保护", "禁止工具", "禁止站点", "命令规则", "网址路径规则",
        "文件安全", "受保护目录", "安全规则", "文件保护", "覆盖", "备份", "恢复", "批量删除", "审计"]],
      ["archived", "已归档", ["已归档", "归档", "恢复", "已删除的分组", "历史分组"]],
      ["usage", "用量", ["用量", "Token", "token", "消费", "花费", "费用", "计费", "单价", "统计"]],
      ["about", "关于", ["关于", "版本", "更新", "软件"]],
    ] as const;
    const archiveTime = (at?: number) => {
      if (!at) return "";
      const date = new Date(at);
      const pad = (value: number) => String(value).padStart(2, "0");
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    };
    const archivedItems = [
      ...archivedGroups.map(group => ({
        key: "g:" + group.id, name: group.name, icon: group.icon, color: group.color,
        description: "普通分组" + (group.archivedAt ? " · 归档于 " + archiveTime(group.archivedAt) : ""),
        group, project: undefined as Project | undefined, session: undefined as Session | undefined,
      })),
      ...(data.projects ?? []).filter(project => project.status === "archived").map(project => ({
        key: "p:" + project.id, name: project.name, icon: project.icon, color: project.color,
        description: "本地文件夹 · 归档于 " + archiveTime(project.updated),
        group: undefined as ConversationGroup | undefined, project, session: undefined as Session | undefined,
      })),
      ...archivedSessions.map(session => ({
        key: "s:" + session.id, name: session.title || "未命名任务", icon: undefined, color: undefined,
        description: "任务 · 归档于 " + archiveTime(session.archivedAt),
        group: undefined as ConversationGroup | undefined, project: undefined as Project | undefined, session,
      })),
    ];
    const keyword = settingsQuery.trim().toLowerCase();
    const visibleTabs = keyword
      ? tabs.filter(([, label, terms]) => (label + " " + terms.join(" ")).toLowerCase().includes(keyword))
      : tabs;
    return (
      <section className="settings-page" style={{ "--settings-menu-width": settingsMenuWidth + "px" } as React.CSSProperties}>
        <nav className="settings-menu" aria-label="设置分类">
          <button type="button" className="settings-back" onClick={closeSettings}>
            <span aria-hidden="true">←</span>返回应用
          </button>
          <label className="lib-search settings-search">
            <span aria-hidden="true">⌕</span>
            <input
              type="text"
              value={settingsQuery}
              maxLength={100}
              placeholder="搜索设置"
              aria-label="搜索设置"
              onChange={(event) => setSettingsQuery(event.target.value)}
            />
            {settingsQuery && (
              <button type="button" aria-label="清除搜索" onClick={() => setSettingsQuery("")}>×</button>
            )}
          </label>
          {visibleTabs.map(([id, label]) => (
            <button
              type="button"
              key={id}
              className={settingsTab === id ? "on" : ""}
              onClick={() => {
                setSettingsTab(id);
                setSettingsQuery("");
                setError("");
                notify("");
              }}
            >
              <span>{label}</span>
              {id === "memory" && memory?.items.length ? (
                <small>{memory.items.length}</small>
              ) : null}
            </button>
          ))}
          {keyword && !visibleTabs.length && <p className="settings-search-empty">没有找到相关设置</p>}
        </nav>
        <div
          className="settings-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整设置菜单宽度"
          title="拖动调整宽度，双击恢复默认"
          tabIndex={0}
          onPointerDown={beginSettingsMenuResize}
          onDoubleClick={resetSettingsMenuWidth}
          onKeyDown={resizeSettingsMenuKey}
        />
        <div className="settings-main">
          {error && (
            <div className="settings-message">
              <InlineMessage tone="error">{error}</InlineMessage>
            </div>
          )}
          <div className="settings-content">
          {settingsTab === "general" && (
            <>
              <StartupSettingsPanel />
              <StoragePanel />
            </>
          )}
          {settingsTab === "connection" && (
            <SettingsSection
              title="模型连接"
              description="任务默认使用的模型与服务商。"
            >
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
                  <div className="settings-field">
                    <span className="settings-field-label">模型 API Key</span>
                    {modelConnection?.hasKey && !editingKey ? (
                      <div className="settings-key-status">
                        <span className="settings-key-dot" aria-hidden="true" />
                        <StatusText as="span" tone="info">已保存</StatusText>
                        {modelConnection.keyHint && (
                          <small>{modelConnection.keyHint}</small>
                        )}
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => setEditingKey(true)}
                          disabled={settingsBusy}
                        >
                          更换
                        </button>
                      </div>
                    ) : (
                      <>
                        <input
                          type="password"
                          autoComplete="off"
                          value={modelConnection?.apiKey ?? ""}
                          placeholder={
                            modelConnection?.hasKey
                              ? "输入新的 Key；留空保留已保存的 Key"
                              : "填写该服务商的 API Key"
                          }
                          onChange={(event) =>
                            updateConnection({ apiKey: event.target.value })
                          }
                        />
                        {modelConnection?.hasKey && (
                          <button
                            type="button"
                            className="settings-key-cancel"
                            onClick={() => {
                              updateConnection({ apiKey: "" });
                              setEditingKey(false);
                            }}
                            disabled={settingsBusy}
                          >
                            取消更换
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  <div className="settings-form-actions">
                    <button className="primary" disabled={settingsBusy}>
                      {settingsBusy ? "保存中…" : "保存连接"}
                    </button>
                  </div>
                </form>
              ) : (
                <EmptyState
                  compact
                  tone={settingsBusy ? "muted" : "error"}
                  action={!settingsBusy ? { label: "重试", onClick: () => void openSettings("connection") } : undefined}
                >
                  {settingsBusy ? "正在读取连接设置…" : "连接设置读取失败"}
                </EmptyState>
              )}
            </SettingsSection>
          )}
          {settingsTab === "memory" && (
            <>
            <SettingsSection title="长期记忆">
              <div className="memory-part">
                <div className="memory-part-head">
                  <span>手动添加</span>
                  {memory && <em>{memory.items.length} 条</em>}
                </div>
                <p className="memory-part-desc">手动添加的偏好会在相关任务中优先使用。</p>
              {memory ? (
                <>
                  <div className={"memory-compose" + (editingMemory ? " editing" : "")}>
                    <textarea
                      value={memoryText}
                      maxLength={200}
                      rows={3}
                      placeholder="如：交付物默认导出 Word"
                      onChange={(event) => setMemoryText(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          void addMemoryEntry();
                        }
                      }}
                    />
                    <div className="memory-compose-foot">
                      <span className="memory-compose-meta">
                        {editingMemory ? "正在编辑这条偏好" : "Enter 添加 · Shift + Enter 换行"} · {memoryText.length}/200
                      </span>
                      {editingMemory && <button type="button" className="quiet" disabled={settingsBusy} onClick={() => {
                        setEditingMemory(undefined);
                        setMemoryText("");
                      }}>取消</button>}
                      <button
                        type="button"
                        className="primary"
                        disabled={settingsBusy || !memoryText.trim()}
                        onClick={() => void addMemoryEntry()}
                      >
                        {editingMemory ? "保存偏好" : "添加偏好"}
                      </button>
                    </div>
                  </div>
                  {!!memory.items.length && (
                    <div className="memory-list">
                      {memory.items.map((item) => (
                        <div className={"memory-row" + (editingMemory === item.id ? " editing" : "")} key={item.id}>
                          <div>
                            <b>{item.text}</b>
                            <small>
                              <span className="memory-date">{item.createdAt}</span>
                              <span className="memory-tag">{item.source}</span>
                            </small>
                          </div>
                          {deletingMemory === item.id ? (
                            <div className="memory-row-confirm">
                              <span>删除这条偏好？</span>
                              <button type="button" className="quiet" disabled={settingsBusy}
                                onClick={() => setDeletingMemory("")}>取消</button>
                              <button type="button" className="quiet memory-danger" disabled={settingsBusy}
                                onClick={() => void removeMemoryEntry(item.id)}>确认删除</button>
                            </div>
                          ) : (
                            <div className="memory-row-actions">
                              <button type="button" className="quiet" disabled={settingsBusy}
                                onClick={() => {
                                  setDeletingMemory("");
                                  setEditingMemory(item.id);
                                  setMemoryText(item.text);
                                }}>编辑</button>
                              <button
                                type="button"
                                className="quiet"
                                disabled={settingsBusy}
                                onClick={() => setDeletingMemory(item.id)}
                              >
                                删除
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <p className="memory-empty">正在读取记忆…</p>
              )}
              </div>
              {memory && <LearnedMemoryView enabled={memory.enabled} switching={settingsBusy}
                onToggle={(enabled) => void toggleMemory(enabled)}
                projects={data.projects ?? []}
                account={JSON.stringify([connectorAccount?.endpoint, connectorAccount?.username])} />}
            </SettingsSection>
            </>
          )}
          {settingsTab === "archived" && (
            <SettingsSection title="已归档">
              {archivedItems.length ? archivedItems.map(item => (
                <SettingsRow
                  key={item.key}
                  icon={item.session ? undefined : <WorkspaceGlyph icon={item.icon} color={item.color} />}
                  title={item.name}
                  description={item.description}
                  control={<div className="archived-actions">
                    {item.project && <button type="button" className="quiet"
                      onClick={() => void act(() => api.projects.openProject(item.project!.id))}>打开目录</button>}
                    {item.session && <button type="button" className="quiet"
                      onClick={() => void act(() => api.projects.openTask(item.session!.id))}>打开目录</button>}
                    <button type="button"
                      onClick={() => void (item.group
                        ? restoreGroup(item.group)
                        : item.project ? restoreProject(item.project) : restoreTask(item.session!))}>恢复</button>
                    <button type="button" className="quiet danger"
                      onClick={() => item.group
                        ? setGroupDialog({ group: item.group })
                        : item.project
                          ? setWorkspaceDialog({ kind: "deleteWorkspace", project: item.project })
                          : setWorkspaceDialog({ kind: "deleteTask", task: item.session! })}>删除</button>
                  </div>}
                />
              )) : (
                <SettingsRow title="暂无已归档的内容" />
              )}
            </SettingsSection>
          )}
          {settingsTab === "security" && (
            <SecurityCenter key={JSON.stringify([connectorAccount?.endpoint, connectorAccount?.username])} />
          )}
          {settingsTab === "usage" && (
            <UsageView key={JSON.stringify([connectorAccount?.endpoint, connectorAccount?.username])} />
          )}
          {settingsTab === "about" && (
            <SettingsSection
              title="软件更新"
              description={
                "当前版本 v" +
                (update?.currentVersion ?? "—") +
                "。安装版支持自动更新，便携版需重新下载安装包。"
              }
            >
              <SettingsRow
                title="更新状态"
                description={updateLabel(update)}
                control={
                  <button type="button" onClick={openUpdate}>
                    打开更新
                  </button>
                }
              />
            </SettingsSection>
          )}
          </div>
        </div>
      </section>
    );
  }

  function inPageDraftPanel() {
    if (!inPageDraft) return null;
    const value = inPageDraft.draft;
    const skill = isSkillDraft(value.id);
    const latest = inPageDraft.runs.at(-1);
    const enabled = Boolean(value.enabledVersion && value.enabledRevision === value.revision);
    const running = Boolean(latest && isPendingTask(latest.status));
    const waiting = latest?.status === "waiting";
    const interaction = waiting && latest
      ? [...inPageDraft.events].reverse().find((event) =>
          event.run === latest.id && event.type.endsWith("options"))
      : undefined;
    const question = interaction ? draftOptions(interaction.text) : { question: "", options: [] };
    const stopped = Boolean(latest && ["cancelled", "interrupted", "failed"].includes(latest.status));
    const ready = Boolean(value.name.trim() && value.description.trim() && value.instructions.trim());
    const status = enabled
      ? (skill ? "已安装" : "已启用")
      : waiting ? "待选择" : running ? "生成中" : stopped ? "已停止" : ready ? "待确认" : "待补充";
    const message = latest ? draftReplyText(latest.liveText || latest.result, latest).trim() : "";
    const confirmationError = !enabled && confirmationErrorFor(value);
    return (
      <aside className="in-page-draft" aria-label={skill ? "技能草稿" : "专家草稿"}>
        <header>
          <b>{skill ? "技能草稿" : "专家草稿"}</b>
          <span className="draft-status">{status}</span>
          <button type="button" className="draft-close" onClick={() => setDraftPanelOpen(false)}>
            收起
          </button>
        </header>
        <div className="draft-body">
          <div className="draft-summary">
            <b>{value.name || (skill ? "未命名技能" : "未命名专家")}</b>
            {value.description && <p>{value.description}</p>}
          </div>
          {message && <div className="draft-message">{message.slice(-800)}</div>}
          {question.question && (
            <div className="draft-question">
              <p>{question.question}</p>
              {question.options.length > 0 && (
                <div className="draft-question-options">
                  {question.options.map((option) => (
                    <button key={option} type="button" disabled={panelBusy}
                      onClick={() => {
                        if (interaction && latest) void answerInPageDraft(latest.id, interaction.ref, option);
                      }}>
                      {option}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {value.instructions.trim() && (
            <div className="draft-instructions">{value.instructions}</div>
          )}
          {value.tools.length > 0 && (
            <div className="draft-tools-row">
              {value.tools.slice(0, 12).map((tool) => <span key={tool}>{tool}</span>)}
            </div>
          )}
        </div>
        <footer>
          {confirmationError && <InlineMessage tone="error">{confirmationError}</InlineMessage>}
          <div className="draft-actions">
            {running && latest ? (
              <button type="button" disabled={panelBusy} onClick={() => void act(() => api.cancel(latest.id))}>
                停止
              </button>
            ) : enabled ? (
              <span className="draft-done">{skill ? "已安装" : "已启用"}</span>
            ) : (
              <button type="button" className="primary" disabled={panelBusy || !ready}
                onClick={() => void enableInPageDraft()}>
                {skill ? "安装技能" : "启用专家"}
              </button>
            )}
            {!enabled && (
              <button type="button" disabled={panelBusy} onClick={() => void discardInPageDraft()}>
                放弃
              </button>
            )}
          </div>
          {!enabled && (
            <div className="draft-composer">
              <textarea
                rows={1}
                value={panelPrompt}
                placeholder="继续描述要求…"
                disabled={panelBusy}
                onChange={(event) => setPanelPrompt(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                  if (event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  void sendInPageDraft();
                }}
              />
              <button type="button" className="primary" disabled={panelBusy || !panelPrompt.trim()}
                onClick={() => void sendInPageDraft()}>
                发送
              </button>
            </div>
          )}
        </footer>
      </aside>
    );
  }

  function sessionView() {
    // 刚提交的新任务在 setView("session") 之后、状态快照追上之前，
    // sessionObj 会短暂缺失；这属于「启动中」，不能当成会话不存在。
    const starting = !sessionObj && !draft &&
      (Boolean(pendingTurn && !pendingTurn.session) ||
        (pendingSessionRef.current !== "" && pendingSessionRef.current === session));
    const draftOpen = Boolean(draft && !(draft.enabledVersion && draft.enabledRevision === draft.revision));
    const creating = !starting && (sessionObj?.agentId === "expert-builder" ||
      Boolean(draft && draft.hostSessionId === session && draftOpen));
    const currentDraft = draft && (creating || draft.hostSessionId === session) ? draft : null;
    const creatingSkill = Boolean(currentDraft && isSkillDraft(currentDraft.id));
    const enabled = Boolean(currentDraft?.enabledVersion && currentDraft.enabledRevision === currentDraft.revision);
    // 旧创建会话启用后只能看历史；宿主线程启用后要恢复普通输入。
    const historyOnly = creating && (!currentDraft || enabled) && sessionObj?.agentId === "expert-builder";
    const canConfirmDraft = currentDraft && !enabled && !active &&
      currentDraft.name.trim() && currentDraft.description.trim() && currentDraft.instructions.trim();
    const pendingTitle = pendingTurn && (starting || pendingSessionRef.current === session)
      ? pendingTurn.message : "";
    const taskTitle = pendingTitle || sessionObj?.title || currentDraft?.name || (creatingSkill ? "创建技能" : creating ? "创建专家" : "未命名会话");
    const turns = starting ? [] : threadRuns;
    const optimistic = pendingTurn &&
      (starting || pendingTurn.session === session || pendingSessionRef.current === session) &&
      !turns.some((run) => run.id === pendingTurn.runId) ? pendingTurn : null;
    if (!sessionObj && !currentDraft && !starting)
      return (
        <section className="session">
          <EmptyState>
            <b>会话不存在</b>
            <button type="button" className="primary" onClick={newTask}>
              新建任务
            </button>
          </EmptyState>
        </section>
      );
    // 启用确认卡属于创建那一轮回复的内容，作为回复尾部渲染，复制/时间落在卡片之后。
    function draftConfirmation() {
      if (!canConfirmDraft || !currentDraft) return undefined;
      return <div className="task-confirmation-row">
        <DraftConfirmation
          key={currentDraft.id + ":" + currentDraft.revision}
          name={currentDraft.name}
          skill={creatingSkill}
          actions={[...(currentDraft.actions ?? []), ...currentDraft.skills.flatMap((skill) => skill.actions ?? [])]}
          wordTemplate={currentDraft.wordTemplate}
          wordTemplates={currentDraft.resources.filter(item => item.kind === "docx" && item.size > 0).map(item => item.name)}
          chooseWordTemplate={name => void chooseDraftWordTemplate(name)}
          busy={createPending}
          error={confirmationErrorFor(currentDraft)}
          confirm={() => void enableDraft()}
          defer={() => sessionInput.current?.focus()}
        />
      </div>;
    }
    return (
      <section className={"session conversation" + (inPageDraft && draftPanelOpen ? " with-draft-panel" : "")}>
        <div className="session-bar">
          <b title={taskTitle}>{taskTitle}</b>
        </div>
        <div className="history-wrap">
        <section className="history" ref={history} onScroll={e => {
          const box = e.currentTarget;
          const nearEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 48;
          followLatest.current = nearEnd;
          setReadingHistory(!nearEnd);
        }}>
          {!turns.length && !creating && !optimistic && (
            <div className="intro">
              <h1>开始第一次工作</h1>
              <p>描述任务，Steplume 会按本轮专家和能力执行。</p>
            </div>
          )}
          {turns.map((run, index) => (
            <div className="turn" key={run.id} data-run-id={run.id}>
              {!eventsByRun.get(run.id)?.some(event => event.type === "run.continued" && turns.some(item => item.id === event.ref)) &&
                <PromptBubble text={run.prompt} at={eventsByRun.get(run.id)?.find(event => event.at)?.at}
                  copied={copiedMessage === run.id} onCopy={() => copyMessage(run.id, run.prompt)} />}
              {!!run.attachments?.length && (
                <AttachmentCards
                  items={run.attachments.map((item) => ({ key: item.id, ...item, state: "ready" as const }))}
                  runId={run.id}
                  onPreview={(item) => { if (item.id) setMediaPreview({ attachmentId: item.id, runId: run.id }); }}
                  onSave={(item) => saveAttachment(item, run.id)}
                  loadThumb={api.taskMediaSource}
                />
              )}
              {(run.trial || creating || run.session !== session) && <label>
                {run.trial
                  ? "试运行 · 草稿 r" + run.draftRevision + " · "
                  : run.session !== session
                    ? "创建助手 · "
                    : sessionObj?.agentId
                      ? expertName(caps, sessionObj.agentId) + " · "
                      : ""}
                {states[run.status]}
              </label>}
              <TaskTurn run={run} events={eventsByRun.get(run.id) ?? []} drafts={answers.current} openMedia={setMediaPreview}
                referenceArtifact={!run.trial && !active && !pending && !creating && !historyOnly && !workspaceHistory && !sessionObj?.scheduled ? (id, title, at) => {
                  if (!sessionObj) return;
                  setPicker(null);
                  taskReferenceDraft.choose({ kind: "artifact", id, title, at, runId: run.id, sessionId: sessionObj.id,
                    taskTitle: sessionObj.title, projectName: sessionProject?.name });
                  sessionInput.current?.focus();
                } : undefined}
                openArtifactPreview={(id, title) => setArtifactPreview({ id, title })}
                openScheduleDraft={openConversationSchedule}
                openSchedulePlan={(id, projectId) => openSchedules(projectId || "", id)}
                revise={active || run.trial || historyOnly || workspaceHistory || enabled || followPrompt.trim() ? undefined : () => {
                  setFollowPrompt(run.prompt);
                  setComposerVersion((value) => value + 1);
                  sessionInput.current?.focus();
                }}
                answer={api.answer} errorText={friendlyError} openLink={url => void act(() => api.openReplyLink(url))} artifactStates={data.artifactStates} fileAction={(id,action)=>void act(()=>api.projects.artifact(id,action))} exportReport={id => void act(() => api.exportReport(id))}
                 answerTrialFiles={api.answerTrialFiles}
                 retryTrial={run.trial && currentDraft && !enabled && !workspaceHistory &&
                   run.draftId === currentDraft.id && run.draftRevision === currentDraft.revision ? async (supplement, pickWorkspace) => {
                     const next = await api.retryTrial(run.id, supplement, pickWorkspace);
                     if (next) await refresh();
                     return Boolean(next);
                   } : undefined}
                pendingById={pendingById}
                resumePending={async (id, supplement) => {
                  await api.resumePending(id, supplement);
                  await refresh();
                }}
                retryBatch={async (id) => {
                  await api.retryBatchApproval(id);
                  await refresh();
                }}
                copyText={copyMessage}
                copiedKey={copiedMessage}
                replyAt={eventsByRun.get(run.id)?.filter(event => event.at).at(-1)?.at}
                tail={eventsByRun.get(run.id)?.some(event => event.type === "connector.creation-requested")
                  ? <button type="button" className="draft-action"
                      onClick={() => setLocalConnectorDraft({ seed: connectorDraftFromMessage(run.prompt) })}>
                    打开连接器草稿
                  </button> : index === turns.length - 1 ? draftConfirmation() : undefined} />
            </div>
          ))}
          {inPageRequests.filter((item) => item.session === session).map((item) => (
            <div className="turn in-page-request" key={item.id}>
              <div className="prompt">{item.message}</div>
              <div className="in-page-request-card">
                <span>{isSkillDraft(item.draftId) ? "技能草稿已创建" : "专家草稿已创建"}</span>
                <button type="button" onClick={() => void reopenInPageDraft(item.draftId, item.session)}>
                  查看草稿
                </button>
              </div>
            </div>
          ))}
          {optimistic && <div className="turn" data-pending-turn>
            <PromptBubble text={optimistic.message}
              copied={copiedMessage === "pending"} onCopy={() => copyMessage("pending", optimistic.message)} />
            {!!optimistic.attachments?.length && (
              <AttachmentCards items={optimistic.attachments} />
            )}
            <StatusText tone="muted" className="task-starting">{intentPending ? "正在判断这条消息的去向…" : "正在启动…"}</StatusText>
          </div>}
          {!turns.length && draftConfirmation()}
        </section>
        <ConversationOutline turns={turns} container={history} />
        </div>
        <footer className="conversation-footer">
          {inPageDraft && (
            <div className="draft-bar">
              <span>{isSkillDraft(inPageDraft.draft.id) ? "技能草稿" : "专家草稿"} · {inPageDraft.draft.name || "未命名"}</span>
              <button type="button" onClick={() => setDraftPanelOpen((open) => !open)}>
                {draftPanelOpen ? "收起" : "展开"}
              </button>
            </div>
          )}
          {readingHistory && <button className="task-jump" onClick={() => {
            const first = sessionPending[0];
            if (first) {
              // 只在点击时定位，保留用户当前的滚动位置。
              locateInteraction(first.run, first.id);
              return;
            }
            const box = history.current;
            const waiting = box?.querySelector<HTMLElement>('[data-awaiting="true"]');
            if (waiting) { waiting.scrollIntoView({ block: "center" }); waiting.focus({ preventScroll: true }); }
            else if (box) {
              followLatest.current = true;
              setReadingHistory(false);
              box.scrollTop = box.scrollHeight;
            }
          }}>{sessionPending.length ? "有待处理事项 · 前往" : "回到最新进度 ↓"}</button>}
          {error && <InlineMessage tone="error">{error}</InlineMessage>}
          {!!lastRun?.plazaDocuments?.length && (
            <div className="base-chip-row" aria-label="上一轮引用的知识广场资料">
              {lastRun.plazaDocuments.map((item) => (
                <span key={item.id} title={item.version}>{item.title} · {item.name} · {item.version.slice(0, 8)}</span>
              ))}
            </div>
          )}
          {workspaceHistory && <div className="workspace-history-note">
            <StatusText as="span" tone="info">{workspaceHistory}</StatusText>
            {active && <button type="button" disabled={active.status === "cancelling"}
              onClick={() => void act(() => api.cancel(active.id))}>
              {active.status === "queued" ? "取消排队" : "停止任务"}
            </button>}
          </div>}
          {!workspaceHistory && !historyOnly && currentDraft && !enabled && (
            <div className="draft-action-bar">
              <button type="button" className="draft-action" disabled={Boolean(active) || createPending}
                onClick={() => void addDraftResource()}>
                <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
                  strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9.3 2H4.6A1.6 1.6 0 0 0 3 3.6v8.8A1.6 1.6 0 0 0 4.6 14h6.8a1.6 1.6 0 0 0 1.6-1.6V5.5Z" />
                  <path d="M9.3 2v3.5H13" />
                  <path d="M8 8.2v3.6M6.2 10h3.6" />
                </svg>
                <span>添加模板或样例</span>
              </button>
              {currentDraft.resources.map((resource) => (
                <button type="button" key={resource.name} className="draft-action on"
                  disabled={Boolean(active) || createPending}
                  aria-label={"移除 " + resource.name} title={"移除 " + resource.name}
                  onClick={() => void removeDraftResource(resource.name)}>
                  <span className="draft-action-name">{resource.name}</span>
                  <span aria-hidden="true">×</span>
                </button>
              ))}
              {currentDraft.instructions.trim() && (
                <button type="button" className="draft-action" disabled={Boolean(active) || createPending}
                  onClick={() => void startTrial()}>
                  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
                    strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5.2 3.4v9.2L12.6 8Z" />
                  </svg>
                  <span>试运行</span>
                </button>
              )}
              <button type="button" className="draft-action" disabled={createPending}
                onClick={() => void discardExpertCreation()}>
                <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
                  strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M2.6 4.1h10.8" />
                  <path d="M6.2 4.1V2.9c0-.5.4-.9.9-.9h1.8c.5 0 .9.4.9.9v1.2" />
                  <path d="m4.1 4.1.55 8.4c.05.72.65 1.3 1.37 1.3h4.06c.72 0 1.32-.58 1.37-1.3l.55-8.4" />
                  <path d="M6.6 6.6v4.3M9.4 6.6v4.3" />
                </svg>
                <span>放弃本次创建</span>
              </button>
            </div>
          )}
          {!workspaceHistory && !historyOnly && taskComposer(true, {
            creating,
            locked: Boolean(creating && (!currentDraft || enabled)),
          })}
        </footer>
        {pickerContent()}
        {inPageDraft && draftPanelOpen && inPageDraftPanel()}
      </section>
    );
  }
  function updateBody() {
    if (!update) return <StatusText tone="muted">正在读取更新状态…</StatusText>;
    switch (update.phase) {
      case "disabled":
        return <StatusText tone="info">{update.reason || "此安装包未配置更新源。"}</StatusText>;
      case "idle":
        return <StatusText tone="info">点击“检查更新”获取最新版本。</StatusText>;
      case "checking":
        return <StatusText tone="info">正在检查更新…</StatusText>;
      case "up-to-date":
        return <StatusText tone="info">已是最新版本。</StatusText>;
      case "available":
      case "downloading": {
        const progress = update.progress ?? 0;
        return (
          <>
            <StatusText tone="info">正在后台下载 v{update.version ?? ""}，可以继续使用。</StatusText>
            <div className="meter"><span style={{ width: progress + "%" }} /></div>
            <p className="muted">{progress}%{speedText(update.bytesPerSecond)}</p>
          </>
        );
      }
      case "verifying":
        return <StatusText tone="info">下载完成，正在校验安装包…</StatusText>;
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
        return <StatusText tone="info">已安排更新，当前任务结束后会自动重启并安装。</StatusText>;
      case "installing":
        return <StatusText tone="info">正在安装更新，应用即将自动重启。</StatusText>;
      case "error":
        return (
          <>
            <InlineMessage tone="error">
              {friendlyError(update.error, "更新失败，请稍后重试。")}
            </InlineMessage>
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
      if (anyActive)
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
      <header className="app-titlebar" aria-label="Steplume" />
      <div
        className={"app-body" + (sidebarCollapsed ? " sidebar-collapsed" : "") + (view === "settings" ? " settings-mode" : "") + (artifactPreview && (view === "home" || view === "session") ? " with-artifact-preview" : "")}
        style={{ "--sidebar-width": sidebarWidth + "px", ...(previewWidth ? { "--artifact-preview-width": previewWidth + "px" } : {}) } as React.CSSProperties}
      >
      <aside className="shell-sidebar" id="app-sidebar">
        <div className="sidebar-head">
          <div className="sidebar-brand" aria-label="Steplume">
            <img
              className="sidebar-brand-logo"
              src="brand.png"
              alt=""
              draggable={false}
            />
            <strong>Steplume</strong>
          </div>
          <div className="sidebar-head-actions">
          <button
            type="button"
            className={"pending-nav-head" + (pendingOpen ? " on" : "")}
            aria-label={pendingWaiting.length ? "待处理 · " + pendingWaiting.length + " 项" : "待处理"}
            aria-haspopup="dialog"
            aria-expanded={pendingOpen}
            title={pendingWaiting.length ? "待处理 · " + pendingWaiting.length + " 项" : "待处理"}
            onClick={(event) => {
              if (pendingOpen) { setPendingOpen(false); return; }
              const rect = event.currentTarget.getBoundingClientRect();
              const sidebar = document.getElementById("app-sidebar")?.getBoundingClientRect();
              setPendingAnchor({
                left: Math.max(12, Math.min((sidebar?.right ?? rect.right) + 8, window.innerWidth - 348)),
                top: Math.max(56, Math.min(rect.top, window.innerHeight - 420)),
              });
              setPendingOpen(true);
            }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3.5a6 6 0 0 1 6 6v3.2l1.6 2.8a.7.7 0 0 1-.6 1H5a.7.7 0 0 1-.6-1L6 12.7V9.5a6 6 0 0 1 6-6Z" />
              <path d="M9.5 20a2.6 2.6 0 0 0 5 0" />
            </svg>
            {pendingWaiting.length > 0 && <span className="nav-count" aria-hidden="true">
              {pendingWaiting.length > 99 ? "99+" : pendingWaiting.length}
            </span>}
          </button>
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
          </div>
        </div>
        <nav className="primary-nav" aria-label="主导航">
          <button
            type="button"
            className={view === "home" && mode === "ask" ? "on" : ""}
            onClick={newChat}
            data-label="新建聊天"
            aria-label="新建聊天"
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
                <path d="M20 11.8c0 3.52-3.58 6.38-8 6.38-1.02 0-2-.15-2.9-.43L4 20l1.28-3.2A5.92 5.92 0 0 1 4 11.8c0-3.52 3.58-6.38 8-6.38s8 2.86 8 6.38Z" />
              </svg>
            </span>
            <span className="nav-label">新建聊天</span>
          </button>
          <button
            type="button"
            className={view === "home" && mode === "do" ? "on" : ""}
            onClick={newTaskDo}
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
          <button className={view === "schedule" ? "on" : ""}
            type="button" data-label="定时工作" aria-label="定时工作" onClick={() => openSchedules()}>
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
          <button type="button" className={view === "library" ? "on" : ""} aria-label="资料库"
            data-label="资料库" onClick={() => { setView("library"); setPicker(null); setDetail(null); }}>
            <span className="nav-icon" aria-hidden="true"><LibraryGlyph /></span>
            <span className="nav-label">资料库</span>
          </button>
          <button type="button" className={view === "plaza" ? "on" : ""} aria-label="知识广场"
            data-label="知识广场" onClick={() => openPlaza()}>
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
        <div className="sidebar-history">
          <GroupTree groups={conversationGroups} projects={data.projects ?? []} sessions={normalSessions}
            open={groupsTree.groupsOpen}
            compact={sidebarCollapsed}
            expandedGroups={groupsTree.expandedGroupIds}
            expandedProjects={workspaceTree.expandedWorkspaceIds}
            activeId={view === "session" ? session : undefined}
            busySessions={new Set(taskStatuses.keys())}
            taskStatuses={new Map([...taskStatuses].map(([id, status]) => [id, states[status]]))}
            taskIndicators={taskIndicators}
            toggle={toggleGroupsSection}
            toggleGroup={toggleGroup}
            toggleProject={(id) => {
              const current = workspaceTreeRef.current;
              changeWorkspaceTree({ ...current, expandedWorkspaceIds: current.expandedWorkspaceIds.includes(id)
                ? current.expandedWorkspaceIds.filter(value => value !== id)
                : [id, ...current.expandedWorkspaceIds].slice(0, 200) });
              remember(workspace, session);
            }}
            create={() => setWorkspaceDialog({ kind: "editor" })}
            compose={composeInGroup}
            editGroup={group => setWorkspaceDialog({ kind: "editor", group })}
            pinGroup={group => void toggleGroupPin(group)}
            archiveGroup={group => void archiveGroup(group)}
            openDefaultFolder={() => void act(() => api.projects.openDefault())}
            pinProject={project => void pinProject(project)}
            removeGroup={group => setGroupDialog({ group })}
            select={item => selectSession(item)}
            pinTask={task => void toggleTaskPin(task)}
            renameTask={task => setWorkspaceDialog({ kind: "renameTask", task })}
            archiveTask={task => void archiveTask(task)}
            deleteTask={task => setWorkspaceDialog({ kind: "deleteTask", task })}
            openProject={(id) => void act(() => api.projects.openProject(id))}
            openTaskFolder={(id) => void act(() => api.projects.openTask(id))}
            openSchedules={openSchedules}
            startTask={startWorkspaceTask}
            editProject={project => setWorkspaceDialog({ kind: "editor", project })}
            archiveProject={project => setWorkspaceDialog({ kind: "archiveWorkspace", project })}
            removeProject={project => setWorkspaceDialog({ kind: "deleteWorkspace", project })}
            manageTask={(task, action) => setWorkspaceDialog({ kind: action === "rename" ? "renameTask" : "deleteTask", task })}
          />
          <div className="recent-head sidebar-group-title">最近</div>
          <nav className="recent-list" aria-label="最近">
            {[...pinnedRecentSessions, ...activeRecentSessions, ...idleRecentSessions.slice(0, recentShown)].map((item) => {
              const indicator = taskIndicators.get(item.id);
              return <SessionRow key={item.id} task={item}
                selected={session === item.id && view === "session"} indicator={indicator}
                updatedAt={latestTaskAt.get(item.id) ?? item.updatedAt} relativeTime
                onSelect={() => selectSession(item)}
                onPin={() => void toggleTaskPin(item)}
                onRename={() => setWorkspaceDialog({ kind: "renameTask", task: item })}
                onOpenFolder={() => void act(() => api.projects.openTask(item.id))}
                onArchive={() => void archiveTask(item)}
                onDelete={() => setWorkspaceDialog({ kind: "deleteTask", task: item })} />;
            })}
            {idleRecentSessions.length > recentShown && (
              <button type="button" className="recent-more" aria-label="查看更多最近会话"
                onClick={() => setRecentShown(value => value + 12)}>
                <span>查看更多</span>
                <span className="recent-more-count">{idleRecentSessions.length - recentShown}</span>
              </button>
            )}
          </nav>
        </div>
        <button
          className={"update-entry " + (update?.phase ?? "")}
          onClick={openUpdate}
          title="软件更新"
        >
          <span className="dot" />
          <span className="update-label">{updateLabel(update)}</span>
        </button>
        <div className="account-area">
        <button
          type="button"
          className={"account-card" + (accountOpen ? " on" : "")}
          aria-expanded={accountOpen}
          aria-haspopup="menu"
          onClick={() => setAccountOpen((value) => !value)}
        >
          <span className="account-avatar" aria-hidden="true">
            {account.username.slice(0, 1)}
          </span>
          <span className="account-text">
            <b>{account.username}</b>
            <small>个人工作台</small>
          </span>
        </button>
        {accountOpen && (
          <>
            <div
              className="account-backdrop"
              onClick={() => setAccountOpen(false)}
            />
            <div className="account-pop" role="menu" aria-label="用户菜单">
              <button type="button" role="menuitem" className="account-pop-item" onClick={() => void leaveAccount(true)}>
                切换账号
              </button>
              <button type="button" role="menuitem" className="account-pop-item" onClick={() => void leaveAccount()}>
                退出登录
              </button>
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
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={darkMode}
                className="account-pop-item"
                onClick={toggleDarkMode}
              >
                <span className="account-pop-label">
                  {darkMode ? (
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <circle cx="12" cy="12" r="4.2" />
                      <path d="M12 2.6v2.2M12 19.2v2.2M4.4 12H2.2M21.8 12h-2.2M6.3 6.3 4.8 4.8M19.2 19.2l-1.5-1.5M17.7 6.3l1.5-1.5M4.8 19.2l1.5-1.5" />
                    </svg>
                  ) : (
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a6.6 6.6 0 0 0 11 11z" />
                    </svg>
                  )}
                  {darkMode ? "浅色模式" : "深色模式"}
                </span>
                <span
                  className={"account-pop-switch" + (darkMode ? " on" : "")}
                  aria-hidden="true"
                >
                  <span className="account-pop-switch-dot" />
                </span>
              </button>
            </div>
          </>
        )}
        </div>
        {!sidebarCollapsed && (
          <div
            className="sidebar-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整侧栏宽度"
            title="拖动调整宽度，双击恢复默认"
            tabIndex={0}
            onPointerDown={beginSidebarResize}
            onDoubleClick={resetSidebarWidth}
            onKeyDown={resizeSidebarKey}
          />
        )}
      </aside>
      <article
        className={
          "shell-content" +
          (view === "home" && !pendingTurn ? " entry-content" : "")
        }
      >
        {view === "directory" && error && (
          <InlineMessage tone="error" className="global-error">{error}</InlineMessage>
        )}
        {(view === "home" || view === "session") && (
          view === "session" || pendingTurn && !pendingTurn.session ? sessionView() : home()
        )}
        {view === "collab" && <CollabPage
          key={connectorAccount ? connectorAccount.endpoint + ":" + connectorAccount.username : "signed-out"}
          account={connectorAccount} api={api.collab} onLogin={() => void api.desktopAuthRestore()}
          openLibraryPicker={openLibraryPicker}
          openLink={url => void act(() => api.openReplyLink(url))} />}
        {view === "plaza" && <PlazaPage key={connectorAccount ? connectorAccount.endpoint + ":" + connectorAccount.username : "public"}
          account={connectorAccount} onLogin={() => void api.desktopAuthRestore()} onQuote={quoteFromPlaza} />}
        {view === "library" && (
          <LibraryView
            accountKey={connectorAccount ? connectorAccount.endpoint + ":" + connectorAccount.username : ""}
            signedIn={Boolean(connectorAccount)}
            onLogin={() => void api.desktopAuthRestore()}
            onOpenTask={openResultSession}
          />
        )}
        {conversationSchedule && <ScheduleEditor key={conversationSchedule.id} seed={conversationSchedule.draft}
          title="确认定时计划" recognitionNotes={conversationSchedule.notes} defaults={conversationSchedule.defaults}
          catalog={caps ?? undefined} projects={data.projects} workspaces={data.workspaces} connectorPlugins={connectorPlugins}
          close={() => setConversationSchedule(undefined)} save={async draft => {
            await api.confirmConversationSchedule(conversationSchedule.id, draft);
            setConversationSchedule(undefined);
            await refresh();
            notify("计划已创建");
          }} />}
        {view === "schedule" && <SchedulePage key={scheduleProject + ":" + schedulePlan} projectId={scheduleProject} initialPlanId={schedulePlan} state={data} catalog={caps ?? undefined} connectorPlugins={connectorPlugins}
          openSession={(id) => void act(() => openResultSession(id))} />}
        {view === "directory" &&
          (caps ? (
            <CapabilityDirectory
              catalog={caps}
              tab={directoryTab}
              onTabChange={setDirectoryTab}
              detail={detail}
              onDetail={setDetail}
              onRealHire={hireReal}
              market={market}
              marketDetail={marketDetail}
              marketHasMore={marketHasMore}
              marketMoreBusy={marketMore}
              onMarketQuery={(next) => void loadMarket({ ...next, page: 1 })}
              onMarketMore={() =>
                void loadMarket({ page: marketParams.current.page + 1, append: true })
              }
              skillMarket={skillMarket}
              skillMarketStatus={skillMarketStatus}
              skillMarketDisabled={skillMarketConfig?.disabled ?? []}
              skillMarketBusy={skillMarketBusy}
              skillMarketError={skillMarketError}
              skillMarketHasMore={skillMarketHasMore}
              skillMarketMoreBusy={skillMarketMore}
              onSkillMarketQuery={(next) => void loadSkillMarket({ ...next, page: 1 })}
              onSkillMarketMore={() =>
                void loadSkillMarket({ page: skillMarketParams.current.page + 1, append: true })
              }
              connectorSignedIn={Boolean(connectorAccount)}
              connectorPlugins={connectorPlugins}
              connectorMarket={connectorMarket}
              connectorMarketDetail={connectorMarketDetail}
              connectorMarketConfig={connectorMarketConfig}
              connectorMarketBusy={connectorMarketBusy}
              connectorMarketError={connectorMarketError}
              connectorOAuthBusy={connectorOAuthBusy}
              connectorMarketHasMore={connectorMarketHasMore}
              connectorMarketMoreBusy={connectorMarketMore}
              onConnectorMarketQuery={(next) => void loadConnectorMarket({ ...next, page: 1 })}
              onConnectorMarketMore={() =>
                void loadConnectorMarket({ page: connectorMarketParams.current.page + 1, append: true })
              }
              onConnectorDetail={(slug) => void openConnectorDetail(slug)}
              onConnectorInstall={installConnectorPlugin}
              onConnectorUninstall={uninstallConnectorPlugin}
              onConnectorEnable={toggleConnectorPluginEnabled}
              onConnectorConnect={(slug, authType) => void connectConnectorPlugin(slug, authType)}
              onConnectorDisconnect={(slug) => void disconnectConnectorPlugin(slug)}
              onSkillMarketInstall={installSkillMarket}
              onSkillMarketUninstall={uninstallSkillMarket}
              marketBusy={marketBusy}
              marketError={marketError}
              onMarketRetry={() => void loadMarket({ page: 1 })}
              onMarketInstall={installMarket}
              onMarketUpdate={updateMarket}
              onMarketUninstall={uninstallMarket}
              onMarketDetail={openMarketDetail}
              onMarketShareInstall={installMarketShare}
              onMarketShare={shareMarketExpert}
              onMarketPublish={publishExpert}
              onUseExpert={useRealExpert}
              onUseSkill={useSkill}
              onOpenDraft={(id) => void openDraft(id)}
              errorText={friendlyError}
              onCreate={createIntent}
              onCreateConnector={() => setLocalConnectorDraft({ seed: connectorDraftFromMessage("") })}
              onSkillPackage={skillPackage}
            />
          ) : (
            <EmptyState><b>正在读取能力目录…</b></EmptyState>
          ))}
        {view === "settings" && settingsView()}
      </article>
      {artifactPreview && (view === "home" || view === "session") &&
        <ArtifactPreview key={artifactPreview.id} id={artifactPreview.id} title={artifactPreview.title} dark={darkMode}
          width={previewWidth} onResize={setPreviewWidth}
          close={() => setArtifactPreview(undefined)} />}
      </div>
      {pendingOpen && pendingAnchor && <>
        <div className="pending-backdrop" onClick={() => setPendingOpen(false)} />
        <section className="pending-pop" role="dialog" aria-label="待处理事项"
          style={{ left: pendingAnchor.left, top: pendingAnchor.top }}>
          <header className="pending-pop-head">
            <b>待处理事项</b>
            <span>{pendingWaiting.length ? pendingWaiting.length + " 项等待处理" : "没有等待回复的事项"}</span>
          </header>
          {pendingItems.length === 0
            ? <p className="pending-empty">任务需要审批、补充信息或人工操作时，会在这里和系统通知中出现。</p>
            : <ul className="pending-list">
              {[...pendingWaiting, ...pendingItems.filter(item => item.state !== "waiting")].map(item =>
                <li key={item.id}>
                  <button type="button" className="pending-row" onClick={() => gotoPending(item)}>
                    <span className="pending-row-main">
                      <strong>{item.title}</strong>
                      <small>{pendingKindLabels[item.kind]} · 等待 {pendingElapsed(item)}</small>
                    </span>
                    <span className={"pending-row-state " + item.state}>{pendingStateLabel(item)}</span>
                  </button>
                </li>)}
            </ul>}
          <footer className="pending-pop-foot">
            <button type="button" onClick={() => setPendingOpen(false)}>关闭</button>
          </footer>
        </section>
      </>}
      {pendingNotice && <div className="pending-notice" role="status" aria-live="polite">
        <span className="pending-notice-main">
          <strong>{pendingNotice.title}</strong>
          <small>{pendingKindLabels[pendingNotice.kind]}需要确认</small>
        </span>
        <button type="button" className="primary" onClick={() => {
          const item = pendingById.get(pendingNotice.id);
          setPendingNotice(null);
          if (item) gotoPending(item);
          else void revealInteraction(pendingNotice.session, pendingNotice.run, pendingNotice.id);
        }}>前往</button>
        <button type="button" className="pending-notice-close" aria-label="关闭提示"
          onClick={() => setPendingNotice(null)}>×</button>
      </div>}
      {localConnectorDraft && <LocalConnectorDialog
        seed={localConnectorDraft.seed}
        check={api.checkLocalConnector}
        discard={api.discardLocalConnectorCheck}
        close={() => setLocalConnectorDraft(undefined)}
        save={async (id, tools) => {
          const saved = await api.saveLocalConnector(id, tools);
          setConnectorPlugins(saved.plugins);
          if (localConnectorDraft.message && scopeRef.current.session === (localConnectorDraft.session ?? "")) {
            const clearOriginal: (message: string) => string = message =>
              message.trim() === localConnectorDraft.message ? "" : message;
            if (localConnectorDraft.session) setFollowPrompt(clearOriginal(followPrompt));
            else setPrompt(clearOriginal);
            setComposerVersion(value => value + 1);
          }
          const name = saved.plugins.find(item => item.slug === saved.slug)?.displayName;
          notify(name ? "已保存本地连接器「" + name + "」，现在可在任务中选用。" : "已保存本地连接器。");
        }}
      />}
      {connectorApiKeyTarget && (
        <ConnectorApiKeyDialog
          name={connectorApiKeyTarget.displayName}
          close={() => setConnectorApiKeyTarget(null)}
          errorText={friendlyError}
          save={async (key) => {
            await api.connectorApiKey(connectorApiKeyTarget.slug, key);
            setConnectorPlugins(await api.connectorPlugins());
            notify("连接器已连接");
          }}
        />
      )}
      {workspaceDialog?.kind === "editor" && <WorkspaceEditor key={workspaceDialog.project?.id ?? workspaceDialog.group?.id ?? "new"}
        project={workspaceDialog.project} group={workspaceDialog.group}
        close={() => setWorkspaceDialog(undefined)} save={async (details, token, folderTokens, removedFolderIds) => {
          if (workspaceDialog.group) {
            const groupId = workspaceDialog.group.id;
            if (token) {
              // 编辑时补选本地文件夹：转为关联目录的分组，组内会话一并迁入。
              const project = await api.projects.fromGroup(groupId, details, token, folderTokens);
              const current = groupsTreeRef.current;
              changeGroupsTree({ ...current, expandedGroupIds: current.expandedGroupIds.filter(value => value !== groupId) });
              expandWorkspace(project.id);
              if (newGroupId === groupId) chooseOwnership({ kind: "project", id: project.id });
            } else {
              await api.groups.update(groupId, details);
            }
            setWorkspaceDialog(undefined);
            remember(workspace, session);
            await refresh();
            return;
          }
          // 未选择源文件夹时创建普通分组，选择后创建关联本地目录的分组。
          if (!workspaceDialog.project && !token) {
            const group = await api.groups.create(details.name, { icon: details.icon, color: details.color });
            revealGroup(group.id);
            if (workspaceDialog.select) chooseOwnership({ kind: "group", id: group.id });
            setWorkspaceDialog(undefined);
            remember(workspace, session);
            await refresh();
            return;
          }
          const project = await api.projects.save(details, token, workspaceDialog.project?.id, folderTokens);
          // 编辑时移除的资料目录单独撤销授权。
          for (const folderId of removedFolderIds ?? []) await api.projects.change(project.id, "removeFolder", folderId);
          if (!workspaceDialog.project) {
            expandWorkspace(project.id);
            if (workspaceDialog.select) chooseOwnership({ kind: "project", id: project.id });
            remember(workspace, session);
          }
          setWorkspaceDialog(undefined);
          await refresh();
        }} />}
      {(workspaceDialog?.kind === "archiveWorkspace" || workspaceDialog?.kind === "deleteWorkspace") && <WorkspaceActionDialog
        title={workspaceDialog.kind === "archiveWorkspace" ? "归档分组" : "删除分组"}
        label={workspaceDialog.kind === "archiveWorkspace" ? "归档" : "删除"}
        description={workspaceDialog.kind === "archiveWorkspace"
          ? `归档「${workspaceDialog.project.name}」后不会显示在侧栏，可在「设置 → 已归档」中查看和恢复。归档期间无法在该分组执行任务，关联定时工作将暂停；历史任务、源文件和已保存成果会保留。`
          : `将从分组列表移除「${workspaceDialog.project.name}」，保留历史任务、源文件和已保存成果，暂停关联定时工作。`}
        close={() => setWorkspaceDialog(undefined)} action={async () => {
          const id = workspaceDialog.project.id;
          if (workspaceDialog.kind === "archiveWorkspace") {
            await api.projects.change(id, "archive");
            const current = workspaceTreeRef.current;
            changeWorkspaceTree({ ...current, expandedWorkspaceIds: current.expandedWorkspaceIds.filter(value => value !== id) });
            if (newProject === id) chooseOwnership({ kind: "none" });
            notify("已归档，可在「设置 → 已归档」中查看和恢复");
          } else {
            await api.projects.change(id, "remove");
            if (newProject === id) chooseOwnership({ kind: "none" });
            const current = workspaceTreeRef.current;
            changeWorkspaceTree({ ...current, expandedWorkspaceIds: current.expandedWorkspaceIds.filter(value => value !== id) });
          }
          remember(workspace, session);
          setWorkspaceDialog(undefined);
          await refresh();
        }} />}
      {workspaceDialog && "task" in workspaceDialog && <WorkspaceActionDialog
        title={workspaceDialog.kind === "renameTask" ? "重命名任务" : "删除任务"}
        label={workspaceDialog.kind === "renameTask" ? "保存" : "删除"}
        initialName={workspaceDialog.kind === "renameTask" ? workspaceDialog.task.title : undefined}
        description={workspaceDialog.kind === "deleteTask" ? `将删除「${workspaceDialog.task.title || "未命名任务"}」及其执行记录，源文件和已保存成果会保留在原位置。` : undefined}
        close={() => setWorkspaceDialog(undefined)} action={async name => {
          const task = workspaceDialog.task;
          if (workspaceDialog.kind === "renameTask") await api.projects.renameTask(task.id, name);
          else {
            await api.projects.deleteTask(task.id);
            if (session === task.id) newTask();
          }
          setWorkspaceDialog(undefined);
          await refresh();
        }} />}
      {discardConfirm && <WorkspaceActionDialog
        title="放弃本次创建？"
        label="放弃创建"
        danger
        description={discardConfirm.skill
          ? "正在进行的创建或试运行会停止，尚未安装的技能配置和随附资源将被删除。"
          : "正在进行的创建或试运行会停止，尚未启用的专家配置和随附资源将被删除。"}
        close={() => {
          discardConfirm.resolve(false);
          setDiscardConfirm(null);
        }}
        action={async () => {
          discardConfirm.resolve(true);
          setDiscardConfirm(null);
        }}
      />}
      {skillUninstallConfirm && <WorkspaceActionDialog
        title="卸载技能"
        label="卸载"
        description={<>
          <p>卸载会删除这个技能的本地技能包、版本和资源；你的源技能文件不会被修改。</p>
          {skillUninstallConfirm.affected.length ? (
            <div>
              <p>以下专家或定时计划引用了这个技能，卸载后相关任务可能无法运行：</p>
              <ul>{skillUninstallConfirm.affected.map((name) => <li key={name}>{name}</li>)}</ul>
            </div>
          ) : (
            <p className="muted">当前没有专家或定时计划引用它。</p>
          )}
          <p className="muted">此操作无法撤销。</p>
        </>}
        close={() => {
          skillUninstallConfirm.resolve(false);
          setSkillUninstallConfirm(null);
        }}
        action={async () => {
          skillUninstallConfirm.resolve(true);
          setSkillUninstallConfirm(null);
        }}
      />}
      {groupDialog && <WorkspaceActionDialog
        key={groupDialog.group.id}
        title="删除分组"
        label="删除"
        description={groupDeleteCount
          ? `组内 ${groupDeleteCount} 条记录将回到「最近」，聊天、任务和成果会保留。`
          : "该分组目前为空。"}
        close={() => setGroupDialog(undefined)} action={async () => {
          await api.groups.remove(groupDialog.group.id);
          if (newGroupId === groupDialog.group.id) chooseOwnership({ kind: "none" });
          const current = groupsTreeRef.current;
          changeGroupsTree({ ...current, expandedGroupIds: current.expandedGroupIds.filter(value => value !== groupDialog.group.id) });
          setGroupDialog(undefined);
          remember(workspace, session);
          await refresh();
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
            {updateError && <InlineMessage tone="error">{updateError}</InlineMessage>}
            {update?.phase === "ready" && anyActive && (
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
      {libraryPick && (
        <div
          className="overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setLibraryPick(null);
          }}
        >
          <section className="library-picker-panel" role="dialog" aria-label="从资料库选择">
            <LibraryView
              mode="picker"
              accountKey={connectorAccount ? connectorAccount.endpoint + ":" + connectorAccount.username : ""}
              signedIn={Boolean(connectorAccount)}
              onClose={() => setLibraryPick(null)}
              onPick={(files) => {
                const pick = libraryPick;
                setLibraryPick(null);
                pick?.(files);
              }}
            />
          </section>
        </div>
      )}
      {fullAccessAsk && <FullAccessDialog readOnly={fullAccessAsk.readOnly}
        close={() => { pendingFullFollow.current = false; setFullAccessAsk(undefined); }} confirm={() => void confirmFullAccess()} />}
      {mediaPreview && <TaskMediaPreview request={mediaPreview} load={api.taskMediaSource}
        close={() => setMediaPreview(undefined)} />}
    </main>
  );
}

function FullAccessDialog(props: { readOnly: boolean; close: () => void; confirm: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current; if (dialog && !dialog.open) dialog.showModal(); }, []);
  return <dialog ref={ref} className="full-access-dialog" aria-label="完全访问授权"
    onCancel={(event) => { event.preventDefault(); props.close(); }}
    onClick={(event) => { if (event.target === event.currentTarget) props.close(); }}>
    <div className="full-access-inner">
      <header className="full-access-head">
        <span className="full-access-mark" aria-hidden="true">!</span>
        <div><h2>{props.readOnly ? "允许直接读取本地资料？" : "允许完全访问？"}</h2>
          <p>{props.readOnly ? "本会话可直接读取你在消息中指定的文件和文件夹。" : "本会话可在当前设备上直接执行高权限操作。"}</p></div>
      </header>
      {!props.readOnly && <>
      <ul className="full-access-scope">
        <li><b>文件和文件夹</b><span>查看、新建、更新、上传或移除设备上的文件与文件夹</span></li>
        <li><b>终端命令</b><span>执行终端命令、安装依赖，并调整必要的系统配置</span></li>
        <li><b>互联网和已连接的应用</b><span>打开网页、传输数据，并调用本轮选用的连接器或连接应用</span></li>
      </ul>
      <p className="full-access-risk">直接终端命令只保留调用记录。目录规则、站点规则和文件备份适用于受控工具及受限终端的写回。</p>
      </>}
      <div className="full-access-actions">
        <button type="button" onClick={props.close}>取消</button>
        <button type="button" className="full-access-confirm" onClick={props.confirm}>{props.readOnly ? "允许直接读取" : "允许完全访问"}</button>
      </div>
    </div>
  </dialog>;
}

void api.waitForStartup().then(() => {
  createRoot(document.getElementById("root")!).render(
    <FeedbackProvider>
      <DesktopLoginGate api={api} app={account => <App key={account.endpoint + ":" + account.username} account={account} />} />
    </FeedbackProvider>,
  );
}).catch((error) => {
  console.error("工作台启动失败", error);
  const status = document.getElementById("startup-status");
  if (status) status.textContent = "工作台启动失败，请重新打开应用。";
});
