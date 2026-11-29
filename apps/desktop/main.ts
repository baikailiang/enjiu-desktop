import {
  app,
  BrowserWindow,
  dialog,
  clipboard,
  ipcMain,
  Menu,
  Notification,
  Tray,
  powerMonitor,
  safeStorage,
  shell,
} from "electron";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  copyFileSync,
  rmSync,
  existsSync,
  readdirSync,
  watch,
} from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createAgentEngine, type Engine, type ScheduledExecution } from "../../packages/agent-engine";
import { storageUsage } from "./project-storage";
import { createConnectorService } from "./connector-service";
import { createConnectorInstaller } from "./connector-installer";
import { createConnectorMarketService } from "./connector-market-service";
import { createConnectorRuntime, type PreparedConnectorRun } from "./connector-runtime";
import { createConnectorVault } from "./connector-vault";
import { createPlazaService } from "./plaza-service";
import { createScheduleService, ScheduleAuthorizationError, scheduleRecordsCsv } from "../../packages/agent-engine/schedule";
import type { ScheduleDraft } from "../../packages/contracts/schedule";
import type {
  ExpertDraftPatch,
  ExpertDraft,
  ProviderSettings,
  Start,
  Settings,
  UiSelection,
  UpdateMode,
} from "../../packages/contracts";
import {
  defaultProvider,
  modelProviders,
  providerMeta,
} from "../../packages/model-providers";
import { wordReport } from "../../packages/agent-engine/office";
import { createUpdateService, type UpdateService } from "./updater";
import { readSelection, writeSelection } from "./ui-state";
import { createCapabilityState } from "./capability-state";
import { createTaskNotifier } from "./task-notifier";
import { createMemoryState } from "./memory-state";
import {
  clampGateExpiry,
  gateAllows,
  gateExpiry,
  needsAuthorize,
  type MarketGate,
} from "./market-gate";
import {
  createExpertService,
  type ExpertService,
} from "../../packages/custom-experts";
import { createLocalSkills, isSkillId, parseSkillKey } from "../../packages/local-skills";
import { createSkillCatalog } from "./skill-service";
import {
  bundleOfExpertId,
  createExpertMarketRegistry,
  marketExpertId,
} from "../../packages/expert-market";
import { createExpertMarketService } from "./expert-market-service";
import { createSkillMarketService } from "./skill-market-service";
import { installSkillZip } from "./skill-installer";
import * as tar from "tar";
import { builderId, builderSpec } from "../../packages/custom-experts/builder";
const appId = "cn.enjiu.workbench";
let pendingShareCode = "";
function shareCodeFromArgs(argv: string[]) {
  for (const arg of argv) {
    try {
      const url = new URL(arg);
      if (url.protocol !== "enjiu:" || url.hostname !== "expert" || url.pathname !== "/install") continue;
      const code = (url.searchParams.get("code") || "").trim().toUpperCase();
      if (/^[A-Z0-9]{4,32}$/.test(code)) return code;
    } catch {}
  }
  return "";
}
pendingShareCode = shareCodeFromArgs(process.argv);
if (process.defaultApp)
  app.setAsDefaultProtocolClient("enjiu", process.execPath, [app.getAppPath()]);
else
  app.setAsDefaultProtocolClient("enjiu");
const fileToolNames = ["list_materials", "read_text", "read_excel"];
const dir = fileURLToPath(new URL(".", import.meta.url)),
  page = join(dir, "index.html");
let win: BrowserWindow,
  engine: Engine,
  experts: ExpertService,
  update: UpdateService | undefined,
  notifier: ReturnType<typeof createTaskNotifier> | undefined,
  quitting = false,
  exiting = false;
app.setAppUserModelId(appId);
function repairDevTaskbarIcon() {
  if (process.platform !== "win32" || app.isPackaged) return;
  const file = join(
      app.getPath("appData"),
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
      "Electron.lnk",
    ),
    icon = join(dir, "brand.ico");
  try {
    if (!existsSync(file) || !existsSync(icon)) return;
    const link = shell.readShortcutLink(file);
    if (link.target.toLowerCase() !== process.execPath.toLowerCase()) return;
    if (link.appUserModelId !== appId) return;
    if ((link.icon || "").toLowerCase() === icon.toLowerCase()) return;
    shell.writeShortcutLink(file, "update", {
      ...link,
      description: "恩久工作台",
      icon,
      iconIndex: 0,
    });
  } catch {
    // 开发态任务栏图标修复失败不影响启动
  }
}
app.on("before-quit", () => {
  quitting = true;
  notifier?.dispose();
});
app.on("open-url", (event, url) => {
  event.preventDefault();
  const code = shareCodeFromArgs([url]);
  if (!code) return;
  pendingShareCode = code;
  if (win && !win.isDestroyed()) win.webContents.send("expertShareCode", code);
});
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", (_event, argv) => {
    const code = shareCodeFromArgs(argv);
    if (code) {
      pendingShareCode = code;
      if (win && !win.isDestroyed()) {
        win.webContents.send("expertShareCode", code);
      }
    }
    if (win) {
      win.show();
      win.focus();
    }
  });
  app
    .whenReady()
    .then(async () => {
      const data = app.getPath("userData"),
        config = join(data, "settings.enc"),
        uiFile = join(data, "ui.json");
      const normalizeSettings = (
        raw: Partial<Settings> | null | undefined,
      ): Settings => {
        const value = raw ?? {};
        const provider =
          typeof value.provider === "string" &&
          modelProviders.some((item) => item.id === value.provider)
            ? value.provider
            : defaultProvider;
        const providers: Record<string, ProviderSettings> = {};
        if (value.providers && typeof value.providers === "object")
          for (const [id, item] of Object.entries(value.providers)) {
            if (!item || !modelProviders.some((meta) => meta.id === id))
              continue;
            providers[id] = {
              apiKey: typeof item.apiKey === "string" ? item.apiKey : "",
              baseURL: typeof item.baseURL === "string" ? item.baseURL : "",
              ...(typeof item.contextWindow === "number" &&
              Number.isFinite(item.contextWindow)
                ? { contextWindow: item.contextWindow }
                : {}),
              ...(typeof item.maxTokens === "number" &&
              Number.isFinite(item.maxTokens)
                ? { maxTokens: item.maxTokens }
                : {}),
            };
          }
        if (!providers[provider])
          providers[provider] = {
            apiKey: typeof value.apiKey === "string" ? value.apiKey : "",
            baseURL: typeof value.baseURL === "string" ? value.baseURL : "",
          };
        const active = providers[provider];
        return {
          provider,
          model:
            typeof value.model === "string" && value.model.trim()
              ? value.model
              : "deepseek-flash",
          apiKey: active.apiKey,
          baseURL: active.baseURL,
          providers,
          enterprise: "",
          token: "",
        };
      };
      const settings = (): Settings =>
        existsSync(config)
          ? normalizeSettings(
              JSON.parse(safeStorage.decryptString(readFileSync(config))),
            )
          : normalizeSettings(null);
      const accountFile = join(data, "connector-account.enc");
      const connectorService = createConnectorService(
        () => {
          try {
            return JSON.parse(safeStorage.decryptString(readFileSync(accountFile)));
          } catch {
            return null;
          }
        },
        (account) => {
          if (account === null) {
            try {
              rmSync(accountFile, { force: true });
            } catch {
              throw Error("无法删除本地登录凭据，请重试退出账号");
            }
            return;
          }
          if (!safeStorage.isEncryptionAvailable()) throw Error("Windows 凭据加密不可用");
          writeFileSync(accountFile + ".tmp", safeStorage.encryptString(JSON.stringify(account)));
          renameSync(accountFile + ".tmp", accountFile);
        },
        (url) => shell.openExternal(url),
      );
      let notification: NodeJS.Timeout | undefined;
      repairDevTaskbarIcon();
      win = new BrowserWindow({
        width: 1220,
        height: 820,
        minWidth: 800,
        minHeight: 560,
        backgroundColor: "#ffffff",
        autoHideMenuBar: true,
        title: "恩久",
        icon: join(dir, "brand.ico"),
        titleBarStyle: "hidden",
        titleBarOverlay: {
          color: "#ffffff",
          symbolColor: "#1f2124",
          height: 48,
        },
        webPreferences: {
          preload: join(dir, "preload.cjs"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      if (process.platform === "win32") {
        win.setAppDetails({
          appId,
          appIconPath: join(dir, "brand.ico"),
          appIconIndex: 0,
          relaunchCommand: app.isPackaged
            ? `"${process.execPath}"`
            : `"${process.execPath}" "${app.getAppPath()}"`,
          relaunchDisplayName: "恩久工作台",
        });
      }
      notifier = createTaskNotifier({
        dir,
        window: () => win,
        isQuitting: () => quitting || exiting,
      });
      win.on("focus", () => notifier?.onFocus());
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (e) => e.preventDefault());
      win.webContents.session.setPermissionRequestHandler((_w, _p, cb) =>
        cb(false),
      );
      experts = createExpertService(join(data, "experts"));
      const localSkills = createLocalSkills(join(data, "skills"));
      const marketRegistry = createExpertMarketRegistry(join(data, "plugins"));
      const skillPolicy = {
        catalog: { max_description: 200, max_total: 12_000 },
        disabled: new Set<string>(),
        approvalRules: {} as Record<string, unknown>,
        expiresAt: 0,
      };
      const skillCatalog = createSkillCatalog({
        localSkills,
        experts,
        market: marketRegistry,
        bundledRoots: [join(dir, "skills"), join(dir, "resources", "skills")],
        marketRoots: [join(data, "skills", "market")],
        policy: () => ({
          disabled: skillPolicy.disabled,
          approvalRules: skillPolicy.approvalRules,
        }),
      });
      const marketService = createExpertMarketService({
        request: connectorService.authenticatedJson,
        binary: connectorService.authenticatedBinary,
      });
      const skillMarketService = createSkillMarketService({
        request: connectorService.authenticatedJson,
        binary: connectorService.authenticatedBinary,
      });
      const connectorInstaller = createConnectorInstaller(join(data, "connectors"));
      const connectorMarketService = createConnectorMarketService({
        request: connectorService.authenticatedJson,
        binary: connectorService.authenticatedBinary,
      });
      const connectorRuns = new Map<string, PreparedConnectorRun>();
      const connectorVault = () => {
        const owner = connectorService.owner();
        if (!owner) throw Error("请先登录恩久账号");
        if (!safeStorage.isEncryptionAvailable()) throw Error("Windows 凭据加密不可用");
        return createConnectorVault({
          root: join(data, "connectors"),
          owner,
          protect: (value) => safeStorage.encryptString(value),
          unprotect: (value) => safeStorage.decryptString(value),
        });
      };
      const connectorRuntime = createConnectorRuntime({
        installer: connectorInstaller,
        market: connectorMarketService,
        vault: connectorVault,
      });
      const gateSnapshots = new Map<string, MarketGate>();
      const gateFile = join(data, "plugins", "expert-market-gates.json");
      try {
        if (existsSync(gateFile)) {
          const raw = JSON.parse(readFileSync(gateFile, "utf8")) as Record<string, {
            allowed?: unknown; reason?: unknown; expiresAt?: unknown; accessKind?: unknown;
          }>;
          for (const [bundle, value] of Object.entries(raw ?? {})) {
            if (!value || typeof value !== "object") continue;
            gateSnapshots.set(bundle, {
              allowed: value.allowed === true,
              reason: typeof value.reason === "string" ? value.reason : "",
              expiresAt: clampGateExpiry(Number(value.expiresAt) || 0),
              accessKind: typeof value.accessKind === "string" ? value.accessKind : undefined,
            });
          }
        }
      } catch {}
      function persistMarketGates() {
        try {
          const payload = Object.fromEntries(gateSnapshots.entries());
          const temp = gateFile + "." + process.pid + ".tmp";
          writeFileSync(temp, JSON.stringify(payload, null, 2));
          renameSync(temp, gateFile);
        } catch {}
      }
      const deviceId = (() => {
        const file = join(data, "device-id");
        try {
          if (existsSync(file)) {
            const saved = readFileSync(file, "utf8").trim();
            if (/^[a-f0-9-]{16,64}$/i.test(saved)) return saved;
          }
        } catch {}
        const created = randomUUID();
        writeFileSync(file, created);
        return created;
      })();
      const draftsFor = (id: string) => isSkillId(id) ? localSkills : experts;
      const memory = createMemoryState(join(data, "memory.json"));
      let schedules: ReturnType<typeof createScheduleService> | undefined;
      const publish = () => {
        if (win && !win.isDestroyed()) win.webContents.send("changed");
      };
      let skillPolicyLoading: Promise<typeof skillPolicy> | undefined;
      async function refreshSkillPolicy(force = false): Promise<typeof skillPolicy> {
        if (!force && skillPolicy.expiresAt > Date.now()) return skillPolicy;
        if (skillPolicyLoading) return skillPolicyLoading;
        skillPolicyLoading = (async () => {
          try {
            const config = await skillMarketService.config();
            const previous = JSON.stringify({
              disabled: [...skillPolicy.disabled],
              rules: skillPolicy.approvalRules,
              catalog: skillPolicy.catalog,
            });
            skillPolicy.catalog = config.catalog;
            skillPolicy.disabled = new Set(config.disabled);
            skillPolicy.approvalRules = config.approval_rules ?? {};
            skillPolicy.expiresAt = Date.now() + 5 * 60_000;
            if (previous !== JSON.stringify({
              disabled: [...skillPolicy.disabled],
              rules: skillPolicy.approvalRules,
              catalog: skillPolicy.catalog,
            })) publish();
          } catch {
            skillPolicy.expiresAt = Date.now() + 60_000;
          }
          return skillPolicy;
        })().finally(() => {
          skillPolicyLoading = undefined;
        });
        return skillPolicyLoading;
      }
      engine = createAgentEngine({
        data,
        documents: app.getPath("documents"),
        installation: app.isPackaged ? dirname(app.getPath("exe")) : app.getAppPath(),
        plugin: join(dir, "tools.mjs"),
        settings,
        legacyConnectors: false,
        drafts: experts,
        localSkills,
        skills: (context) => skillCatalog.list(context),
        skillConfig: () => ({
          maxDescription: skillPolicy.catalog.max_description,
          maxTotal: skillPolicy.catalog.max_total,
        }),
        connectorTool: async (run, binding, args, signal) => {
          const prepared = connectorRuns.get(run);
          if (!prepared) throw Error("连接器运行时已结束");
          return prepared.call(binding.name, args, signal);
        },
        connectorReconnect: async (_run, slug) => {
          const started = await connectorRuntime.beginOAuth(slug);
          await shell.openExternal(started.url);
          const until = Date.now() + 120_000;
          while (Date.now() < until) {
            const attempt = await connectorRuntime.finishOAuth(slug, started.id);
            if (attempt.status === "completed")
              return "连接器已重新连接，请只重试原失败操作一次。";
            if (attempt.status === "failed" || attempt.status === "cancelled" || attempt.status === "expired")
              throw Error("连接器重新授权未完成：" + attempt.status);
            await new Promise((resolve) => setTimeout(resolve, 1500));
          }
          throw Error("连接器重新授权超时，请稍后重试");
        },
        memory: () => memory.get(),
        changed: () => {
          notification ??= setTimeout(() => {
            notification = undefined;
            if (win && !win.isDestroyed()) win.webContents.send("changed");
          }, 30);
          update?.engineChanged();
        },
        finished: (task) => {
          void connectorRuns.get(task.id)?.close();
          connectorRuns.delete(task.id);
          if (schedules?.isScheduled(task.id)) requestScheduleTick();
          else notifier?.notify(task);
        },
      });
      const capabilities = createCapabilityState(
        join(data, "capabilities.json"),
        settings,
        experts,
        localSkills,
        true,
        () => marketRegistry.list(),
        () => skillCatalog.list().filter((entry) =>
          entry.source === "market" || entry.source === "project" || entry.source === "bundled"),
      );
      void refreshSkillPolicy().catch(() => undefined);
      const projects = engine.projects!;
      const usage = await storageUsage(data);
      const askRoot = join(data, "ask-space");
      await mkdir(askRoot, { recursive: true });
      const askWorkspace = await engine.workspace(askRoot, "ask");
      update = createUpdateService({
        isBusy: () => !!engine.active,
        shutdownEngine: () => engine.shutdown(),
        broadcast: (state) => {
          if (win && !win.isDestroyed())
            win.webContents.send("update", state);
        },
        willInstall: () => {
          exiting = true;
        },
        installAborted: () => {
          exiting = false;
        },
      });
      app.on("before-quit", () => {
        update?.dispose();
      });
      function handle<T extends unknown[], R>(
        name: string,
        fn: (...args: T) => R,
      ) {
        ipcMain.handle(name, (event, ...args) => {
          if (
            event.sender !== win.webContents ||
            event.senderFrame !== win.webContents.mainFrame ||
            event.senderFrame.url !== pathToFileURL(page).href
          )
            throw Error("窗口未授权");
          return fn(...(args as T));
        });
      }
      handle("agents", () => []);
      function mayReadSession(id: string) {
        const owner = engine.store.connectorOwner(id);
        return !owner || owner === connectorService.owner();
      }
      handle("state", (cursor?: { session: string; draftId?: string; after: number }) => {
        if (cursor && (typeof cursor.session !== "string" || !Number.isSafeInteger(cursor.after) || cursor.after < 0))
          throw Error("会话游标无效");
        const state = engine.store.snapshot(false);
        const sessions = state.sessions.filter((item) => mayReadSession(item.id));
        const sessionIds = new Set(sessions.map((item) => item.id));
        const runs = state.runs.filter((item) => sessionIds.has(item.session));
        const first = cursor ? runs.findIndex((run) => run.session === cursor.session) : -1;
        const visible = cursor ? runs.filter((run, index) => run.session === cursor.session ||
          (run.trial && index > first && cursor.draftId && run.draftId === cursor.draftId)) : runs;
        const artifactStates = Object.fromEntries(engine.store.db.prepare(`SELECT a.id,a.run,f.state,f.message
          FROM artifacts a LEFT JOIN artifact_files f ON f.id=a.id WHERE a.run IN (SELECT value FROM json_each(?))`)
          .all(JSON.stringify(visible.map(r=>r.id))).map(row=>[row.id,{
            state: !schedules?.canExport(String(row.run)) ? "review" : row.state || "pending", message: String(row.message || ""),
          }]));
        return { ...state, artifactStates, projects: projects.list().filter(p => p.status !== "removed"), sessions, runs, events: engine.store.eventsSince(visible.map((run) => run.id), cursor?.after ?? 0) };
      });
      handle("connectorAccount", () => connectorService.account());
      handle("connectorLogin", async (endpoint: string, user: string, password: string) => {
        if (engine.active) throw Error("请等待任务结束后切换账号");
        await connectorService.login(endpoint, user, password);
      });
      handle("connectorLogout", () => {
        if (engine.active) throw Error("请等待任务结束后退出账号");
        connectorService.logout();
      });
      handle("connectorCatalog", () => connectorService.catalog());
      handle("connectorAuthorize", () => connectorService.authorize());
      handle("connectorAttempt", (id: string) => connectorService.attempt(id));
      handle("connectorDisconnect", () => connectorService.disconnect());
      handle("connectorTest", (id: string) => connectorService.test(id));
      handle("connectorRepositories", (id: string) => connectorService.repositories(id));
      handle("connectorDocument", (id: string, repository: string) => connectorService.document(id, repository));
      const connectorRows = () =>
        connectorInstaller.list().map((item) => ({
          slug: item.slug,
          name: item.plugin.name,
          version: item.version,
          enabled: item.enabled,
          installedAt: item.installedAt,
          displayName: item.plugin.displayName,
          description: item.plugin.description,
          category: item.plugin.category,
          authType: item.plugin.auth.type,
          mcpUrl: item.plugin.mcpUrl,
          status: (() => {
            try {
              return connectorRuntime.status(item.slug);
            } catch {
              return "未登录";
            }
          })(),
        }));
      handle("connectorPlugins", () => connectorRows());
      handle("connectorMarket", (params?: Parameters<typeof connectorMarketService.list>[0]) =>
        connectorMarketService.list(params),
      );
      handle("connectorMarketDetail", (slug: string) => connectorMarketService.detail(slug));
      handle("connectorMarketConfig", () => connectorMarketService.config());
      handle("connectorMarketInstall", async (slug: string, version?: string) => {
        const owner = connectorService.owner();
        const installed = await connectorRuntime.install(String(slug), version ? String(version) : "");
        if (owner && owner === connectorService.owner()) {
          await connectorMarketService.report(installed.slug, { version: installed.version, deviceId })
            .catch(() => undefined);
        }
        return connectorRows();
      });
      handle("connectorMarketUninstall", async (slug: string) => {
        const owner = connectorService.owner();
        const removed = await connectorRuntime.uninstall(String(slug));
        if (removed && owner && owner === connectorService.owner()) {
          await connectorMarketService.report(removed.slug, { version: removed.version, deviceId, uninstall: true })
            .catch(() => undefined);
        }
        return connectorRows();
      });
      handle("connectorMarketEnable", (slug: string, enabled: boolean) => {
        connectorRuntime.setEnabled(String(slug), Boolean(enabled));
        return connectorRows();
      });
      handle("connectorOAuthStart", async (slug: string) => {
        const started = await connectorRuntime.beginOAuth(String(slug));
        await shell.openExternal(started.url);
        return started;
      });
      handle("connectorOAuthAttempt", (slug: string, id: string) =>
        connectorRuntime.finishOAuth(String(slug), String(id)),
      );
      handle("connectorOAuthDisconnect", (slug: string) =>
        connectorRuntime.disconnect(String(slug)),
      );
      handle("connectorApiKey", (slug: string, key: string) => {
        if (typeof key !== "string" || !key.trim() || key.length > 4096)
          throw Error("连接器 API Key 无效");
        const installed = connectorInstaller.get(String(slug));
        if (!installed) throw Error("连接器未安装");
        if (installed.plugin.auth.type !== "api-key")
          throw Error("该连接器不使用 API Key");
        connectorVault().setApiKey(installed.slug, key.trim());
      });
      const plaza = createPlazaService({
        request: connectorService.authenticatedJson,
        binary: connectorService.authenticatedBinary,
        owner: connectorService.owner,
        endpoint: () => connectorService.account()?.endpoint,
        copy: (value) => clipboard.writeText(value),
        selectFile: async () => {
          const picked = await dialog.showOpenDialog(win, { title: "添加知识广场文件", properties: ["openFile"] });
          if (picked.canceled || !picked.filePaths[0]) return;
          const path = picked.filePaths[0];
          const info = await stat(path);
          if (!info.isFile() || info.size > 20 * 1024 * 1024) throw Error("请选择小于 20 MB 的文件");
          const bytes = new Uint8Array(await readFile(path));
          if (bytes.length > 20 * 1024 * 1024) throw Error("请选择小于 20 MB 的文件");
          return { filename: basename(path), bytes };
        },
        saveFile: async (filename, load) => {
          if (!connectorService.owner()) throw Error("请先登录恩久账号");
          const owner = connectorService.owner();
          const cleaned = basename(filename).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
          const picked = await dialog.showSaveDialog(win, { defaultPath: cleaned || "知识广场文件" });
          if (picked.canceled || !picked.filePath) return false;
          if (owner !== connectorService.owner()) throw Error("恩久账号已变化，请重新选择文件");
          await writeFile(picked.filePath, await load());
          return true;
        },
      });
      const { prepare: preparePlaza, ...plazaActions } = plaza;
      for (const [name, action] of Object.entries(plazaActions))
        handle("plaza:" + name, action as (...args: unknown[]) => unknown);
      handle("setActiveSession", (session: string) =>
        notifier?.setActiveSession(
          typeof session === "string" ? session : "",
        ),
      );
      async function chooseFolder(title: string) {
        const result = await dialog.showOpenDialog(win,{title,properties:["openDirectory","createDirectory"]});
        return result.canceled ? undefined : result.filePaths[0];
      }
      async function openPath(path: string) {
        const error = await shell.openPath(path);
        if (error) throw Error(error);
      }
      handle("project:create",async (name: string) => {
        const path = await chooseFolder("选择项目主目录，允许读取资料并保存任务成果");
        if (path) { const p = projects.create(name,path); publish(); return p; }
      });
      handle("project:change",async (id: string,action: string,value?: string) => {
        if (action === "relocate" || action === "addFolder") {
          value = await chooseFolder(action === "relocate" ? "重新定位已有项目主目录" : "授权工作区读取此资料目录");
          if (!value) return;
        }
        if (engine.active && engine.store.db.prepare("SELECT 1 FROM sessions WHERE id=? AND projectId=?").get(engine.active.session,id))
          throw Error("请等待本工作区任务结束后再修改");
        engine.store.tx(()=>{
          projects.change(id,action,value);
          if (["archive","remove","addFolder","removeFolder","relocate"].includes(action)) {
            const reason = "工作区目录或状态已变更，请核对后恢复计划";
            engine.store.db.prepare("UPDATE schedule_plans SET state='paused',next_at=NULL,reason=?,revision=revision+1 WHERE state='active' AND json_extract(body,'$.projectId')=?").run(reason,id);
            engine.store.db.prepare("UPDATE schedule_runs SET status='cancelled',result=?,finished_at=? WHERE status='queued' AND json_extract(body,'$.projectId')=?").run(reason,Date.now(),id);
          }
        });
        publish();
      });
      handle("project:open",async (id: string)=>openPath(projects.projectPath(id)));
      handle("project:task",async (id: string)=>{
        if (!mayReadSession(id)) throw Error("当前账号无权打开此会话");
        await openPath(projects.taskDir(id)!);
      });
      handle("project:artifacts",(id: string)=>projects.artifacts(id,(s,r)=>mayReadSession(s) && !!schedules?.canExport(r)));
      handle("project:file",async (id: string,action: string)=>{
        const row = engine.store.db.prepare("SELECT a.run,a.format,r.session FROM artifacts a JOIN runs r ON r.id=a.run WHERE a.id=?").get(id);
        if (!row || !mayReadSession(String(row.session)) || !schedules?.canExport(String(row.run))) throw Error("成果尚未确认或无权访问");
        if (!["open","reveal","retry"].includes(action)) throw Error("无效的文件操作");
        if (!engine.store.db.prepare("SELECT 1 FROM artifact_files WHERE id=?").get(id)) projects.record(id,"报告",String(row.format));
        let path: string;
        try { path = await projects.publish(id); } finally { publish(); }
        if (action === "open") await openPath(path);
        if (action === "reveal") shell.showItemInFolder(path);
      });
      handle("storage:info",()=>usage.snapshot(projects.defaultRoot()));
      handle("storage:open",()=>openPath(projects.ensureDefault()));
      handle("storage:choose",async ()=>{
        const path = await chooseFolder("选择以后新建的独立任务文件存放位置");
        if (path) projects.setDefault(path);
      });
      handle("storage:clear",()=>usage.clear());
      handle("workspace", async () => {
        const r = await dialog.showOpenDialog(win, {
          properties: ["openDirectory"],
        });
        return r.canceled ? undefined : engine.workspace(r.filePaths[0]);
      });
      handle("capabilities", () => {
        void refreshSkillPolicy();
        return capabilities.catalog();
      });
      handle("setExpertHired", (id: string, hired: boolean) =>
        capabilities.setHired(String(id), hired === true),
      );
      function rememberMarketGate(bundle: string, access: {
        allowed?: boolean;
        reason?: string;
        expires_at?: string;
        access_kind?: string;
      }) {
        gateSnapshots.set(bundle, {
          allowed: Boolean(access.allowed),
          reason: String(access.reason ?? ""),
          expiresAt: gateExpiry(access.expires_at),
          accessKind: typeof access.access_kind === "string" ? access.access_kind : undefined,
        });
        persistMarketGates();
      }
      async function installMarketExpert(idOrBundle: string, version?: string) {
        const bundle = bundleOfExpertId(idOrBundle) || String(idOrBundle);
        const detail = await marketService.detail(bundle);
        const target = String(version || detail.latest_version || "");
        const meta = detail.versions.find((item) => item.semver === target) ?? detail.versions[0];
        if (!meta) throw Error("专家没有可安装的版本");
        const { bytes } = await marketService.download(bundle, meta.semver);
        const installed = await marketRegistry.install(bytes, {
          version: meta.semver,
          sha256: meta.sha256,
          fingerprint: meta.fingerprint,
          resourceId: detail.resource_id,
        });
        capabilities.setHired(installed.id, true);
        rememberMarketGate(bundle, detail.access);
        await marketService.report(bundle, { version: meta.semver, deviceId }).catch(() => undefined);
        publish();
        return capabilities.catalog();
      }
      async function packageCustomExpert(
        expertId: string,
        version: string,
      ): Promise<Uint8Array> {
        if (!/^custom-[a-f0-9]{8}$/.test(expertId))
          throw Error("只能发布通过对话创建的自建专家");
        if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version))
          throw Error("发布版本必须是 x.y.z");
        const resolved = experts.resolveExpert(expertId);
        const manifest = resolved.manifest;
        const root = join(data, "plugins", "cache", "tmp", "publish-" + randomUUID());
        const archive = root + ".tar.gz";
        try {
          await mkdir(join(root, "agents"), { recursive: true });
          await mkdir(join(root, "skills"), { recursive: true });
          await mkdir(join(root, "resources"), { recursive: true });
          const skills = Object.values(resolved.skills).map((skill) => ({
            id: skill.id,
            name: skill.name,
            version: skill.version || "1",
            tools: skill.tools,
          }));
          const plugin = {
            format: "enjiu-expert-1",
            bundle: expertId,
            version,
            displayName: manifest.name.slice(0, 60),
            profession: (manifest.category || "").slice(0, 40),
            displayDescription: manifest.description.slice(0, 5000),
            category: (manifest.category || "").slice(0, 40),
            tags: manifest.category ? [manifest.category.slice(0, 24)] : [],
            quickPrompts: manifest.samples.slice(0, 10).map((sample) => sample.slice(0, 200)),
            defaultInitPrompt: manifest.input.slice(0, 2000),
            agentName: "main",
            agents: ["main"],
            skills,
            skillRefs: manifest.skillRefs ?? [],
            permissions: {
              tools: manifest.tools,
              connectors: manifest.connectors,
              limits: manifest.limits,
            },
          };
          writeFileSync(join(root, "plugin.json"), JSON.stringify(plugin, null, 2));
          writeFileSync(join(root, "agents", "main.md"), resolved.instructions);
          const files = ["plugin.json", "agents/main.md"];
          for (const skill of Object.values(resolved.skills)) {
            await mkdir(join(root, "skills", skill.id), { recursive: true });
            writeFileSync(join(root, "skills", skill.id, "SKILL.md"), skill.instructions);
            files.push("skills/" + skill.id + "/SKILL.md");
          }
          for (const resource of manifest.resources) {
            const source = join(resolved.resourcesDir, resource.name);
            if (!existsSync(source)) continue;
            copyFileSync(source, join(root, "resources", resource.name));
            files.push("resources/" + resource.name);
          }
          await tar.c({ gzip: true, cwd: root, file: archive, portable: true }, files);
          return new Uint8Array(readFileSync(archive));
        } finally {
          rmSync(root, { recursive: true, force: true });
          rmSync(archive, { force: true });
        }
      }
      async function uninstallMarketExpert(id: string) {
        const expert = marketRegistry.resolve(String(id));
        if (engine.active?.spec.id === expert.id)
          throw Error("专家正在被任务使用，请等待任务结束后再卸载");
        const plans = schedules?.snapshot().plans.filter(
          (plan) => plan.state !== "ended" && plan.draft.expertId === expert.id,
        ) ?? [];
        if (plans.length)
          throw Error("该专家仍被定时计划引用：" + plans.map((plan) => plan.draft.name || plan.id).join("、"));
        capabilities.setHired(expert.id, false);
        marketRegistry.uninstall(expert.bundle);
        gateSnapshots.delete(expert.bundle);
        persistMarketGates();
        await marketService.report(expert.bundle, {
          version: expert.version, deviceId, uninstall: true,
        }).catch(() => undefined);
        publish();
        return capabilities.catalog();
      }
      handle("expertMarketList", (params: Record<string, unknown> = {}) =>
        marketService.list({
          q: typeof params.q === "string" ? params.q : "",
          category: typeof params.category === "string" ? params.category : "",
          sort: typeof params.sort === "string" ? params.sort : "updated",
          page: Number(params.page) || 1,
          page_size: Number(params.page_size) || 20,
        }));
      handle("expertMarketDetail", (bundle: string) => marketService.detail(String(bundle)));
      handle("expertMarketInstall", (bundle: string, version?: string) =>
        installMarketExpert(String(bundle), version ? String(version) : undefined));
      handle("expertMarketUninstall", (id: string) => uninstallMarketExpert(String(id)));
      handle("expertMarketUpdate", async (id: string) => {
        const expert = marketRegistry.resolve(String(id));
        const detail = await marketService.detail(expert.bundle);
        if (!detail.latest_version || detail.latest_version === expert.version)
          return capabilities.catalog();
        return installMarketExpert(expert.id, detail.latest_version);
      });
      handle("expertMarketCheck", async (id: string) => {
        const expert = marketRegistry.resolve(String(id));
        const detail = await marketService.detail(expert.bundle);
        return {
          id: expert.id,
          bundle: expert.bundle,
          current: expert.version,
          latest: detail.latest_version,
          available: Boolean(detail.latest_version && detail.latest_version !== expert.version),
        };
      });
      handle("expertMarketStatus", () =>
        marketRegistry.list().map((item) => ({
          id: item.id,
          bundle: item.bundle,
          version: item.version,
          fingerprint: item.fingerprint,
          resourceId: item.resourceId,
        })));
      handle("expertMarketRecommendations", (scenario?: string) =>
        marketService.recommendations(typeof scenario === "string" ? scenario : "", 6));
      handle("expertMarketShare", async (id: string) => {
        const expert = marketRegistry.resolve(String(id));
        const info = await marketService.share(expert.bundle, { version: expert.version });
        clipboard.writeText(info.code);
        return info;
      });
      handle("expertMarketResolveShare", (code: string) =>
        marketService.resolveShare(String(code)));
      handle("expertMarketPendingShare", () => {
        const code = pendingShareCode;
        pendingShareCode = "";
        return code;
      });
      const skillMarketRoot = join(data, "skills", "market");
      function installedSkillMarket() {
        if (!existsSync(skillMarketRoot)) return [] as Array<{ slug: string; version: string }>;
        const rows: Array<{ slug: string; version: string }> = [];
        for (const item of readdirSync(skillMarketRoot, { withFileTypes: true })) {
          if (!item.isDirectory() || item.name.startsWith(".")) continue;
          for (const version of readdirSync(join(skillMarketRoot, item.name), { withFileTypes: true })) {
            if (version.isDirectory() && !version.name.startsWith("."))
              rows.push({ slug: item.name, version: version.name });
          }
        }
        return rows;
      }
      handle("skillMarketList", (params: Record<string, unknown> = {}) => {
        void refreshSkillPolicy();
        return skillMarketService.list({
          q: typeof params.q === "string" ? params.q : "",
          category: typeof params.category === "string" ? params.category : "",
          sort: typeof params.sort === "string" ? params.sort : "updated",
          page: Number(params.page) || 1,
          page_size: Number(params.page_size) || 20,
        });
      });
      handle("skillMarketDetail", (slug: string) => skillMarketService.detail(String(slug)));
      handle("skillMarketConfig", async () => {
        const policy = await refreshSkillPolicy(true);
        return {
          catalog: policy.catalog,
          disabled: [...policy.disabled],
          approval_rules: policy.approvalRules,
        };
      });
      handle("skillMarketStatus", () => installedSkillMarket());
      handle("skillMarketInstall", async (slug: string, version?: string, approved = false) => {
        const policy = await refreshSkillPolicy();
        const clean = String(slug);
        if (policy.disabled.has(clean)) throw Error("该技能已被管理员停用");
        if (policy.approvalRules[clean] && approved !== true)
          throw Error("该技能需要审批后才能安装");
        const detail = await skillMarketService.detail(clean);
        const target = String(version || detail.latest_version || "");
        const meta = detail.versions.find((item) => item.semver === target) ?? detail.versions[0];
        if (!meta) throw Error("技能没有可安装的版本");
        const { bytes } = await skillMarketService.download(detail.slug, meta.semver);
        const installed = await installSkillZip({
          bytes,
          root: skillMarketRoot,
          slug: detail.slug,
          version: meta.semver,
        });
        await skillMarketService.report(detail.slug, {
          version: meta.semver,
          deviceId,
        }).catch(() => undefined);
        publish();
        return { slug: detail.slug, version: meta.semver, entry: installed };
      });
      handle("skillMarketUninstall", async (slug: string, version: string) => {
        const clean = String(slug);
        if (!/^[a-z][a-z0-9-]{2,48}$/.test(clean)) throw Error("技能标识无效");
        const targetVersion = String(version);
        if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(targetVersion)) throw Error("技能版本无效");
        const target = join(skillMarketRoot, clean, targetVersion);
        if (!existsSync(target)) return { slug: clean, version: targetVersion };
        rmSync(target, { recursive: true, force: true });
        await skillMarketService.report(clean, {
          version: targetVersion,
          deviceId,
          uninstall: true,
        }).catch(() => undefined);
        publish();
        return { slug: clean, version: targetVersion };
      });
      handle("expertMarketPublish", async (id: string, version?: string, changelog?: string) => {
        const expertId = String(id);
        const targetVersion = String(version || "1.0.0");
        const bytes = await packageCustomExpert(expertId, targetVersion);
        const result = await marketService.publish({
          bundle: expertId,
          version: targetVersion,
          changelog: String(changelog || "").slice(0, 2000),
          bytes,
        });
        return {
          bundle: result.item.bundle,
          version: result.version.semver,
          status: result.version.status,
          repeated: result.repeated,
        };
      });
      async function startCreation(message: string, service: typeof experts) {
        if (typeof message !== "string" || !message.trim()) throw Error("请输入创建需求");
        const draft = service.createDraft();
        try {
          await startTask({ requestId: randomUUID(), mode: "ask", agentId: builderId,
            builderDraftId: draft.id, prompt: message, bases: [] });
        } catch (error) {
          if (!service.getDraft(draft.id).sessionId) service.discardCreation(draft);
          throw error;
        }
        return service.getDraft(draft.id);
      }
      handle("startExpertCreation", (message: string) => startCreation(message, experts));
      handle("startSkillCreation", (message: string) => startCreation(message, localSkills));
      handle("sessionDraft", (id: string, session: string) => {
        if (!session || !mayReadSession(session)) return undefined;
        return draftsFor(id).sessionDraft(id, session);
      });
      handle("discardExpertCreation", (input: Pick<ExpertDraft, "id" | "revision" | "generation" | "sessionId">) => {
        if (!input || !/^(?:custom|skill)-[a-f0-9]{8}$/.test(input.id) || !Number.isSafeInteger(input.revision))
          throw Error("创建记录无效");
        if (engine.active?.expert?.draftId === input.id) throw Error("请等待本轮任务结束");
        if (input.sessionId && !mayReadSession(input.sessionId)) throw Error("当前账号无权操作该会话");
        const service = draftsFor(input.id);
        const draft = service.getDraft(input.id);
        service.discardCreation(input);
        if (draft.sessionId) {
          const turn = engine.store.db.prepare(
            "SELECT id FROM runs WHERE session=? AND draftId=? AND trial=0 ORDER BY rowid DESC LIMIT 1",
          ).get(draft.sessionId, draft.id) as { id: string } | undefined;
          if (turn) engine.store.emit(turn.id, "expert.discarded", "已放弃本次创建。");
        }
      });
      handle("createSkillDraft", () => localSkills.createDraft());
      handle("skillPackage", async (action: string, id?: string) => {
        if (action === "import" || action === "import-directory") {
          const picked = await dialog.showOpenDialog(win, {
            properties: action === "import-directory" ? ["openDirectory"] : ["openFile"],
            filters: [{ name: "技能包或 SKILL.md", extensions: ["json", "md"] }],
          });
          if (!picked.canceled && picked.filePaths[0]) localSkills.importPackage(picked.filePaths[0]);
        } else if (action === "export" && id) {
          const picked = await dialog.showSaveDialog(win, {
            defaultPath: id + ".skill.json", filters: [{ name: "恩久技能包", extensions: ["json"] }],
          });
          if (!picked.canceled && picked.filePath) localSkills.exportPackage(id, picked.filePath);
        } else if (id && (action === "install" || action === "disable" || action === "enable")) {
          localSkills.setInstalled(id, action !== "disable");
        } else if (id && action === "uninstall") {
          if (engine.usesLocalSkill(id))
            throw Error("技能正在被任务使用，请等待任务结束后再卸载");
          localSkills.uninstall(id);
        } else {
          throw Error("技能操作无效");
        }
        return capabilities.catalog();
      });
      handle("skillDependents", (id: string) => {
        const skillId = String(id);
        return {
          experts: capabilities.catalog().experts
            .filter((expert) => expert.skillRefs?.some((ref) => ref.id === skillId))
            .map((expert) => expert.name),
          schedules: (schedules?.snapshot().plans ?? [])
            .filter((plan) => plan.draft.skills.some((key) => parseSkillKey(key)?.[1] === skillId))
            .map((plan) => plan.draft.name),
        };
      });
      handle("expertDraft", (id: string) => draftsFor(String(id)).getDraft(String(id)));
      handle("saveExpertDraft", (value: {
        id?: unknown;
        revision?: unknown;
        patch?: unknown;
      }) => {
        if (
          !value ||
          typeof value.id !== "string" ||
          !Number.isSafeInteger(value.revision) ||
          !value.patch ||
          typeof value.patch !== "object" ||
          Array.isArray(value.patch)
        )
          throw Error("草稿保存参数无效");
        return draftsFor(value.id).saveDraft(
          value.id,
          Number(value.revision),
          value.patch as ExpertDraftPatch,
        );
      });
      handle("addExpertResource", async (id: string) => {
        const draft = draftsFor(String(id)).getDraft(String(id));
        const picked = await dialog.showOpenDialog(win, {
          title: "添加专家模板或样例",
          properties: ["openFile"],
          filters: [
            {
              name: "模板或样例",
              extensions: ["docx", "md", "txt"],
            },
          ],
        });
        if (picked.canceled || !picked.filePaths[0]) return undefined;
        return draftsFor(draft.id).addResource(draft.id, picked.filePaths[0]);
      });
      handle("removeExpertResource", (id: string, name: string) =>
        draftsFor(String(id)).removeResource(String(id), String(name)),
      );
      handle("enableExpert", (value: { id?: unknown; revision?: unknown }) => {
        if (
          !value ||
          typeof value.id !== "string" ||
          !Number.isSafeInteger(value.revision)
        )
          throw Error("启用参数无效");
        const skill = isSkillId(value.id);
        const service = draftsFor(value.id);
        const draft = service.getDraft(value.id);
        if (skill && (draft.skillRefs?.length || draft.skills.length))
          throw Error("独立技能不能包含其他技能");
        for (const ref of draft.skillRefs ?? []) {
          if (!localSkills.isInstalled(ref.id)) throw Error("引用技能未安装：" + ref.id);
        }
        const result = service.enableDraft(value.id, Number(value.revision));
        if (skill) localSkills.setInstalled(value.id, true);
        else capabilities.setHired(value.id, true);
        if (result.draft.sessionId) {
          const turn = engine.store.db.prepare(
            "SELECT id FROM runs WHERE session=? AND draftId=? AND trial=0 ORDER BY rowid DESC LIMIT 1",
          ).get(result.draft.sessionId, result.draft.id) as { id: string } | undefined;
          const ref = result.draft.id + ":v" + result.version;
          const logged = engine.store.db.prepare(
            "SELECT 1 FROM events WHERE type='expert.enabled' AND ref=? LIMIT 1",
          ).get(ref);
          if (turn && !logged)
            engine.store.emit(turn.id, "expert.enabled",
              (skill ? "已安装技能「" : "已启用专家「") + result.draft.name + "」 · v" + result.version + (skill ? "，可在「我的技能」使用。" : "，可在「我的专家」使用。"), ref);
        }
        return { draft: result.draft, catalog: capabilities.catalog() };
      });
      async function prepareConnectorRun(input: Start) {
        if (!input.connectorSelections?.length) return undefined;
        if (input.builderDraftId || input.trialDraftId || input.trialSkillDraftId)
          throw Error("创建和试运行不能使用连接器");
        return connectorRuntime.prepareRun(
          input.connectorSelections.map((item) => ({
            slug: item.slug,
            tools: item.tools ?? [],
          })),
        );
      }

      function connectorRunFields(prepared?: PreparedConnectorRun) {
        if (!prepared) return {};
        const status = new Map(
          prepared.status().map((item) => [item.slug, item]),
        );
        for (const item of connectorInstaller.list()) {
          if (status.has(item.slug)) continue;
          let value = "未登录";
          try {
            value = connectorRuntime.status(item.slug);
          } catch {}
          status.set(item.slug, {
            slug: item.slug,
            name: item.plugin.displayName,
            status: value,
          });
        }
        return {
          connectorTools: [
            ...prepared.tools.map((tool) => ({
              name: tool.name,
              connectorSlug: tool.connectorSlug,
              toolName: tool.toolName,
              description: tool.description,
              inputSchema: tool.inputSchema,
              requiresApproval: tool.requiresApproval,
            })),
            {
              name: "connector_reconnect",
              connectorSlug: "",
              toolName: "reconnect",
              requiresApproval: false,
            },
          ],
          connectorStatus:
            "<connector-status>\n" +
            [...status.values()]
              .map((item) => item.slug + " " + item.name + ": " + item.status)
              .join("\n") +
            "\n" +
            "For an upstream authentication failure only, call connector_reconnect with the connector slug, then retry the original failed operation once. Do not reconnect on network errors, timeouts, 5xx, disabled connectors, or business permission errors.\n" +
            "</connector-status>",
        };
      }

      async function startTask(input: Start, scheduled?: ScheduledExecution) {
        if (input.session && !mayReadSession(input.session)) throw Error("当前恩久账号无权打开此会话");
        input = {...input, projectId: engine.store.projectFor(input)};
        if (input.projectId) {
          if (input.builderDraftId || input.trialDraftId || input.trialSkillDraftId) throw Error("创建和试运行使用独立测试资料");
          try { projects.ready(input.projectId); }
          catch (error) {
            if (scheduled) throw new ScheduleAuthorizationError(String(error));
            throw error;
          }
        }
        if (input.bases?.length || input.connectors?.some((id) => id === "enterprise-knowledge" || id === "web-sites"))
          throw Error("旧版连接器已下线，请在能力扩展选择 OAuth 连接器");
        if (input.plazaRefs?.length && (input.builderDraftId || input.trialDraftId || input.trialSkillDraftId))
          throw Error("草稿阶段不接收知识广场引用，请先启用专家或技能");
        if (input.connectorSelection && input.builderDraftId)
          throw Error("能力创建会话不接收外部资料");
        const managed = await (async () => {
          if (!input.connectorSelection) return;
          try { return await connectorService.prepare(input.connectorSelection); }
          catch (error) {
            if (scheduled && error instanceof Error && /授权|断开|登录|账号|停用/.test(error.message))
              throw new ScheduleAuthorizationError(error.message);
            throw error;
          }
        })();
        const knowledge = input.plazaRefs?.length ? await preparePlaza(input.plazaRefs) : undefined;
        if ((managed && managed.owner !== connectorService.owner()) || (knowledge && knowledge.owner !== connectorService.owner()))
          throw Error("恩久账号已变化，请重试");
        if (update?.blocked)
          throw Error("已安排更新，任务结束后将自动重启，暂不能开始新任务");
        const mode = input.mode === "ask" ? "ask" : "do";

        if (input.builderDraftId) {
          const service = draftsFor(String(input.builderDraftId));
          const draft = service.getOpenDraft(String(input.builderDraftId));
          if (input.session && input.session !== draft.sessionId)
            throw Error("此会话未绑定该专家草稿");
          const run = engine.start(
            {
              ...input,
              agentId: builderId,
              expertId: builderId,
              expertVersion: "builder",
              expertKind: "builtin",
              mode: "ask",
              workspace: askWorkspace,
              fileAccess: false,
              skills: [],
              connectors: [],
              bases: [],
              trial: false,
              builderDraftId: draft.id,
              draftRevision: draft.revision,
            },
            {
              spec: builderSpec(isSkillId(draft.id), true),
              version: "builder",
              kind: "builder",
              builder: true,
              draftId: draft.id,
              draftRevision: draft.revision,
            },
          );
          const row = engine.store.db
            .prepare("SELECT session FROM runs WHERE id=?")
            .get(run) as { session?: string } | undefined;
          if (row?.session) service.bindSession(draft.id, row.session);
          return run;
        }

        if (input.trialDraftId) {
          const draft = experts.getDraft(String(input.trialDraftId));
          if (!draft.instructions.trim())
            throw Error("请先填写工作指令再试运行");
          if (
            input.draftRevision !== undefined &&
            input.draftRevision !== draft.revision
          )
            throw Error("草稿已更新，请刷新后再试运行");
          if (!input.workspace)
            throw Error("请选择存放测试材料的文件夹后再试运行");
          const skills = input.skills ?? draft.skills.map((skill) => skill.id);
          const connectors = managed ? ["github"] : input.connectors ?? draft.connectors;
          const resolved = experts.resolveDraft(draft.id);
          return engine.start(
            {
              ...input,
              agentId: draft.id,
              expertId: draft.id,
              expertVersion: "draft",
              expertKind: "custom",
              mode: "do",
              trial: true,
              skills,
              connectors,
              workspace: input.workspace,
              fileAccess: true,
              draftRevision: draft.revision,
            },
            {
              spec: {
                id: draft.id,
                name: draft.name || "未命名专家",
                prompt: draft.instructions,
                tools: draft.tools,
                limits: draft.limits,
              },
              version: "draft",
              kind: "custom",
              skillRefs: draft.skillRefs,
              skillDocs: resolved.skills,
              skillTools: resolved.skillTools,
              resources: draft.resources,
              resourceFile: (name) => experts.resourceFile(draft.id, name).path,
              draftId: draft.id,
              draftRevision: draft.revision,
              trial: true,
            },
            managed,
          );
        }

        const requested = input.expertId ?? input.agentId;
        const before = input.session ? engine.store.sessionExpertState({ ...input }) : undefined;
        if (before && requested && before.agentId !== requested &&
            (before.agentId === builderId || requested === builderId))
          throw Error("专家创建会话不能切换助手");
        const expertId = requested ?? before?.agentId;
        if (!expertId) {
          const spec = {
            id: "",
            name: "通用任务",
            prompt:
              "你是恩久桌面工作台的通用任务助手。按用户要求直接完成任务；需要资料时使用本轮可用工具，无法确认的信息要明确说明，不要声称拥有未授权的能力。",
            tools: [],
            limits: { timeoutSeconds: 900, maxToolCalls: 48 },
          };
          const workspace = input.workspace || askWorkspace;
          const prepared = await prepareConnectorRun(input);
          try {
            const run = engine.start(
              {
                ...input,
                ...connectorRunFields(prepared),
                agentId: "",
                expertId: undefined,
                expertVersion: "",
                expertKind: "builtin",
                skills: input.skills,
                connectors: managed ? ["github"] : input.connectors,
                trial: false,
                mode,
                workspace,
                fileAccess:
                  !!input.projectId ||
                  engine.store.workspaceKind(workspace) !== "ask",
              },
              { spec, version: "", kind: "builtin" },
              managed,
              scheduled,
              knowledge,
            );
            if (prepared) connectorRuns.set(run, prepared);
            return run;
          } catch (error) {
            await prepared?.close();
            throw error;
          }
        }
        const switching = Boolean(before && requested && before.agentId !== expertId);
        const enabled = experts
          .listEnabled()
          .find((item) => item.manifest.id === expertId);
        const market = enabled
          ? undefined
          : marketRegistry.list().find((item) => item.id === expertId);
        if (!enabled && !market)
          throw Error("专家不存在或未安装");
        let version = enabled ? enabled.version : market!.version;
        if (input.session && !switching) {
          const bound = engine.store.sessionExpertVersion({
            ...input,
            expertVersion: input.expertVersion,
          });
          if (
            input.expertVersion &&
            bound &&
            bound !== "builder" &&
            input.expertVersion !== bound
          )
            throw Error("已有会话绑定专家版本 v" + bound);
          if (bound && bound !== "builder") version = bound;
        }
        const skills =
          input.skills ??
          (input.session
            ? undefined
            : enabled
              ? enabled.manifest.skills.map((skill) => skill.id)
              : market!.skills.map((skill) => skill.id));
        const connectors =
          (managed ? ["github"] : input.connectors) ??
          (input.session
            ? undefined
            : enabled
              ? enabled.manifest.connectors
              : market!.connectors);
        if (!capabilities.isHired(expertId))
          throw Error("该专家已解聘，请先在能力扩展中重新聘用");
        if (market) {
          let gate = gateSnapshots.get(market.bundle);
          if (needsAuthorize(gate)) {
            try {
              const checked = await marketService.authorize(market.bundle, deviceId);
              rememberMarketGate(market.bundle, checked);
              gate = gateSnapshots.get(market.bundle);
            } catch {
              throw Error("无法确认专家「" + market.name + "」的授权状态，请检查网络后重试");
            }
          }
          if (!gateAllows(gate))
            throw Error("专家「" + market.name + "」暂不可用：" + (gate?.reason || "授权已失效"));
        }
        const resolved = enabled
          ? experts.resolveExpert(expertId, version)
          : (() => {
              const item = marketRegistry.resolve(market!.id, version);
              return {
                version: item.version,
                instructions: item.agentMd,
                dir: item.dir,
                promptPath: item.promptPath,
                skills: Object.fromEntries(item.skills.map((skill) => [skill.id, skill])),
                skillTools: Object.fromEntries(item.skills.map((skill) => [skill.id, skill.tools])),
                resources: item.resources,
                manifest: {
                  name: item.name,
                  description: item.description,
                  connectors: item.connectors,
                  tools: item.tools,
                  limits: item.limits,
                  skillRefs: item.skillRefs,
                },
              };
            })();
        const spec = {
          id: expertId,
          name: resolved.manifest.name,
          prompt: resolved.instructions,
          tools: resolved.manifest.tools,
          limits: resolved.manifest.limits,
        };
        version = resolved.version;
        const usesFiles = spec.tools.some((tool) =>
          fileToolNames.includes(tool),
        );
        const workspace =
          input.workspace ||
          (input.projectId || spec.tools.some(tool => tool === "create_report" || tool === "create_word_report") || mode === "ask" || managed || scheduled || knowledge || !usesFiles
            ? askWorkspace
            : undefined);
        if (!workspace)
          throw Error("请选择存放资料文件夹后再开始");
        const previousName =
          switching && before
            ? capabilities.catalog().experts.find((item) => item.id === before.agentId)?.name ??
              before.agentId
            : "";
        const promptPath = "promptPath" in resolved ? resolved.promptPath : undefined;
        const pluginPath = market ? market.dir : resolved.dir;
        const selection = {
          id: expertId,
          name: spec.name,
          marketplace: market ? "experts" : "my-experts",
          pluginPath,
          promptFile: promptPath,
          prompt: resolved.instructions,
          previous:
            switching && before
              ? { id: before.agentId, name: previousName }
              : undefined,
        };
        const context = {
          spec,
          version,
          kind: "custom" as const,
          selection,
          skillRefs: resolved.manifest.skillRefs,
          skillDocs: resolved.skills,
          skillTools: resolved.skillTools,
          resources: resolved.resources,
          resourceFile: (name: string) =>
            market
              ? marketRegistry.resourceFile(market.id, name, version)
              : experts.resourceFile(expertId, name, version).path,
        };
        const prepared = await prepareConnectorRun(input);
        try {
          const run = engine.start(
            {
              ...input,
              ...connectorRunFields(prepared),
              agentId: expertId,
              expertId,
              expertVersion: context.version,
              expertKind: context.kind,
              skills,
              connectors,
              trial: false,
              mode,
              workspace,
              fileAccess: !!input.projectId || engine.store.workspaceKind(workspace) !== "ask",
            },
            context,
            managed,
            scheduled,
            knowledge,
          );
          if (prepared) connectorRuns.set(run, prepared);
          return run;
        } catch (error) {
          await prepared?.close();
          throw error;
        }
      }
      handle("start", (input: Start) => startTask(input));

      function validateSchedule(draft: ScheduleDraft) {
        const expert = capabilities.catalog().experts.find((item) => item.id === draft.expertId);
        if (!expert) throw Error("定时计划引用的专家不存在");
        if (!expert.hired) throw Error("专家「" + expert.name + "」已解聘，请重新聘用后恢复计划");
        if (draft.projectId) {
          try { projects.ready(draft.projectId); } catch (error) { throw new ScheduleAuthorizationError(String(error)); }
        }
        if (draft.workspace && engine.store.workspaceKind(draft.workspace) !== "files")
          throw Error("请选择有效的本地资料文件夹");
        for (const key of draft.skills) {
          const parsed = parseSkillKey(key);
          if (!parsed) continue;
          const [, id] = parsed;
          if (!localSkills.isInstalled(id)) {
            const name = localSkills.listEnabled().find((item) => item.manifest.id === id)?.manifest.name ?? id;
            throw Error("定时计划使用的技能「" + name + "」未安装或已停用，请更新计划");
          }
        }
        const custom = experts.listEnabled().find((item) => item.manifest.id === draft.expertId);
        for (const ref of custom?.manifest.skillRefs ?? []) {
          if (ref.loading === "required" && !localSkills.isInstalled(ref.id))
            throw Error("专家「" + expert.name + "」的必用技能未安装或已停用，请重新启用技能");
        }
        const marketExpert = marketRegistry.list().find((item) => item.id === draft.expertId);
        for (const ref of marketExpert?.skillRefs ?? []) {
          if (ref.loading === "required" && !localSkills.isInstalled(ref.id))
            throw Error("专家「" + expert.name + "」的必用技能未安装或已停用，请重新启用技能");
        }
      }
      let tray: Tray | undefined;
      const scheduleNotifications = new Set<Notification>();
      function requestScheduleTick() {
        if (!quitting && !exiting) void schedules?.tick().catch((error) => console.error("定时工作处理失败", error));
      }
      function showWindow() {
        if (win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
      function publishReports(run: string) {
        if (!schedules?.canExport(run)) return;
        for (const row of engine.store.db.prepare("SELECT a.id,r.session FROM artifacts a JOIN artifact_files f ON f.id=a.id JOIN runs r ON r.id=a.run WHERE a.run=? AND f.state='pending'").all(run)) {
          if (mayReadSession(String(row.session))) void projects.publish(String(row.id)).then(publish, publish);
        }
      }
      schedules = createScheduleService({
        publishArtifacts: publishReports,
        db: engine.store.db,
        owner: connectorService.owner,
        busy: () => !!engine.active || !!update?.blocked || quitting || exiting,
        validate: validateSchedule,
        start: (input, intensity) => startTask(input, { owner: connectorService.owner(), intensity }),
        cancel: (id) => engine.cancel(id),
        changed: publish,
        notify: ({ title, text, session }) => {
          if (!Notification.isSupported() || exiting || quitting) return;
          const notice = new Notification({ title, body: text, icon: join(dir, "brand.png") });
          scheduleNotifications.add(notice);
          notice.on("close", () => scheduleNotifications.delete(notice));
          notice.on("click", () => {
            scheduleNotifications.delete(notice);
            showWindow();
            if (title !== "产出待确认" && session && mayReadSession(session)) win.webContents.send("open-session", session);
            else win.webContents.send("open-schedules");
          });
          notice.show();
        },
      });
      for (const row of engine.store.db.prepare("SELECT DISTINCT a.run FROM artifact_files f JOIN artifacts a ON a.id=f.id WHERE f.state='pending'").all())
        publishReports(String(row.run));
      const scheduleTimer = setInterval(requestScheduleTick, 5_000);
      powerMonitor.on("resume", requestScheduleTick);
      app.on("before-quit", () => {
        clearInterval(scheduleTimer);
        powerMonitor.removeListener("resume", requestScheduleTick);
        schedules?.dispose();
        tray?.destroy();
        for (const notice of scheduleNotifications) notice.close();
        scheduleNotifications.clear();
      });
      handle("schedules", schedules.snapshot);
      handle("saveSchedule", schedules.save);
      handle("pauseSchedule", schedules.pause);
      handle("removeSchedule", schedules.remove);
      handle("runSchedule", (id: string) => {
        const entry = schedules!.runNow(id); requestScheduleTick(); return entry;
      });
      handle("retrySchedule", (id: string) => {
        const entry = schedules!.retry(id); requestScheduleTick(); return entry;
      });
      handle("reviewSchedule", schedules.review);
      handle("readScheduleRun", schedules.markRead);
      handle("scheduleDefaults", schedules.saveDefaults);
      handle("saveScheduleTemplate", schedules.saveTemplate);
      handle("exportScheduleLog", async () => {
        const saved = await dialog.showSaveDialog(win, {
          defaultPath: "定时工作执行记录.csv", filters: [{ name: "CSV", extensions: ["csv"] }],
        });
        if (saved.canceled || !saved.filePath) return false;
        await writeFile(saved.filePath, scheduleRecordsCsv(schedules!.snapshot().runs), "utf8");
        return true;
      });
      handle("cancel", (id: string) => engine.cancel(id));
      handle("answer", (run: string, id: string, value: string) =>
        engine.answer(run, id, value),
      );
      const cleanBaseURL = (value: unknown) => {
        const text =
          typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
        if (!text) return "";
        let url: URL;
        try {
          url = new URL(text);
        } catch {
          throw Error("Base URL 格式无效");
        }
        if (url.protocol !== "https:" && url.protocol !== "http:")
          throw Error("Base URL 只支持 http 或 https");
        if (url.username || url.password) throw Error("Base URL 不能包含凭据");
        return url.href.replace(/\/+$/, "");
      };
      handle("settings", () => {
        const s = settings();
        return {
          ...s,
          apiKey: "",
          token: "",
          providers: Object.fromEntries(
            Object.entries(s.providers ?? {}).map(([id, item]) => [
              id,
              { ...item, apiKey: "", hasKey: Boolean(item.apiKey) },
            ]),
          ),
        };
      });
      handle("configure", (next: Settings) => {
        if (engine.active) throw Error("请等待任务结束后修改设置");
        if (
          !next ||
          typeof next.model !== "string" ||
          typeof next.provider !== "string" ||
          next.model.length > 200 ||
          !next.model.trim()
        )
          throw Error("设置格式无效");
        const provider = next.provider.trim();
        if (!modelProviders.some((item) => item.id === provider))
          throw Error("未知的模型服务商");
        if (!safeStorage.isEncryptionAvailable())
          throw Error("Windows 凭据加密不可用");
        const old = settings();
        const providers: Record<string, ProviderSettings> = {
          ...old.providers,
        };
        const incoming = next.providers;
        if (incoming && typeof incoming === "object")
          for (const [id, item] of Object.entries(incoming)) {
            if (!item || !modelProviders.some((meta) => meta.id === id))
              continue;
            const previous = providers[id];
            providers[id] = {
              apiKey:
                typeof item.apiKey === "string" && item.apiKey
                  ? item.apiKey
                  : (previous?.apiKey ?? ""),
              baseURL: cleanBaseURL(item.baseURL),
              ...(typeof item.contextWindow === "number" &&
              Number.isFinite(item.contextWindow) &&
              item.contextWindow > 0
                ? { contextWindow: Math.floor(item.contextWindow) }
                : {}),
              ...(typeof item.maxTokens === "number" &&
              Number.isFinite(item.maxTokens) &&
              item.maxTokens > 0
                ? { maxTokens: Math.floor(item.maxTokens) }
                : {}),
            };
          }
        if (typeof next.apiKey === "string" && next.apiKey)
          providers[provider] = {
            ...(providers[provider] ?? { apiKey: "", baseURL: "" }),
            apiKey: next.apiKey,
          };
        const active = providers[provider];
        if (!active) throw Error("设置格式无效");
        if (providerMeta(provider).custom && !active.baseURL)
          throw Error("自定义模型服务需要填写 Base URL");
        if (active.baseURL.length > 2000) throw Error("Base URL 过长");
        const merged: Settings = {
          provider,
          model: next.model.trim(),
          apiKey: active.apiKey,
          baseURL: active.baseURL,
          providers,
          enterprise: "",
          token: "",
        };
        writeFileSync(
          config + ".tmp",
          safeStorage.encryptString(JSON.stringify(merged)),
        );
        renameSync(config + ".tmp", config);
      });
      handle("memory", () => memory.get());
      handle("setMemoryEnabled", (enabled: boolean) =>
        memory.setEnabled(enabled === true),
      );
      handle("addMemory", (text: string) => memory.add(String(text)));
      handle("removeMemory", (id: string) => memory.remove(String(id)));
      handle("exportReport", async (id: string) => {
        const row = engine.store.db
          .prepare("SELECT a.format,a.content,r.session,r.id AS run_id FROM artifacts a JOIN runs r ON r.id=a.run WHERE a.id=?")
          .get(id);
        if (!row || !mayReadSession(String(row.session))) throw Error("报告不存在");
        if (!schedules?.canExport(String(row.run_id))) throw Error("请先在定时工作中确认此产出");
        const word = row.format === "docx";
        const saved = await dialog.showSaveDialog(win, {
          defaultPath: word ? "报价审核报告.docx" : "分析报告.md",
          filters: [
            {
              name: word ? "Word" : "Markdown",
              extensions: [word ? "docx" : "md"],
            },
          ],
        });
        if (!saved.canceled && saved.filePath)
          await writeFile(
            saved.filePath,
            word ? await wordReport(String(row.content)) : String(row.content),
          );
      });
      handle("update", () => update!.snapshot());
      handle("checkUpdate", () => update!.check(true));
      handle("installUpdate", (mode: UpdateMode) => update!.install(mode));
      handle("cancelScheduledUpdate", () => update!.cancelScheduled());
      handle("uiState", () => readSelection(uiFile));
      handle("rememberUi", (value: UiSelection) => {
        try {
          writeSelection(uiFile, value);
        } catch {}
      });
      function quitDesktop() {
        if (
          engine.active &&
          dialog.showMessageBoxSync(win, {
            type: "question",
            message: "任务仍在运行，要停止并退出吗？",
            buttons: ["继续工作", "停止并退出"],
            defaultId: 0,
            cancelId: 0,
          }) !== 1
        )
          return;
        exiting = true;
        schedules?.dispose();
        void engine.shutdown().finally(() => app.quit());
      }
      win.on("close", (event) => {
        if (exiting || quitting) return;
        event.preventDefault();
        if (!schedules?.hasWork()) {
          quitDesktop();
          return;
        }
        if (!tray) {
          tray = new Tray(join(dir, "brand.ico"));
          tray.setToolTip("恩久 · 定时工作");
          tray.setContextMenu(Menu.buildFromTemplate([
            { label: "打开恩久", click: showWindow },
            { label: "定时工作", click: () => { showWindow(); win.webContents.send("open-schedules"); } },
            { label: "退出恩久", click: quitDesktop },
          ]));
          tray.on("double-click", showWindow);
        }
        win.hide();
      });
      await win.loadFile(page);
      requestScheduleTick();
      if (!app.isPackaged) {
        let reloadTimer: NodeJS.Timeout | undefined;
        const devWatcher = watch(dir, (_event, file) => {
          const name = String(file ?? "");
          if (
            !/^(app\.js|app\.css|index\.html|brand\.png|web-prompt\.html|web-prompt\.css|web-prompt\.js)$/.test(
              name,
            )
          )
            return;
          clearTimeout(reloadTimer);
          reloadTimer = setTimeout(() => {
            if (win && !win.isDestroyed()) win.webContents.reloadIgnoringCache();
          }, 150);
        });
        app.on("before-quit", () => {
          clearTimeout(reloadTimer);
          devWatcher.close();
        });
      }
      try {
        update.start();
      } catch (error) {
        console.error("更新服务启动失败", error);
      }
    })
    .catch((e) => {
      dialog.showErrorBox("工作台启动失败", String(e));
      app.exit(1);
    });
}
