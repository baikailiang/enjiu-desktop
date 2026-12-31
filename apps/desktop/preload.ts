import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { Api, TaskLiveTextUpdate, UiSelection, UpdateState } from "../../packages/contracts";
import type { CollabFileUploadProgress, CollabWatchEvent } from "../../packages/contracts/collab";
import type { LibraryTeamUploadProgress } from "../../packages/contracts/library";
const api: Api = {
  setWindowTheme: (theme) => ipcRenderer.invoke("window:theme", theme),
  showTitlebarMenu: (menu, position) => ipcRenderer.invoke("window:showMenu", menu, position),
  onWindowMenuAction: fn => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { action?: "check-update" }) => {
      if (payload?.action === "check-update") fn("check-update");
    };
    ipcRenderer.on("window:menuAction", listener);
    return () => ipcRenderer.off("window:menuAction", listener);
  },
  artifactBytes: (id: string) => ipcRenderer.invoke("artifact:bytes", id),
  exportMarkdownArtifact: (id, format) => ipcRenderer.invoke("artifact:exportMarkdown", id, format),
  groups: {
    create: (...args) => ipcRenderer.invoke("group:create", ...args),
    rename: (id, name) => ipcRenderer.invoke("group:rename", id, name),
    update: (...args) => ipcRenderer.invoke("group:update", ...args),
    pin: (id, pinned) => ipcRenderer.invoke("group:pin", id, pinned),
    archive: (id, archived) => ipcRenderer.invoke("group:archive", id, archived),
    remove: id => ipcRenderer.invoke("group:remove", id),
    move: (session, groupId) => ipcRenderer.invoke("group:move", session, groupId),
  },
  collab: {
    listProjects: () => ipcRenderer.invoke("collab:list"),
    createProject: name => ipcRenderer.invoke("collab:create", name),
    getProject: id => ipcRenderer.invoke("collab:project", id),
    setMember: (id, username, role) => ipcRenderer.invoke("collab:set-member", id, username, role),
    removeMember: (id, member) => ipcRenderer.invoke("collab:remove-member", id, member),
    createThread: (id, title) => ipcRenderer.invoke("collab:create-thread", id, title),
    getThread: (id, before) => ipcRenderer.invoke("collab:thread", id, before),
    sendMessage: (...args) => ipcRenderer.invoke("collab:send", ...args),
    localTeamRuns: id => ipcRenderer.invoke("collab:local-team:list", id),
    startLocalTeam: (...args) => ipcRenderer.invoke("collab:local-team:start", ...args),
    stopLocalTeam: (id, run) => ipcRenderer.invoke("collab:local-team:stop", id, run),
    publishLocalTeam: (id, run) => ipcRenderer.invoke("collab:local-team:publish", id, run),
    pickLocalTeamFiles: () => ipcRenderer.invoke("pickMaterialFiles", true),
    reply: (id, turn, input) => ipcRenderer.invoke("collab:reply", id, turn, input),
    updateCard: (id, update) => ipcRenderer.invoke("collab:update-card", id, update),
    stopTurn: (id, turn) => ipcRenderer.invoke("collab:stop-turn", id, turn),
    retryTurn: (id, turn, requestId) => ipcRenderer.invoke("collab:retry-turn", id, turn, requestId),
    download: (id, artifact, name) => ipcRenderer.invoke("collab:download", id, artifact, name),
    listProjectFiles: (id, q, offset) => ipcRenderer.invoke("collab:files:list", id, q, offset),
    pickProjectFile: id => ipcRenderer.invoke("collab:files:pick", id),
    uploadProjectFile: (id, pickId) => ipcRenderer.invoke("collab:files:upload", id, pickId),
    onProjectFileProgress: onProgress => {
      const listener = (_event: Electron.IpcRendererEvent, progress: CollabFileUploadProgress) => onProgress(progress);
      ipcRenderer.on("collab:files:progress", listener);
      return () => ipcRenderer.off("collab:files:progress", listener);
    },
    previewProjectFile: (...args) => ipcRenderer.invoke("collab:files:preview", ...args),
    downloadProjectFile: (...args) => ipcRenderer.invoke("collab:files:download", ...args),
    removeProjectFile: (...args) => ipcRenderer.invoke("collab:files:remove", ...args),
    archiveArtifact: (...args) => ipcRenderer.invoke("collab:files:archive", ...args),
    getRepository: (...args) => ipcRenderer.invoke("collab:repo:get", ...args),
    bindRepository: (...args) => ipcRenderer.invoke("collab:repo:bind", ...args),
    listRepoJobs: (...args) => ipcRenderer.invoke("collab:repo:jobs", ...args),
    startRepoJob: (...args) => ipcRenderer.invoke("collab:repo:start", ...args),
    getRepoJob: (...args) => ipcRenderer.invoke("collab:repo:job", ...args),
    cancelRepoJob: (...args) => ipcRenderer.invoke("collab:repo:cancel", ...args),
    downloadRepoPatch: (...args) => ipcRenderer.invoke("collab:repo:patch", ...args),
    publishRepoJob: (...args) => ipcRenderer.invoke("collab:repo:publish", ...args),
    subscribe: (id, token) => ipcRenderer.invoke("collab:subscribe", id, token),
    unsubscribe: token => ipcRenderer.invoke("collab:unsubscribe", token),
    onEvent: onEvent => {
      const listener = (_event: Electron.IpcRendererEvent, token: string, event: CollabWatchEvent) => onEvent(token, event);
      ipcRenderer.on("collab:event", listener);
      return () => ipcRenderer.off("collab:event", listener);
    },
  },
  projects: {
    create: name => ipcRenderer.invoke("project:create",name),
    pickRoot: () => ipcRenderer.invoke("project:pickRoot"),
    pickFolderGroup: () => ipcRenderer.invoke("project:pickFolderGroup"),
    save: (...args) => ipcRenderer.invoke("project:save", ...args),
    fromGroup: (...args) => ipcRenderer.invoke("project:fromGroup", ...args),
    renameTask: (...args) => ipcRenderer.invoke("project:renameTask", ...args),
    deleteTask: id => ipcRenderer.invoke("project:deleteTask", id),
    pinTask: (id, pinned) => ipcRenderer.invoke("project:pinTask", id, pinned),
    archiveTask: (id, archived) => ipcRenderer.invoke("project:archiveTask", id, archived),
    pin: (id, pinned) => ipcRenderer.invoke("project:pin", id, pinned),
    change: (...args) => ipcRenderer.invoke("project:change",...args),
    artifacts: id => ipcRenderer.invoke("project:artifacts",id),
    openProject: id => ipcRenderer.invoke("project:open",id),
    openTask: id => ipcRenderer.invoke("project:task",id),
    artifact: (...args) => ipcRenderer.invoke("project:file",...args),
    storage: () => ipcRenderer.invoke("storage:info"),
    chooseDefault: () => ipcRenderer.invoke("storage:choose"),
    openDefault: () => ipcRenderer.invoke("storage:open"),
    clearCache: () => ipcRenderer.invoke("storage:clear"),
  },
  library: {
    list: (params) => ipcRenderer.invoke("library:list", params),
    folders: () => ipcRenderer.invoke("library:folders"),
    import: (parent) => ipcRenderer.invoke("library:import", parent),
    bytes: (ref) => ipcRenderer.invoke("library:bytes", ref),
    open: (ref) => ipcRenderer.invoke("library:open", ref),
    artifactSession: (ref) => ipcRenderer.invoke("library:artifactSession", ref),
    revealArtifact: (ref) => ipcRenderer.invoke("library:revealArtifact", ref),
    favorite: (ref, favorite) => ipcRenderer.invoke("library:favorite", ref, favorite),
    createFolder: (parent, name) => ipcRenderer.invoke("library:createFolder", parent, name),
    rename: (ref, name) => ipcRenderer.invoke("library:rename", ref, name),
    move: (ref, parent) => ipcRenderer.invoke("library:move", ref, parent),
    delete: (ref) => ipcRenderer.invoke("library:delete", ref),
    reveal: (ref) => ipcRenderer.invoke("library:reveal", ref),
    teams: () => ipcRenderer.invoke("library:teams"),
    pickTeam: (query) => ipcRenderer.invoke("library:pickTeam", query),
    createTeam: (name) => ipcRenderer.invoke("library:createTeam", name),
    teamMembers: (teamId) => ipcRenderer.invoke("library:teamMembers", teamId),
    setTeamMember: (teamId, username, role) =>
      ipcRenderer.invoke("library:setTeamMember", teamId, username, role),
    removeTeamMember: (teamId, userId) => ipcRenderer.invoke("library:removeTeamMember", teamId, userId),
    teamItems: (teamId, folderId, query) =>
      ipcRenderer.invoke("library:teamItems", teamId, folderId, query),
    teamCreateFolder: (teamId, parentId, name) =>
      ipcRenderer.invoke("library:teamCreateFolder", teamId, parentId, name),
    teamRename: (teamId, kind, id, name) =>
      ipcRenderer.invoke("library:teamRename", teamId, kind, id, name),
    teamMove: (teamId, kind, id, parentId) =>
      ipcRenderer.invoke("library:teamMove", teamId, kind, id, parentId),
    teamRemove: (teamId, kind, id) => ipcRenderer.invoke("library:teamRemove", teamId, kind, id),
    teamPickFiles: () => ipcRenderer.invoke("library:teamPickFiles"),
    teamUpload: (teamId, folderId, uploadId, token, name) =>
      ipcRenderer.invoke("library:teamUpload", teamId, folderId, uploadId, token, name),
    teamShare: (ref, teamId, folderId, uploadId, name) =>
      ipcRenderer.invoke("library:teamShare", ref, teamId, folderId, uploadId, name),
    teamBytes: (teamId, fileId, name) => ipcRenderer.invoke("library:teamBytes", teamId, fileId, name),
    teamOpen: (teamId, fileId, name) => ipcRenderer.invoke("library:teamOpen", teamId, fileId, name),
    teamDownload: (teamId, fileId, name) =>
      ipcRenderer.invoke("library:teamDownload", teamId, fileId, name),
    orgLibraries: () => ipcRenderer.invoke("library:orgLibraries"),
    orgMaterials: (orgId, query) =>
      ipcRenderer.invoke("library:orgMaterials", orgId, query),
    orgBytes: (orgId, materialId, name) =>
      ipcRenderer.invoke("library:orgBytes", orgId, materialId, name),
    orgDownload: (orgId, materialId, name) =>
      ipcRenderer.invoke("library:orgDownload", orgId, materialId, name),
    onTeamUploadProgress: (fn) => {
      const listener = (_event: Electron.IpcRendererEvent, progress: LibraryTeamUploadProgress) => fn(progress);
      ipcRenderer.on("libraryTeamUploadProgress", listener);
      return () => ipcRenderer.removeListener("libraryTeamUploadProgress", listener);
    },
    onTeamAccessLost: (fn) => {
      const listener = () => fn();
      ipcRenderer.on("libraryTeamAccessLost", listener);
      return () => ipcRenderer.removeListener("libraryTeamAccessLost", listener);
    },
  },
  agents: () => ipcRenderer.invoke("agents"),
  state: (cursor) => ipcRenderer.invoke("state", cursor),
  workspace: () => ipcRenderer.invoke("workspace"),
  pickScheduleFiles: () => ipcRenderer.invoke("pickScheduleFiles"),
  pickMaterialFiles: () => ipcRenderer.invoke("pickMaterialFiles"),
  attachFiles: (paths) => ipcRenderer.invoke("attachments:add", paths),
  attachFromClipboard: () => ipcRenderer.invoke("attachments:fromClipboard"),
  pickAttachments: () => ipcRenderer.invoke("attachments:pick"),
  attachmentUploadBegin: (input) => ipcRenderer.invoke("attachments:uploadBegin", input),
  attachmentUploadChunk: (id, offset, bytes) => ipcRenderer.invoke("attachments:uploadChunk", id, offset, bytes),
  attachmentUploadFinish: (id) => ipcRenderer.invoke("attachments:uploadFinish", id),
  attachmentUploadAbort: (id) => ipcRenderer.invoke("attachments:uploadAbort", id),
  removeAttachment: (id) => ipcRenderer.invoke("attachments:remove", id),
  saveAttachment: (id, runId) => ipcRenderer.invoke("attachments:saveAs", id, runId),
  // 直接暴露官方方法：File 对象需要原样越过桥接，包装一层会丢掉本地路径
  filePathOf: (file) => webUtils.getPathForFile(file),
  taskMediaSource: request => ipcRenderer.invoke("taskMedia:source", request),
  dictationStatus: () => ipcRenderer.invoke("dictation:status"),
  dictationArm: () => ipcRenderer.invoke("dictation:arm"),
  dictationTranscribe: request => ipcRenderer.invoke("dictation:transcribe", request),
  dictationCancel: id => ipcRenderer.invoke("dictation:cancel", id),
  start: (v) => ipcRenderer.invoke("start", v),
  requestFullAccess: (session, purpose) => ipcRenderer.invoke("requestFullAccess", session, purpose),
  revokeFullAccess: (token) => ipcRenderer.invoke("revokeFullAccess", token),
  fileProtectionList: query => ipcRenderer.invoke("fileProtection:list", query),
  restoreProtectedFile: id => ipcRenderer.invoke("fileProtection:restore", id),
  exportProtectedFile: id => ipcRenderer.invoke("fileProtection:export", id),
  securityRules: () => ipcRenderer.invoke("security:rules"),
  securityToolOptions: () => ipcRenderer.invoke("security:toolOptions"),
  saveSecurityRules: value => ipcRenderer.invoke("security:save", value),
  securityAudit: query => ipcRenderer.invoke("security:audit", query),
  securityAuditPage: query => ipcRenderer.invoke("security:auditPage", query),
  exportSecurityAudit: query => ipcRenderer.invoke("security:auditExport", query),
  submitTask: (v, fullAccessToken) => ipcRenderer.invoke("submitTask", v, fullAccessToken),
  taskReferences: (query) => ipcRenderer.invoke("taskReferences", query),
  taskConcurrency: () => ipcRenderer.invoke("taskConcurrency"),
  setTaskConcurrency: (value) => ipcRenderer.invoke("setTaskConcurrency", value),
  cancel: (id) => ipcRenderer.invoke("cancel", id),
  answer: (r, id, v) => ipcRenderer.invoke("answer", r, id, v),
  answerTrialFiles: (run, id, note) => ipcRenderer.invoke("answerTrialFiles", run, id, note),
  retryTrial: (run, supplement, pickWorkspace) => ipcRenderer.invoke("retryTrial", run, supplement, pickWorkspace),
  resumePending: (id, supplement) => ipcRenderer.invoke("resumePending", id, supplement),
  retryBatchApproval: (id) => ipcRenderer.invoke("retryBatchApproval", id),
  revealWebPrompt: () => ipcRenderer.invoke("revealWebPrompt"),
  waitForStartup: () => ipcRenderer.invoke("startup:wait"),
  settings: () => ipcRenderer.invoke("settings"),
  configure: (v) => ipcRenderer.invoke("configure", v),
  usageSummary: query => ipcRenderer.invoke("usage:summary", query),
  usagePage: (query) => ipcRenderer.invoke("usage:page", query),
  usageExport: (query, format) => ipcRenderer.invoke("usage:export", query, format),
  clearUsage: () => ipcRenderer.invoke("usage:clear"),
  memory: () => ipcRenderer.invoke("memory"),
  setMemoryEnabled: (enabled) =>
    ipcRenderer.invoke("setMemoryEnabled", enabled),
  addMemory: (text) => ipcRenderer.invoke("addMemory", text),
  editMemory: (id, text) => ipcRenderer.invoke("editMemory", id, text),
  removeMemory: (id) => ipcRenderer.invoke("removeMemory", id),
  learnedMemory: (projectId, page) => ipcRenderer.invoke("learnedMemory", projectId, page),
  learnedMemorySources: (projectId) => ipcRenderer.invoke("learnedMemorySources", projectId),
  editLearnedMemory: (projectId, id, text) => ipcRenderer.invoke("editLearnedMemory", projectId, id, text),
  removeLearnedMemory: (projectId, id) => ipcRenderer.invoke("removeLearnedMemory", projectId, id),
  clearLearnedMemory: () => ipcRenderer.invoke("clearLearnedMemory"),
  exportReport: (id) => ipcRenderer.invoke("exportReport", id),
  openReplyLink: (url) => ipcRenderer.invoke("openReplyLink", url),
  capabilities: () => ipcRenderer.invoke("capabilities"),
  plaza: {
    list: (...args) => ipcRenderer.invoke("plaza:list", ...args),
    detail: (...args) => ipcRenderer.invoke("plaza:detail", ...args),
    files: (...args) => ipcRenderer.invoke("plaza:files", ...args),
    preview: (...args) => ipcRenderer.invoke("plaza:preview", ...args),
    media: (...args) => ipcRenderer.invoke("plaza:media", ...args),
    source: (...args) => ipcRenderer.invoke("plaza:source", ...args),
    download: (...args) => ipcRenderer.invoke("plaza:download", ...args),
    follow: (...args) => ipcRenderer.invoke("plaza:follow", ...args),
    favorite: (...args) => ipcRenderer.invoke("plaza:favorite", ...args),
    candidates: (...args) => ipcRenderer.invoke("plaza:candidates", ...args),
    publish: (...args) => ipcRenderer.invoke("plaza:publish", ...args),
    unpublish: (...args) => ipcRenderer.invoke("plaza:unpublish", ...args),
    upload: (...args) => ipcRenderer.invoke("plaza:upload", ...args),
    replace: (...args) => ipcRenderer.invoke("plaza:replace", ...args),
    reference: (...args) => ipcRenderer.invoke("plaza:reference", ...args),
    copyLink: (...args) => ipcRenderer.invoke("plaza:copyLink", ...args),
  },
  schedules: (query) => ipcRenderer.invoke("schedules", query),
  schedulePlanRuns: (id, limit) => ipcRenderer.invoke("schedulePlanRuns", id, limit),
  scheduleRun: (id) => ipcRenderer.invoke("scheduleRun", id),
  recognizeSchedule: (description, projectId) => ipcRenderer.invoke("recognizeSchedule", description, projectId),
  conversationSchedule: id => ipcRenderer.invoke("conversationSchedule", id),
  confirmConversationSchedule: (id, draft) => ipcRenderer.invoke("confirmConversationSchedule", id, draft),
  saveSchedule: (input, id, revision, paused) => ipcRenderer.invoke("saveSchedule", input, id, revision, paused),
  pauseSchedule: (id, paused) => ipcRenderer.invoke("pauseSchedule", id, paused),
  endSchedule: (id) => ipcRenderer.invoke("endSchedule", id),
  removeSchedule: (id, discard) => ipcRenderer.invoke("removeSchedule", id, discard),
  runSchedule: (id) => ipcRenderer.invoke("runSchedule", id),
  retrySchedule: (id) => ipcRenderer.invoke("retrySchedule", id),
  reviewSchedule: (id, approve) => ipcRenderer.invoke("reviewSchedule", id, approve),
  readScheduleRun: (id) => ipcRenderer.invoke("readScheduleRun", id),
  scheduleDefaults: (value) => ipcRenderer.invoke("scheduleDefaults", value),
  saveScheduleTemplate: (id) => ipcRenderer.invoke("saveScheduleTemplate", id),
  exportScheduleLog: (query) => ipcRenderer.invoke("exportScheduleLog", query),
  connectorAccount: () => ipcRenderer.invoke("connectorAccount"),
  desktopAuthState: () => ipcRenderer.invoke("auth:state"),
  desktopAuthStart: () => ipcRenderer.invoke("auth:start"),
  desktopAuthCancel: () => ipcRenderer.invoke("auth:cancel"),
  desktopAuthRestore: () => ipcRenderer.invoke("auth:restore"),
  desktopAuthLogout: () => ipcRenderer.invoke("auth:logout"),
  desktopAuthReloadConfig: () => ipcRenderer.invoke("auth:reloadConfig"),
  onDesktopAuthChanged: (fn) => {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof fn>[0]) => fn(state);
    ipcRenderer.on("auth:changed", listener);
    return () => ipcRenderer.removeListener("auth:changed", listener);
  },
  connectorPlugins: () => ipcRenderer.invoke("connectorPlugins"),
  connectorMarket: (params) => ipcRenderer.invoke("connectorMarket", params),
  connectorMarketDetail: (slug) => ipcRenderer.invoke("connectorMarketDetail", slug),
  connectorMarketConfig: () => ipcRenderer.invoke("connectorMarketConfig"),
  connectorMarketInstall: (slug, version) => ipcRenderer.invoke("connectorMarketInstall", slug, version),
  checkLocalConnector: (input, apiKey) => ipcRenderer.invoke("checkLocalConnector", input, apiKey),
  saveLocalConnector: (checkId, allowedTools) => ipcRenderer.invoke("saveLocalConnector", checkId, allowedTools),
  discardLocalConnectorCheck: (checkId) => ipcRenderer.invoke("discardLocalConnectorCheck", checkId),
  connectorMarketUninstall: (slug) => ipcRenderer.invoke("connectorMarketUninstall", slug),
  connectorMarketEnable: (slug, enabled) => ipcRenderer.invoke("connectorMarketEnable", slug, enabled),
  connectorOAuthStart: (slug) => ipcRenderer.invoke("connectorOAuthStart", slug),
  connectorOAuthAttempt: (slug, id) => ipcRenderer.invoke("connectorOAuthAttempt", slug, id),
  connectorOAuthDisconnect: (slug) => ipcRenderer.invoke("connectorOAuthDisconnect", slug),
  connectorApiKey: (slug, key) => ipcRenderer.invoke("connectorApiKey", slug, key),
  setExpertHired: (id, hired) => ipcRenderer.invoke("setExpertHired", id, hired),
  expertMarket: (params) => ipcRenderer.invoke("expertMarketList", params),
  expertMarketDetail: (bundle) => ipcRenderer.invoke("expertMarketDetail", bundle),
  expertMarketInstall: (bundle, version) => ipcRenderer.invoke("expertMarketInstall", bundle, version),
  expertMarketUpdate: (id) => ipcRenderer.invoke("expertMarketUpdate", id),
  expertMarketUninstall: (id) => ipcRenderer.invoke("expertMarketUninstall", id),
  expertMarketCheck: (id) => ipcRenderer.invoke("expertMarketCheck", id),
  expertMarketStatus: () => ipcRenderer.invoke("expertMarketStatus"),
  expertMarketRecommendations: (scenario) => ipcRenderer.invoke("expertMarketRecommendations", scenario),
  expertMarketShare: (id) => ipcRenderer.invoke("expertMarketShare", id),
  expertMarketResolveShare: (code) => ipcRenderer.invoke("expertMarketResolveShare", code),
  expertMarketPendingShare: () => ipcRenderer.invoke("expertMarketPendingShare"),
  onExpertShareCode: (fn) => {
    const listener = (_event: unknown, code: string) => fn(code);
    ipcRenderer.on("expertShareCode", listener);
    return () => ipcRenderer.removeListener("expertShareCode", listener);
  },
  skillMarket: (params) => ipcRenderer.invoke("skillMarketList", params),
  skillMarketDetail: (slug) => ipcRenderer.invoke("skillMarketDetail", slug),
  skillMarketConfig: () => ipcRenderer.invoke("skillMarketConfig"),
  skillMarketStatus: () => ipcRenderer.invoke("skillMarketStatus"),
  skillMarketInstall: (slug, version, approved) => ipcRenderer.invoke("skillMarketInstall", slug, version, approved),
  skillMarketUninstall: (slug, version) => ipcRenderer.invoke("skillMarketUninstall", slug, version),
  startExpertCreation: (message, hostSession) => ipcRenderer.invoke("startExpertCreation", message, hostSession),
  startSkillCreation: (message, hostSession) => ipcRenderer.invoke("startSkillCreation", message, hostSession),
  classifyCapabilityIntent: (input) => ipcRenderer.invoke("classifyCapabilityIntent", input),
  cancelCapabilityIntent: (requestId) => ipcRenderer.invoke("cancelCapabilityIntent", requestId),
  onTaskLiveText: (fn) => {
    const listener = (_event: unknown, update: TaskLiveTextUpdate) => fn(update);
    ipcRenderer.on("task:live-text", listener);
    return () => ipcRenderer.off("task:live-text", listener);
  },
  clarifyCapabilityCreation: (input) => ipcRenderer.invoke("clarifyCapabilityCreation", input),
  discardExpertCreation: (value) => ipcRenderer.invoke("discardExpertCreation", value),
  sessionDraft: (id, session) => ipcRenderer.invoke("sessionDraft", id, session),
  expertDraftForSession: (session) => ipcRenderer.invoke("expertDraftForSession", session),
  createSkillDraft: () => ipcRenderer.invoke("createSkillDraft"),
  skillPackage: (action, id) => ipcRenderer.invoke("skillPackage", action, id),
  expertPackage: (id) => ipcRenderer.invoke("expertPackage", id),
  skillDependents: (id) => ipcRenderer.invoke("skillDependents", id),
  expertDraft: (id) => ipcRenderer.invoke("expertDraft", id),
  saveExpertDraft: (value) => ipcRenderer.invoke("saveExpertDraft", value),
  addExpertResource: (id) => ipcRenderer.invoke("addExpertResource", id),
  removeExpertResource: (id, name) =>
    ipcRenderer.invoke("removeExpertResource", id, name),
  enableExpert: (value) => ipcRenderer.invoke("enableExpert", value),
  subscribe: (fn) => {
    const listener = () => fn();
    ipcRenderer.on("changed", listener);
    return () => ipcRenderer.off("changed", listener);
  },
  update: () => ipcRenderer.invoke("update"),
  checkUpdate: () => ipcRenderer.invoke("checkUpdate"),
  installUpdate: (mode) => ipcRenderer.invoke("installUpdate", mode),
  cancelScheduledUpdate: () => ipcRenderer.invoke("cancelScheduledUpdate"),
  onUpdate: (fn) => {
    const listener = (_event: unknown, state: UpdateState) => fn(state);
    ipcRenderer.on("update", listener);
    return () => ipcRenderer.off("update", listener);
  },
  uiState: () => ipcRenderer.invoke("uiState"),
  rememberUi: (value: UiSelection) => ipcRenderer.invoke("rememberUi", value),
  pendingReadState: () => ipcRenderer.invoke("pendingReadState"),
  markPendingRead: (ids: string[]) => ipcRenderer.invoke("markPendingRead", ids),
  startup: () => ipcRenderer.invoke("startup:get"),
  setStartup: (enabled: boolean) => ipcRenderer.invoke("startup:set", enabled),
  setActiveSession: (session) => ipcRenderer.invoke("setActiveSession", session),
  markRead: (session, run) => ipcRenderer.invoke("markRead", session, run),
  copyText: (value) => ipcRenderer.invoke("copyText", value),
  onOpenSchedules: (fn) => {
    const listener = () => fn();
    ipcRenderer.on("open-schedules", listener);
    return () => ipcRenderer.off("open-schedules", listener);
  },
  onOpenSession: (fn) => {
    const listener = (_event: unknown, session: string) => fn(session);
    ipcRenderer.on("open-session", listener);
    return () => ipcRenderer.off("open-session", listener);
  },
  onOpenInteraction: (fn) => {
    const listener = (_event: unknown, target: { session: string; run: string; interactionId: string }) => fn(target);
    ipcRenderer.on("open-interaction", listener);
    return () => ipcRenderer.off("open-interaction", listener);
  },
};
contextBridge.exposeInMainWorld("desk", api);
