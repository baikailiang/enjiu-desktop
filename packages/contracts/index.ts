import type { PlazaApi, PlazaSource } from "./plaza";
import type { CollabApi } from "./collab";
import type { LibraryApi } from "./library";
import type { ScheduleDraft, ScheduleOptions, ScheduleRecognition, ScheduleRun, ScheduleRunQuery, ScheduleView } from "./schedule";
import type { TaskReference, TaskReferenceChoices, TaskReferenceQuery, TaskReferenceSource } from "./task-references";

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
}
export interface Session {
  execution?: "team";
  projectId?: string;
  groupId?: string;
  agentId: string;
  id: string;
  workspace: string;
  title: string;
  expertVersion?: string;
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
/** 用量统计：单位为 token，费用单位为元；单价按每百万 token 计。 */
export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  /** 已配置单价部分的费用（元），全部模型都未配置时为 0。 */
  cost: number;
  /** 是否所有token都已按单价计费；false 表示存在未配置单价的模型。 */
  fullyPriced: boolean;
}
export interface UsageByModel extends UsageTotals {
  provider: string;
  model: string;
  priced: boolean;
}
export interface UsageEntry {
  seq: number;
  run: string;
  session: string;
  at: number;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: number | null;
}
export interface UsagePage {
  items: UsageEntry[];
  next: number | null;
  total: number;
}
export interface UsageQuery {
  provider?: string;
  model?: string;
  before?: number;
  limit?: number;
}
export interface ModelPrice {
  provider: string;
  model: string;
  /** 每百万 token 的单价（元）。 */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}
export interface UsageSummary {
  totals: UsageTotals;
  byModel: UsageByModel[];
  pricedModels: ModelPrice[];
}
export interface Snapshot {
  artifactStates?: Record<string,{state: "saved" | "failed" | "pending" | "review"; message: string}>;
  projects?: import('./projects').Project[];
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
export interface ExpertDraftSkill {
  id: string;
  name: string;
  version: string;
  instructions: string;
  tools: string[];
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
  tools?: string[];
  connectors?: string[];
  limits?: { timeoutSeconds?: number; maxToolCalls?: number };
  skillRefs?: SkillReference[];
  skills?: {
    id: string;
    name: string;
    version?: string;
    instructions: string;
    tools?: string[];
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
export interface CapabilityCatalog {
  experts: ExpertInfo[];
  skills: SkillInfo[];
  connectors: ConnectorInfo[];
  skillDrafts?: ExpertDraftSummary[];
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
  persona?: string;
  scenes?: Array<{ path: string; summary?: string }>;
  summariesPaused?: boolean;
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
  create(name: string): Promise<ConversationGroup>;
  rename(id: string, name: string): Promise<ConversationGroup>;
  pin(id: string, pinned: boolean): Promise<void>;
  remove(id: string): Promise<void>;
  move(session: string, groupId?: string): Promise<void>;
}
export interface StartupSettings {
  enabled: boolean;
  supported: boolean;
}
export interface Api {
  collab: CollabApi;
  groups: GroupApi;
  projects: import('./projects').ProjectApi;
  library: LibraryApi;
  agents(): Promise<AgentSummary[]>;
  state(cursor?: { session: string; draftId?: string; after: number }): Promise<Snapshot>;
  workspace(): Promise<string | undefined>;
  pickScheduleFiles(): Promise<Array<{ name: string; path: string }>>;
  pickMaterialFiles(): Promise<MaterialPick[]>;
  taskMediaSource(request: import("./media").MediaPreviewRequest): Promise<import("./media").MediaPreviewSource>;
  start(input: Start): Promise<string>;
  requestFullAccess(session?: string): Promise<string | null>;
  revokeFullAccess(token: string): Promise<void>;
  fileProtectionList(query?: string): Promise<import("./file-protection").FileOverwriteEntry[]>;
  restoreProtectedFile(id: string): Promise<boolean>;
  exportProtectedFile(id: string): Promise<boolean>;
  securityRules(): Promise<import("./security").SecurityRules>;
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
  settings(): Promise<Settings>;
  configure(values: Settings): Promise<void>;
  usageSummary(): Promise<UsageSummary>;
  usagePage(query?: UsageQuery): Promise<UsagePage>;
  usageExport(query?: UsageQuery): Promise<boolean>;
  setModelPrice(value: ModelPrice): Promise<void>;
  removeModelPrice(provider: string, model: string): Promise<void>;
  clearUsage(): Promise<number>;
  memory(): Promise<MemoryState>;
  setMemoryEnabled(enabled: boolean): Promise<MemoryState>;
  addMemory(text: string): Promise<MemoryState>;
  editMemory(id: string, text: string): Promise<MemoryState>;
  removeMemory(id: string): Promise<MemoryState>;
  learnedMemory(projectId?: string): Promise<LearnedMemoryState>;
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
  connectorLogin(endpoint: string, username: string, password: string): Promise<void>;
  connectorLogout(): Promise<void>;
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
  expertMarketPublish(id: string, version?: string, changelog?: string): Promise<{
    bundle: string;
    version: string;
    status: string;
    repeated: boolean;
  }>;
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
  startExpertCreation(message: string): Promise<ExpertDraft>;
  startSkillCreation(message: string): Promise<ExpertDraft>;
  discardExpertCreation(input: Pick<ExpertDraft, "id" | "revision" | "generation" | "sessionId">): Promise<void>;
  sessionDraft(id: string, session: string): Promise<ExpertDraft | undefined>;
  createSkillDraft(): Promise<ExpertDraft>;
  skillPackage(action: "import" | "import-directory" | "export" | "install" | "disable" | "enable" | "uninstall", id?: string): Promise<CapabilityCatalog | null>;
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
  startup(): Promise<StartupSettings>;
  setStartup(enabled: boolean): Promise<StartupSettings>;
  setActiveSession(session: string): Promise<void>;
  markRead(session: string, run: string): Promise<void>;
  onOpenSchedules(fn: () => void): () => void;
  onOpenSession(fn: (session: string) => void): () => void;
}
declare global {
  interface Window {
    desk: Api;
  }
}
