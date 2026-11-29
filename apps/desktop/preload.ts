import { contextBridge, ipcRenderer } from "electron";
import type { Api, UiSelection, UpdateState } from "../../packages/contracts";
const api: Api = {
  projects: {
    create: name => ipcRenderer.invoke("project:create",name),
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
  agents: () => ipcRenderer.invoke("agents"),
  state: (cursor) => ipcRenderer.invoke("state", cursor),
  workspace: () => ipcRenderer.invoke("workspace"),
  start: (v) => ipcRenderer.invoke("start", v),
  cancel: (id) => ipcRenderer.invoke("cancel", id),
  answer: (r, id, v) => ipcRenderer.invoke("answer", r, id, v),
  settings: () => ipcRenderer.invoke("settings"),
  configure: (v) => ipcRenderer.invoke("configure", v),
  memory: () => ipcRenderer.invoke("memory"),
  setMemoryEnabled: (enabled) =>
    ipcRenderer.invoke("setMemoryEnabled", enabled),
  addMemory: (text) => ipcRenderer.invoke("addMemory", text),
  removeMemory: (id) => ipcRenderer.invoke("removeMemory", id),
  exportReport: (id) => ipcRenderer.invoke("exportReport", id),
  capabilities: () => ipcRenderer.invoke("capabilities"),
  plaza: {
    list: (...args) => ipcRenderer.invoke("plaza:list", ...args),
    detail: (...args) => ipcRenderer.invoke("plaza:detail", ...args),
    files: (...args) => ipcRenderer.invoke("plaza:files", ...args),
    preview: (...args) => ipcRenderer.invoke("plaza:preview", ...args),
    media: (...args) => ipcRenderer.invoke("plaza:media", ...args),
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
  schedules: () => ipcRenderer.invoke("schedules"),
  saveSchedule: (input, id, revision, paused) => ipcRenderer.invoke("saveSchedule", input, id, revision, paused),
  pauseSchedule: (id, paused) => ipcRenderer.invoke("pauseSchedule", id, paused),
  removeSchedule: (id, discard) => ipcRenderer.invoke("removeSchedule", id, discard),
  runSchedule: (id) => ipcRenderer.invoke("runSchedule", id),
  retrySchedule: (id) => ipcRenderer.invoke("retrySchedule", id),
  reviewSchedule: (id, approve) => ipcRenderer.invoke("reviewSchedule", id, approve),
  readScheduleRun: (id) => ipcRenderer.invoke("readScheduleRun", id),
  scheduleDefaults: (value) => ipcRenderer.invoke("scheduleDefaults", value),
  saveScheduleTemplate: (id) => ipcRenderer.invoke("saveScheduleTemplate", id),
  exportScheduleLog: () => ipcRenderer.invoke("exportScheduleLog"),
  connectorAccount: () => ipcRenderer.invoke("connectorAccount"),
  connectorLogin: (endpoint, user, password) => ipcRenderer.invoke("connectorLogin", endpoint, user, password),
  connectorLogout: () => ipcRenderer.invoke("connectorLogout"),
  connectorCatalog: () => ipcRenderer.invoke("connectorCatalog"),
  connectorAuthorize: () => ipcRenderer.invoke("connectorAuthorize"),
  connectorAttempt: (id) => ipcRenderer.invoke("connectorAttempt", id),
  connectorDisconnect: () => ipcRenderer.invoke("connectorDisconnect"),
  connectorTest: (id) => ipcRenderer.invoke("connectorTest", id),
  connectorRepositories: (id) => ipcRenderer.invoke("connectorRepositories", id),
  connectorDocument: (id, repository) => ipcRenderer.invoke("connectorDocument", id, repository),
  connectorPlugins: () => ipcRenderer.invoke("connectorPlugins"),
  connectorMarket: (params) => ipcRenderer.invoke("connectorMarket", params),
  connectorMarketDetail: (slug) => ipcRenderer.invoke("connectorMarketDetail", slug),
  connectorMarketConfig: () => ipcRenderer.invoke("connectorMarketConfig"),
  connectorMarketInstall: (slug, version) => ipcRenderer.invoke("connectorMarketInstall", slug, version),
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
  expertMarketPublish: (id, version, changelog) =>
    ipcRenderer.invoke("expertMarketPublish", id, version, changelog),
  skillMarket: (params) => ipcRenderer.invoke("skillMarketList", params),
  skillMarketDetail: (slug) => ipcRenderer.invoke("skillMarketDetail", slug),
  skillMarketConfig: () => ipcRenderer.invoke("skillMarketConfig"),
  skillMarketStatus: () => ipcRenderer.invoke("skillMarketStatus"),
  skillMarketInstall: (slug, version, approved) => ipcRenderer.invoke("skillMarketInstall", slug, version, approved),
  skillMarketUninstall: (slug, version) => ipcRenderer.invoke("skillMarketUninstall", slug, version),
  startExpertCreation: (message) => ipcRenderer.invoke("startExpertCreation", message),
  startSkillCreation: (message) => ipcRenderer.invoke("startSkillCreation", message),
  discardExpertCreation: (value) => ipcRenderer.invoke("discardExpertCreation", value),
  sessionDraft: (id, session) => ipcRenderer.invoke("sessionDraft", id, session),
  createSkillDraft: () => ipcRenderer.invoke("createSkillDraft"),
  skillPackage: (action, id) => ipcRenderer.invoke("skillPackage", action, id),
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
  setActiveSession: (session) => ipcRenderer.invoke("setActiveSession", session),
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
};
contextBridge.exposeInMainWorld("desk", api);
