import type { PlazaApi, PlazaSource } from "./plaza";
import type { CollabApi } from "./collab";
import type { LibraryApi } from "./library";
import type { ScheduleDraft, ScheduleOptions, ScheduleRecognition, ScheduleRun, ScheduleRunQuery, ScheduleView } from "./schedule";
import type { TaskReference, TaskReferenceChoices, TaskReferenceQuery, TaskReferenceSource } from "./task-references";
import type { TaskAttachment } from "./attachments";
import type { PendingItem } from "./pending";

export type { PendingItem, PendingKind, PendingRecovery, PendingState } from "./pending";
export {
  approvalWaitMs,
  isPendingRecoverable,
  isPendingWaiting,
  pendingKindLabels,
  questionWaitMs,
} from "./pending";

export type TaskMode = "ask" | "do";
export type ApprovalMode = "always" | "auto" | "full";
export const defaultApprovalMode: ApprovalMode = "always";
export const approvalModeLabels: Record<ApprovalMode, string> = {
  always: "每次询问",
  auto: "自动审批",
  full: "完全访问",
};
export function isApprovalMode(value: unknown): value is ApprovalMode {
  return value === "always" || value === "auto" || value === "full";
}
export const defaultTaskConcurrency = 4;
export const isPendingTask = (status: string) =>
  ["queued", "preparing", "running", "waiting", "cancelling"].includes(status);
export type WorkspaceKind = "files" | "ask";
export interface Workspace {
  id: string;
  root: string;
  kind: WorkspaceKind;
}
export interface AgentSummary {
  id: string;
  name: string;
  tools: string[];
}
export interface ConversationGroup {
  id: string;
  name: string;
  createdAt: number;
  pinnedAt?: number;
  /** 归档时间，归档后从分组列表移到「已归档」。 */
  archivedAt?: number;
  /** 分组图标与颜色，未设置时按默认文件夹样式展示。 */
  icon?: import("./projects").ProjectIcon;
  color?: import("./projects").ProjectColor;
}
export interface Session {
  execution?: "team";
  projectId?: string;
  groupId?: string;
  /** 在「最近」中置顶的时间。 */
  pinnedAt?: number;
  /** 归档时间，归档后从「最近」移到「设置 → 已归档」。 */
  archivedAt?: number;
  agentId: string;
  id: string;
  workspace: string;
  title: string;
  expertVersion?: string;
  /** 创建会话挂载的宿主会话；有此字段的子会话不在侧栏单独出现。 */
  hostSessionId?: string;
  hostDraftId?: string;
  trial?: boolean;
  scheduled?: boolean;
  updatedAt?: number;
}
export interface Run {
  approvalMode?: ApprovalMode;
  id: string;
  session: string;
  prompt: string;
  status: string;
  result: string;
  liveText?: string;
  mode: TaskMode;
  skills?: string[];
  connectors?: string[];
  plazaDocuments?: PlazaSource[];
  taskReference?: TaskReferenceSource;
  expertVersion?: string;
  expertKind?: "builtin" | "custom";
  skillVersions?: Record<string, string>;
  skillNames?: Record<string, string>;
  draftId?: string;
  draftRevision?: number;
  trial?: boolean;
  unread?: boolean;
  /** 本轮用户消息附带的附件；字节保存在主进程的副本里。 */
  attachments?: TaskAttachment[];
}
export interface Entry {
  at?: number | null;
  callId?: string | null;
  detail?: string | null;
  seq: number;
  run: string;
  type: string;
  text: string;
  ref: string;
}
export type TaskLiveTextCommit = Entry & { type: "message.delta" | "message.progress" };
export interface TaskLiveTextUpdate {
  session: string;
  runId: string;
  text: string;
  committed?: TaskLiveTextCommit;
  /** 当前流式尝试的步次，用于忽略迟到的旧步通知。 */
  turn?: number;
  step?: number;
}
/** 用量统计：单位为 token。 */
export interface UsageTotals {
  calls: number;
  unknownCalls: number;
  incompleteCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
}
export const usageSources = ["task", "expert", "skill", "scheduled", "trial", "creation", "team", "subagent", "compaction", "memory", "intent", "schedule-recognition", "security-review"] as const;
export type UsageSource = typeof usageSources[number];
export const usageOutcomes = ["completed", "failed", "interrupted", "unknown"] as const;
export type UsageOutcome = typeof usageOutcomes[number];
export interface UsageByModel extends UsageTotals {
  provider: string;
  model: string;
}
export interface UsageEntry {
  seq: number;
  run: string;
  session: string;
  at: number;
  provider: string;
  model: string;
  title: string;
  source: UsageSource;
  outcome: UsageOutcome;
  measured: boolean;
  breakdown: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
}
export interface UsagePage {
  items: UsageEntry[];
  next: number | null;
  total: number;
}
export interface UsageQuery {
  provider?: string;
  model?: string;
  source?: UsageSource;
  outcome?: UsageOutcome;
  from?: number;
  until?: number;
  /** 固定总览、分页和导出共用的记录上界。 */
  through?: number;
  before?: number;
  limit?: number;
}
export interface UsageSummary {
  through: number;
  totals: UsageTotals;
  byModel: UsageByModel[];
  byDay: Array<{ day: string; calls: number; totalTokens: number }>;
  bySource: Array<{ source: UsageSource; calls: number; totalTokens: number }>;
  bySession: Array<{ session: string; title: string; calls: number; totalTokens: number }>;
  models: Array<{ provider: string; model: string }>;
}
export interface Snapshot {
  artifactStates?: Record<string,{state: "saved" | "failed" | "pending" | "review" | "trial" | "unsaved"; message: string; name?: string; title?: string; format?: string}>;
  projects?: import('./projects').Project[];
  /** 当前账号可见、仍可从侧栏找到的待处理事项（等待中、超时、执行已中断）。 */
  pending?: PendingItem[];
  groups: ConversationGroup[];
  workspaces: Workspace[];
  sessions: Session[];
  runs: Run[];
  events: Entry[];
}
export interface ConnectorToolBinding {
  name: string;
  host?: string;
  connectorSlug: string;
  connectorName?: string;
  toolName: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  requiresApproval?: boolean;
}
export interface ConnectorRunSelection {
  slug: string;
  version?: string;
  tools?: string[];
}
export interface MaterialPick {
  id: string;
  name: string;
  size: number;
}
export interface MaterialGrant {
  id: string;
  name: string;
  path: string;
}
export interface Start {
  approvalMode?: ApprovalMode;
  /** 聊天模式中仅用于正文点名的本地资料。 */
  localReadApprovalMode?: ApprovalMode;
  execution?: "team";
  collabProjectFileIds?: string[];
  projectId?: string;
  groupId?: string;
  agentId?: string;
  expertId?: string;
  connectorTools?: ConnectorToolBinding[];
  connectorStatus?: string;
  connectorSelections?: ConnectorRunSelection[];
  expertVersion?: string;
  expertKind?: "builtin" | "custom";
  skillVersions?: Record<string, string>;
  skillNames?: Record<string, string>;
  trial?: boolean;
  mode?: TaskMode;
  skills?: string[];
  connectors?: string[];
  plazaRefs?: string[];
  requestId: string;
  workspace?: string;
  fileAccess?: boolean;
  session?: string;
  prompt: string;
  bases: string[];
  builderDraftId?: string;
  trialDraftId?: string;
  trialSkillDraftId?: string;
  draftRevision?: number;
  fileRefs?: string[];
  taskReference?: TaskReference;
  materialFiles?: MaterialGrant[];
  /** 已导入的通用附件 ID，由主进程绑定到本轮任务。 */
  attachments?: string[];
  /** 用户点击发送的时间，用于计算任务总耗时（与 requestId 关联）。 */
  clickedAt?: number;
  /** 意图识别得到的本轮交付方式；缺失或 auto 时由正式执行模型结合上下文判断。 */
  delivery?: DeliveryIntent;
}
export interface ExpertMarketAccess {
  bundle: string;
  resource_id: string;
  access_kind: string;
  allowed: boolean;
  reason: string;
  expires_at?: string;
  checked_at?: string;
}
export interface ExpertMarketVersion {
  semver: string;
  sha256: string;
  fingerprint: string;
  size: number;
  file_count: number;
  prompt_chars: number;
  changelog: string;
  published_at?: string;
  permissions: {
    tools: string[];
    connectors: string[];
    limits: { timeoutSeconds?: number; maxToolCalls?: number };
  };
  skills: Array<{ id: string; name: string }>;
}
export interface ExpertMarketItem {
  id: number;
  bundle: string;
  display_name: string;
  profession: string;
  description: string;
  category: string;
  tags: string[];
  resource_id: string;
  visibility: string;
  status: string;
  access_kind: string;
  latest_version: string;
  version_count: number;
  install_count: number;
  publisher_name: string;
  source?: string;
  source_school_code?: string;
  source_school_name?: string;
  created_at?: string;
  updated_at?: string;
}
export interface ExpertMarketDetail extends ExpertMarketItem {
  versions: ExpertMarketVersion[];
  access: ExpertMarketAccess;
}
export interface ExpertMarketList {
  items: ExpertMarketItem[];
  total: number;
  page: number;
  page_size: number;
  categories?: string[];
}
export interface ExpertMarketRecommendation extends ExpertMarketItem {
  reason: string;
  scenario: string;
}
export interface ExpertShareCode {
  code: string;
  bundle: string;
  version: string;
  expires_at?: string;
  max_uses?: number | null;
  link: string;
}
export interface ExpertShareResolve {
  code: string;
  item: ExpertMarketItem;
  version: ExpertMarketVersion;
  access: ExpertMarketAccess;
}
export interface ExpertMarketUpdateState {
  id: string;
  bundle: string;
  current: string;
  latest: string;
  available: boolean;
}
export interface SkillMarketItemInfo {
  id: number;
  slug: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  latest_version: string;
  install_count: number;
  publisher_name: string;
  source?: string;
  source_school_code?: string;
  source_school_name?: string;
  status: string;
  updated_at?: string;
}
export interface SkillMarketVersionInfo {
  semver: string;
  sha256: string;
  fingerprint: string;
  size: number;
  file_count: number;
  prompt_chars: number;
  changelog: string;
  published_at?: string;
  allowed_tools: string[];
}
export interface SkillMarketDetailInfo extends SkillMarketItemInfo {
  versions: SkillMarketVersionInfo[];
}
export interface SkillMarketListInfo {
  items: SkillMarketItemInfo[];
  total: number;
  page: number;
  page_size: number;
}
export interface ConnectorPluginInfo {
  source?: "local" | "market";
  slug: string;
  name: string;
  version: string;
  enabled: boolean;
  installedAt: number;
  displayName: string;
  description: string;
  category: string;
  authType: "none" | "api-key" | "oauth";
  mcpUrl: string;
  scheduledTools?: string[];
  status: string;
  unavailableReason?: string;
}
export interface ConnectorDraftInput {
  displayName: string;
  description: string;
  mcpUrl: string;
  authType: "none" | "api-key";
  apiKeyHeader: string;
}
export interface ConnectorDraftCheck {
  id: string;
  tools: Array<{ name: string; title?: string; description: string }>;
}
export interface ConnectorMarketItemInfo {
  id: number;
  slug: string;
  name: string;
  display_name: string;
  description: string;
  category: string;
  tags: string[];
  visibility: string;
  status: string;
  latest_version: string;
  install_count: number;
  publisher_name: string;
  source?: string;
  source_school_code?: string;
  source_school_name?: string;
  updated_at?: string;
}
export interface ConnectorMarketVersionInfo {
  semver: string;
  sha256: string;
  fingerprint: string;
  size: number;
  file_count: number;
  mcp_url: string;
  auth: Record<string, unknown>;
  changelog: string;
  published_at?: string;
}
export interface ConnectorMarketDetailInfo extends ConnectorMarketItemInfo {
  versions: ConnectorMarketVersionInfo[];
}
export interface ConnectorMarketListInfo {
  items: ConnectorMarketItemInfo[];
  total: number;
  page: number;
  page_size: number;
}
export interface ConnectorMarketConfigInfo {
  disabled: string[];
  approval_rules: Record<string, unknown>;
}
export interface ConnectorOAuthAttemptInfo {
  status: "pending" | "completed" | "failed" | "expired" | "cancelled";
  access_token?: string;
  expires_at?: number;
  account?: string;
  scopes?: string[];
}
export interface SkillMarketConfigInfo {
  catalog: { max_description: number; max_total: number };
  disabled: string[];
  approval_rules: Record<string, unknown>;
}
export interface ExpertInfo {
  id: string;
  name: string;
  domain: string;
  description: string;
  version: string;
  kind: "builtin" | "custom" | "market";
  enabledVersion?: string;
  marketplace?: string;
  bundle?: string;
  installed?: boolean;
  updateAvailable?: boolean;
  unavailableReason?: string;
  skills: string[];
  packageSkills: { id: string; name: string; version: string; tools: string[] }[];
  skillRefs?: Array<SkillReference & { name: string }>;
  connectors: string[];
  samples: string[];
  input: string;
  output: string;
  acceptance: string;
  tools: string[];
  hired: boolean;
}
export const skillActionLanguages = ["javascript", "powershell"] as const;
export type SkillActionLanguage = (typeof skillActionLanguages)[number];
export const defaultSkillActionLanguage: SkillActionLanguage = "javascript";
export const skillActionLanguageLabels: Record<SkillActionLanguage, string> = {
  javascript: "JavaScript", powershell: "PowerShell",
};

export interface SkillAction {
  language?: SkillActionLanguage;
  id: string;
  description: string;
  input: string;
  output: string;
  script: string;
  cases: { input: unknown; expected: unknown }[];
}

export function skillActionLanguage(action: Pick<SkillAction, "language">): SkillActionLanguage {
  return action.language ?? "powershell";
}

export interface ExpertDraftSkill {
  id: string;
  name: string;
  version: string;
  instructions: string;
  tools: string[];
  actions?: SkillAction[];
  resources?: ExpertResource[];
  /** 随包技能自己的目录，运行时读取该技能资源/模板用。 */
  dir?: string;
}
export interface ExpertResource {
  name: string;
  path: string;
  size: number;
  kind: "docx" | "text";
  required: boolean;
}
export interface SkillReference {
  id: string;
  version: string;
  loading: "required" | "on-demand";
}
export interface ExpertDraft {
  id: string;
  generation?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  baseVersion?: string;
  enabledVersion?: string;
  enabledRevision?: number;
  sessionId?: string;
  /** 用户发起创建的那条可见会话；创建对话内联显示在这里。 */
  hostSessionId?: string;
  name: string;
  description: string;
  category?: string;
  instructions: string;
  samples: string[];
  input: string;
  output: string;
  acceptance: string;
  tools: string[];
  connectors: string[];
  limits: { timeoutSeconds: number; maxToolCalls: number };
  skills: ExpertDraftSkill[];
  resources: ExpertResource[];
  /** 文件名表示必须使用该 Word 模板，null 表示用户明确选择默认排版。 */
  wordTemplate?: string | null;
  actions?: SkillAction[];
  skillRefs?: SkillReference[];
}
export interface ExpertDraftPatch {
  name?: string;
  description?: string;
  category?: string;
  instructions?: string;
  samples?: string[];
  input?: string;
  output?: string;
  acceptance?: string;
  wordTemplate?: string | null;
  tools?: string[];
  connectors?: string[];
  limits?: { timeoutSeconds?: number; maxToolCalls?: number };
  skillRefs?: SkillReference[];
  actions?: SkillAction[];
  skills?: {
    id: string;
    name: string;
    version?: string;
    instructions: string;
    tools?: string[];
    actions?: SkillAction[];
  }[];
}
export interface ExpertDraftSummary {
  id: string;
  name: string;
  description: string;
  revision: number;
  updatedAt: string;
  baseVersion?: string;
  enabledVersion?: string;
  sessionId?: string;
}
/** 每条自由输入的统一意图判断结果；入口类型不参与判断。 */
export type CapabilityIntentAction =
  | "normal"
  | "create"
  | "continue"
  | "trial"
  | "enable"
  | "clarify";
export type CapabilityIntentKind = "expert" | "skill" | "connector";
export type DeliveryMode = "chat" | "document" | "specialized" | "edit" | "auto";
export type DeliveryFormat = "md" | "docx" | "pdf" | "xlsx" | "csv" | "pptx";
export interface DeliveryIntent {
  mode: DeliveryMode;
  formats?: DeliveryFormat[];
  explicitFormat?: boolean;
  useTemplate?: boolean;
}
export interface CapabilityIntent {
  action: CapabilityIntentAction;
  kind?: CapabilityIntentKind;
  confidence: number;
  question?: string;
  connectorName?: string;
  connectorPurpose?: string;
  delivery?: DeliveryIntent;
}
export type CapabilityClarificationRequest = Pick<Start, "requestId" | "prompt" | "mode" | "workspace" | "session" | "groupId" | "projectId"> & {
  question?: string;
};
export interface CapabilityIntentDraft {
  id: string;
  kind: "expert" | "skill";
  name: string;
  description: string;
  instructions: string;
  enabled: boolean;
}
export interface SkillInfo {
  id: string;
  name: string;
  category: string;
  description: string;
  tools: string[];
  applicableTo: string[];
  connectors?: string[];
  installed: boolean;
  disabled?: boolean;
  unavailableReason?: string;
  source?: "user" | "expert" | "market" | "project" | "bundled";
  packageId?: string;
  version?: string;
  versions?: string[];
  input?: string;
  output?: string;
  samples?: string[];
}
export interface ConnectorInfo {
  id: string;
  name: string;
  system: string;
  description: string;
  scope: string;
  kind: "enterprise" | "web" | "oauth";
  status?: "disconnected" | "connected" | "reauthorize" | "revoking" | "revoke_failed" | "unavailable";
  account?: string | null;
  bindingId?: string | null;
  lastActivity?: number | null;
  unavailableReason?: string | null;
  revokeError?: string | null;
  tools?: string[];
  bound: boolean;
  available: boolean;
}
export interface ConnectorAccount {
  endpoint: string;
  username: string;
}
export interface DesktopAuthState {
  status: "checking" | "opening" | "signed-out" | "waiting" | "exchanging" | "signed-in";
  account?: ConnectorAccount;
  message?: string;
  schoolName?: string;
  schoolHost?: string;
  configError?: string;
  canRecheck?: boolean;
}
export interface CapabilityCatalog {
  experts: ExpertInfo[];
  skills: SkillInfo[];
  connectors: ConnectorInfo[];
}
export interface ProviderSettings {
  apiKey: string;
  baseURL: string;
  contextWindow?: number;
  maxTokens?: number;
  hasKey?: boolean;
  keyHint?: string;
}
export interface Settings {
  provider?: string;
  model: string;
  /** 可选的轻量意图分类模型；留空沿用当前模型。 */
  intentModel?: string;
  apiKey: string;
  baseURL?: string;
  providers?: Record<string, ProviderSettings>;
  enterprise: string;
  token: string;
}
export interface MemoryEntry {
  id: string;
  text: string;
  createdAt: string;
  source: string;
}
export interface MemoryState {
  enabled: boolean;
  items: MemoryEntry[];
}

export interface LearnedMemoryState {
  status: "off" | "starting" | "ready" | "unavailable" | "model";
  items: MemoryEntry[];
  total?: number;
  page?: number;
  pageSize?: number;
  persona?: string;
  scenes?: Array<{ path: string; summary?: string }>;
}
export interface Base {
  id: string;
  name: string;
}
export type UpdatePhase =
  | "disabled"
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "verifying"
  | "ready"
  | "scheduled"
  | "installing"
  | "error";
export type UpdateSignature = "verified" | "unsigned" | "unknown";
export type UpdateMode = "now" | "after-task";
export interface UpdateState {
  phase: UpdatePhase;
  currentVersion: string;
  version?: string;
  notes?: string;
  progress?: number;
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
  checkedAt?: number;
  error?: string;
  reason?: string;
  signature?: UpdateSignature;
}
export interface UiSelection {
  workspace: string;
  session: string;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  workspaceTreeOpen?: boolean;
  expandedWorkspaceIds?: string[];
  groupsOpen?: boolean;
  expandedGroupIds?: string[];
}
export interface GroupApi {
  create(name: string, appearance?: { icon?: import("./projects").ProjectIcon; color?: string }): Promise<ConversationGroup>;
  rename(id: string, name: string): Promise<ConversationGroup>;
  update(id: string, details: { name: string; icon?: import("./projects").ProjectIcon; color?: string }): Promise<ConversationGroup>;
  pin(id: string, pinned: boolean): Promise<void>;
  archive(id: string, archived: boolean): Promise<void>;
  remove(id: string): Promise<void>;
  move(session: string, groupId?: string): Promise<void>;
}
export interface StartupSettings {
  enabled: boolean;
  supported: boolean;
}
export type MarkdownExportFormat = "docx" | "pdf";
export interface MarkdownExportResult {
  status: "success" | "cancelled" | "failed";
  fileName?: string;
  message?: string;
}
export interface Api {
  collab: CollabApi;
  groups: GroupApi;
  projects: import('./projects').ProjectApi;
  library: LibraryApi;
  /** 同步 Windows 标题栏（最小化/最大化/关闭）的底色与图标色，随深浅色主题切换。 */
  setWindowTheme?(theme: "dark" | "light"): Promise<void>;
  /** 主窗口标题栏左上角菜单：在按钮位置弹出系统编辑/帮助菜单。 */
  showTitlebarMenu?(menu: "edit" | "help" | "about", position: { x: number; y: number }): Promise<void>;
  onWindowMenuAction?(fn: (action: "check-update") => void): () => void;
  /** 直接读取任务产物的字节（用于右侧预览，不依赖磁盘文件）。 */
  artifactBytes?(id: string): Promise<{ name: string; buffer: Uint8Array }>;
  /** 将已登记的 Markdown 产物本地导出为 Word 或 PDF 副本，不新增任务产物。 */
  exportMarkdownArtifact(artifactId: string, format: MarkdownExportFormat): Promise<MarkdownExportResult>;
  agents(): Promise<AgentSummary[]>;
  waitForStartup(): Promise<void>;
  /** 统一判断这条自由输入该走普通任务、创建、继续草稿、试运行还是启用。 */
  classifyCapabilityIntent(input: {
    message: string;
    session?: string;
    draftId?: string;
    requestId?: string;
    clickedAt?: number;
  }): Promise<CapabilityIntent>;
  cancelCapabilityIntent(requestId: string): Promise<void>;
  onTaskLiveText(fn: (update: TaskLiveTextUpdate) => void): () => void;
  clarifyCapabilityCreation(input: CapabilityClarificationRequest): Promise<{ runId: string; sessionId: string }>;
  state(cursor?: { session: string; draftId?: string; after: number }): Promise<Snapshot>;
  workspace(): Promise<string | undefined>;
  pickScheduleFiles(): Promise<Array<{ name: string; path: string }>>;
  pickMaterialFiles(): Promise<MaterialPick[]>;
  /** 粘贴/选择文件后走通用附件入口：快照复制到应用目录，返回每个文件的结果。 */
  attachFiles(paths: string[]): Promise<import("./attachments").AttachmentImportResult[]>;
  /** 浏览器没有给出文件项时，由主进程读取剪贴板里的 CF_HDROP。 */
  attachFromClipboard(): Promise<import("./attachments").AttachmentImportResult[]>;
  /** 「＋ 添加文件」与粘贴共用：打开系统选择框并导入附件。 */
  pickAttachments(): Promise<import("./attachments").AttachmentImportResult[]>;
  /** 浏览器只给了字节、没有磁盘路径时，按块传回主进程。 */
  attachmentUploadBegin(input: { name: string; size: number; mime?: string }): Promise<{ id: string; chunkSize: number }>;
  attachmentUploadChunk(id: string, offset: number, bytes: Uint8Array): Promise<void>;
  attachmentUploadFinish(id: string): Promise<import("./attachments").TaskAttachment>;
  attachmentUploadAbort(id: string): Promise<void>;
  removeAttachment(id: string): Promise<void>;
  /** 从已保存的副本另存；历史上的附件需要带 runId 做权限校验。 */
  saveAttachment(id: string, runId?: string): Promise<boolean>;
  /** 浏览器 File 对应的本地路径；拿不到时返回空串，改走分块传输。 */
  filePathOf(file: File): string;
  taskMediaSource(request: import("./media").MediaPreviewRequest): Promise<import("./media").MediaPreviewSource>;
  /** 系统麦克风授权状态；听写前用它区分「系统拒绝」和「没有设备」。 */
  dictationStatus(): Promise<import("./dictation").DictationEnvironment>;
  /** 用户在输入框点了麦克风：主窗口只在这次点击后的短时间内放行音频采集。 */
  dictationArm(): Promise<import("./dictation").DictationEnvironment>;
  /** 把录好的音频交给主进程，经 Steplume 登录会话提交转写，只换回纯文本。 */
  dictationTranscribe(request: import("./dictation").DictationRequest): Promise<import("./dictation").DictationResult>;
  /** 取消正在转写的录音；迟到的结果不会写回草稿。 */
  dictationCancel(id: string): Promise<void>;
  start(input: Start): Promise<string>;
  requestFullAccess(session?: string, purpose?: "local-read"): Promise<string | null>;
  revokeFullAccess(token: string): Promise<void>;
  fileProtectionList(query?: string): Promise<import("./file-protection").FileOverwriteEntry[]>;
  restoreProtectedFile(id: string): Promise<boolean>;
  exportProtectedFile(id: string): Promise<boolean>;
  securityRules(): Promise<import("./security").SecurityRules>;
  securityToolOptions(): Promise<import("./security").SecurityToolOption[]>;
  saveSecurityRules(value: import("./security").SecurityRuleInput): Promise<import("./security").SecurityRules>;
  securityAudit(query?: string): Promise<import("./security").SecurityAuditEntry[]>;
  securityAuditPage(query: import("./security").SecurityAuditQuery): Promise<import("./security").SecurityAuditPage>;
  exportSecurityAudit(query: import("./security").SecurityAuditQuery): Promise<boolean>;
  submitTask(input: Start, fullAccessToken?: string): Promise<{ runId: string; sessionId: string }>;
  taskReferences(query: TaskReferenceQuery): Promise<TaskReferenceChoices>;
  taskConcurrency(): Promise<number>;
  setTaskConcurrency(value: number): Promise<number>;
  cancel(id: string): Promise<void>;
  answer(run: string, id: string, value: string): Promise<void>;
  answerTrialFiles(run: string, id: string, note: string): Promise<boolean>;
  retryTrial(run: string, supplement: string, pickWorkspace?: boolean): Promise<{ runId: string } | undefined>;
  /** 超时或中断的追问、选择：在原会话发起新一轮，带上原问题、补充与已完成步骤。 */
  resumePending(id: string, supplement: string): Promise<{ runId: string }>;
  /** 超时的批量文件审批：从原批次重新校验并生成新预览，再次确认后执行。 */
  retryBatchApproval(id: string): Promise<{ runId: string }>;
  /** 定位网页人工操作时，把已打开的网页操作窗口恢复到前台。 */
  revealWebPrompt(): Promise<boolean>;
  settings(): Promise<Settings>;
  configure(values: Settings): Promise<void>;
  usageSummary(query?: UsageQuery): Promise<UsageSummary>;
  usagePage(query?: UsageQuery): Promise<UsagePage>;
  usageExport(query?: UsageQuery, format?: "csv" | "jsonl"): Promise<boolean>;
  clearUsage(): Promise<number>;
  memory(): Promise<MemoryState>;
  setMemoryEnabled(enabled: boolean): Promise<MemoryState>;
  addMemory(text: string): Promise<MemoryState>;
  editMemory(id: string, text: string): Promise<MemoryState>;
  removeMemory(id: string): Promise<MemoryState>;
  learnedMemory(projectId?: string, page?: number): Promise<LearnedMemoryState>;
  learnedMemorySources(projectId?: string): Promise<MemoryEntry[]>;
  editLearnedMemory(projectId: string | undefined, id: string, text: string): Promise<void>;
  removeLearnedMemory(projectId: string | undefined, id: string): Promise<void>;
  clearLearnedMemory(): Promise<void>;
  exportReport(id: string): Promise<void>;
  openReplyLink(url: string): Promise<void>;
  capabilities(): Promise<CapabilityCatalog>;
  plaza: PlazaApi;
  schedules(query?: ScheduleRunQuery): Promise<ScheduleView>;
  schedulePlanRuns(id: string, limit?: number): Promise<{ runs: ScheduleRun[]; total: number }>;
  scheduleRun(id: string): Promise<ScheduleRun>;
  recognizeSchedule(description: string, projectId?: string): Promise<ScheduleRecognition>;
  conversationSchedule(id: string): Promise<ScheduleRecognition & { planId?: string }>;
  confirmConversationSchedule(id: string, draft: ScheduleDraft): Promise<string>;
  saveSchedule(input: ScheduleDraft, id?: string, revision?: number, paused?: boolean): Promise<string>;
  pauseSchedule(id: string, paused: boolean): Promise<void>;
  endSchedule(id: string): Promise<void>;
  removeSchedule(id: string, discard: boolean): Promise<void>;
  runSchedule(id: string): Promise<string>;
  retrySchedule(id: string): Promise<string>;
  reviewSchedule(id: string, approve: boolean): Promise<void>;
  readScheduleRun(id: string): Promise<void>;
  scheduleDefaults(value: ScheduleOptions): Promise<void>;
  saveScheduleTemplate(id: string): Promise<void>;
  exportScheduleLog(query?: ScheduleRunQuery): Promise<boolean>;
  connectorAccount(): Promise<ConnectorAccount | null>;
  desktopAuthState(): Promise<DesktopAuthState>;
  desktopAuthStart(): Promise<void>;
  desktopAuthCancel(): Promise<void>;
  desktopAuthRestore(): Promise<void>;
  desktopAuthLogout(): Promise<void>;
  desktopAuthReloadConfig(): Promise<DesktopAuthState>;
  onDesktopAuthChanged(fn: (state: DesktopAuthState) => void): () => void;
  connectorPlugins(): Promise<ConnectorPluginInfo[]>;
  connectorMarket(params?: {
    q?: string;
    category?: string;
    sort?: string;
    page?: number;
    page_size?: number;
  }): Promise<ConnectorMarketListInfo>;
  connectorMarketDetail(slug: string): Promise<ConnectorMarketDetailInfo>;
  connectorMarketConfig(): Promise<ConnectorMarketConfigInfo>;
  connectorMarketInstall(slug: string, version?: string): Promise<ConnectorPluginInfo[]>;
  checkLocalConnector(input: ConnectorDraftInput, apiKey?: string): Promise<ConnectorDraftCheck>;
  saveLocalConnector(checkId: string, allowedTools: string[]): Promise<{ slug: string; plugins: ConnectorPluginInfo[] }>;
  discardLocalConnectorCheck(checkId: string): Promise<void>;
  connectorMarketUninstall(slug: string): Promise<ConnectorPluginInfo[]>;
  connectorMarketEnable(slug: string, enabled: boolean): Promise<ConnectorPluginInfo[]>;
  connectorOAuthStart(slug: string): Promise<{ id: string; url: string }>;
  connectorOAuthAttempt(slug: string, id: string): Promise<ConnectorOAuthAttemptInfo>;
  connectorOAuthDisconnect(slug: string): Promise<void>;
  connectorApiKey(slug: string, key: string): Promise<void>;
  setExpertHired(id: string, hired: boolean): Promise<CapabilityCatalog>;
  expertMarket(params?: {
    q?: string;
    category?: string;
    sort?: string;
    page?: number;
    page_size?: number;
  }): Promise<ExpertMarketList>;
  expertMarketDetail(bundle: string): Promise<ExpertMarketDetail>;
  expertMarketInstall(bundle: string, version?: string): Promise<CapabilityCatalog>;
  expertMarketUpdate(id: string): Promise<CapabilityCatalog>;
  expertMarketUninstall(id: string): Promise<CapabilityCatalog>;
  expertMarketCheck(id: string): Promise<ExpertMarketUpdateState>;
  expertMarketStatus(): Promise<Array<{
    id: string;
    bundle: string;
    version: string;
    fingerprint: string;
    resourceId: string;
  }>>;
  expertMarketRecommendations(scenario?: string): Promise<{
    items: ExpertMarketRecommendation[];
    scenario: string;
  }>;
  expertMarketShare(id: string): Promise<ExpertShareCode>;
  expertMarketResolveShare(code: string): Promise<ExpertShareResolve>;
  expertMarketPendingShare(): Promise<string>;
  onExpertShareCode(fn: (code: string) => void): () => void;
  skillMarket(params?: {
    q?: string;
    category?: string;
    sort?: string;
    page?: number;
    page_size?: number;
  }): Promise<SkillMarketListInfo>;
  skillMarketDetail(slug: string): Promise<SkillMarketDetailInfo>;
  skillMarketConfig(): Promise<SkillMarketConfigInfo>;
  skillMarketStatus(): Promise<Array<{ slug: string; version: string }>>;
  skillMarketInstall(slug: string, version?: string, approved?: boolean): Promise<unknown>;
  skillMarketUninstall(slug: string, version: string): Promise<unknown>;
  startExpertCreation(message: string, hostSession?: string): Promise<ExpertDraft>;
  startSkillCreation(message: string, hostSession?: string): Promise<ExpertDraft>;
  discardExpertCreation(input: Pick<ExpertDraft, "id" | "revision" | "generation" | "sessionId"> & {
    /** 从当前会话页放弃时保留宿主会话，页面与对话记录继续展示。 */
    keepHost?: boolean;
  }): Promise<void>;
  sessionDraft(id: string, session: string): Promise<ExpertDraft | undefined>;
  expertDraftForSession(session: string): Promise<ExpertDraft | undefined>;
  createSkillDraft(): Promise<ExpertDraft>;
  skillPackage(action: "import" | "import-directory" | "export" | "export-market" | "install" | "disable" | "enable" | "uninstall", id?: string): Promise<CapabilityCatalog | null>;
  expertPackage(id: string): Promise<boolean>;
  skillDependents(id: string): Promise<{ experts: string[]; schedules: string[] }>;
  expertDraft(id: string): Promise<ExpertDraft>;
  saveExpertDraft(input: {
    id: string;
    revision: number;
    patch: ExpertDraftPatch;
  }): Promise<ExpertDraft>;
  addExpertResource(id: string): Promise<ExpertDraft | undefined>;
  removeExpertResource(id: string, name: string): Promise<ExpertDraft>;
  enableExpert(input: { id: string; revision: number }): Promise<{
    draft: ExpertDraft;
    catalog: CapabilityCatalog;
  }>;
  subscribe(fn: () => void): () => void;
  update(): Promise<UpdateState>;
  checkUpdate(): Promise<UpdateState>;
  installUpdate(mode: UpdateMode): Promise<UpdateState>;
  cancelScheduledUpdate(): Promise<UpdateState>;
  onUpdate(fn: (state: UpdateState) => void): () => void;
  uiState(): Promise<UiSelection>;
  rememberUi(value: UiSelection): Promise<void>;
  pendingReadState(): Promise<string[]>;
  markPendingRead(ids: string[]): Promise<string[]>;
  startup(): Promise<StartupSettings>;
  setStartup(enabled: boolean): Promise<StartupSettings>;
  setActiveSession(session: string): Promise<void>;
  markRead(session: string, run: string): Promise<void>;
  /** 复制用户消息等纯文本到系统剪贴板。 */
  copyText(value: string): Promise<void>;
  onOpenSchedules(fn: () => void): () => void;
  onOpenSession(fn: (session: string) => void): () => void;
  /** 点击系统通知或待处理列表：先加载会话，等卡片渲染后定位到具体交互。 */
  onOpenInteraction(fn: (target: { session: string; run: string; interactionId: string }) => void): () => void;
}
declare global {
  interface Window {
    desk: Api;
  }
}
