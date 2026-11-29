import type { PlazaApi, PlazaSource } from "./plaza";
import type { ScheduleDraft, ScheduleOptions, ScheduleSnapshot } from "./schedule";

export type TaskMode = "ask" | "do";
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
export interface Session {
  projectId?: string;
  agentId: string;
  id: string;
  workspace: string;
  title: string;
  expertVersion?: string;
  trial?: boolean;
}
export interface Run {
  id: string;
  session: string;
  prompt: string;
  status: string;
  result: string;
  mode: TaskMode;
  skills?: string[];
  connectors?: string[];
  connectorDocuments?: ConnectorSource[];
  plazaDocuments?: PlazaSource[];
  expertVersion?: string;
  expertKind?: "builtin" | "custom";
  skillVersions?: Record<string, string>;
  skillNames?: Record<string, string>;
  draftId?: string;
  draftRevision?: number;
  trial?: boolean;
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
export interface Snapshot {
  artifactStates?: Record<string,{state: "saved" | "failed" | "pending" | "review"; message: string}>;
  projects?: import('./projects').Project[];
  workspaces: Workspace[];
  sessions: Session[];
  runs: Run[];
  events: Entry[];
}
export interface ConnectorToolBinding {
  name: string;
  connectorSlug: string;
  toolName: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  requiresApproval?: boolean;
}
export interface ConnectorRunSelection {
  slug: string;
  tools?: string[];
}
export interface Start {
  projectId?: string;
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
  connectorSelection?: ConnectorSelection;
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
export interface ConnectorSource {
  id: string;
  repository: string;
  path: string;
  version: string;
}
export interface ConnectorDocument {
  bindingId: string;
  repository: string;
  path: string;
  version: string;
  ref: string;
}
export interface ConnectorSelection {
  bindingId: string;
  browse: boolean;
  sources: string[];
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
}
export interface Api {
  projects: import('./projects').ProjectApi;
  agents(): Promise<AgentSummary[]>;
  state(cursor?: { session: string; draftId?: string; after: number }): Promise<Snapshot>;
  workspace(): Promise<string | undefined>;
  start(input: Start): Promise<string>;
  cancel(id: string): Promise<void>;
  answer(run: string, id: string, value: string): Promise<void>;
  settings(): Promise<Settings>;
  configure(values: Settings): Promise<void>;
  memory(): Promise<MemoryState>;
  setMemoryEnabled(enabled: boolean): Promise<MemoryState>;
  addMemory(text: string): Promise<MemoryState>;
  removeMemory(id: string): Promise<MemoryState>;
  exportReport(id: string): Promise<void>;
  capabilities(): Promise<CapabilityCatalog>;
  plaza: PlazaApi;
  schedules(): Promise<ScheduleSnapshot>;
  saveSchedule(input: ScheduleDraft, id?: string, revision?: number, paused?: boolean): Promise<string>;
  pauseSchedule(id: string, paused: boolean): Promise<void>;
  removeSchedule(id: string, discard: boolean): Promise<void>;
  runSchedule(id: string): Promise<string>;
  retrySchedule(id: string): Promise<string>;
  reviewSchedule(id: string, approve: boolean): Promise<void>;
  readScheduleRun(id: string): Promise<void>;
  scheduleDefaults(value: ScheduleOptions): Promise<void>;
  saveScheduleTemplate(id: string): Promise<void>;
  exportScheduleLog(): Promise<boolean>;
  connectorAccount(): Promise<ConnectorAccount | null>;
  connectorLogin(endpoint: string, username: string, password: string): Promise<void>;
  connectorLogout(): Promise<void>;
  connectorCatalog(): Promise<ConnectorInfo[]>;
  connectorAuthorize(): Promise<string>;
  connectorAttempt(id: string): Promise<{ status: string }>;
  connectorDisconnect(): Promise<{
    upstreamRevoked: boolean;
    status?: "revoking" | "revoke_failed";
    error?: string;
    stale?: boolean;
  }>;
  connectorTest(id: string): Promise<{ account: string }>;
  connectorRepositories(id: string): Promise<string[]>;
  connectorDocument(id: string, repository: string): Promise<ConnectorDocument>;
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
  skillPackage(action: "import" | "import-directory" | "export" | "install" | "disable" | "enable" | "uninstall", id?: string): Promise<CapabilityCatalog>;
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
  setActiveSession(session: string): Promise<void>;
  onOpenSchedules(fn: () => void): () => void;
  onOpenSession(fn: (session: string) => void): () => void;
}
declare global {
  interface Window {
    desk: Api;
  }
}
