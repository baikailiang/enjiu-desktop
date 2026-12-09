import {
  BrowserWindow,
  ipcMain,
  type IpcMainInvokeEvent,
} from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  WebCredentialRequest,
  WebTakeoverRequest,
} from "../../packages/agent-engine/web";

interface PromptResult {
  action: "login" | "continue" | "cancel";
  username?: string;
  password?: string;
}

interface ActivePrompt {
  window: BrowserWindow;
  mode: "credentials" | "takeover";
  done: boolean;
  submitted: boolean;
  resolve: (result: PromptResult | undefined) => void;
  detach: () => void;
}

export interface WebPrompts {
  credentials: (
    request: WebCredentialRequest,
  ) => Promise<{ username: string; password: string } | undefined>;
  takeover: (request: WebTakeoverRequest) => Promise<boolean>;
  /** 从待处理列表或通知回到网页人工操作时，把已打开的窗口恢复到前台。 */
  reveal: () => boolean;
  dispose: () => void;
}

export function createWebPrompts(options: {
  dir: string;
  parent: BrowserWindow;
}): WebPrompts {
  let active: ActivePrompt | undefined;
  let disposed = false;
  let promptQueue = Promise.resolve();
  const page = join(options.dir, "web-prompt.html");
  const pageUrl = pathToFileURL(page).href;

  function finish(result: PromptResult | undefined, current = active) {
    if (!current || active !== current || current.done) return;
    current.done = true;
    active = undefined;
    current.detach();
    if (!current.window.isDestroyed()) current.window.destroy();
    current.resolve(result);
  }

  function onResult(
    event: IpcMainInvokeEvent,
    payload: unknown,
  ): { ok?: true; error?: string } {
    const current = active;
    if (
      !current ||
      current.done ||
      current.submitted ||
      event.sender !== current.window.webContents ||
      event.senderFrame !== current.window.webContents.mainFrame ||
      event.senderFrame.url.split("?")[0] !== pageUrl
    )
      return { error: "窗口未授权" };
    if (!payload || typeof payload !== "object")
      return { error: "凭据格式无效" };
    const row = payload as Record<string, unknown>;
    const action = typeof row.action === "string" ? row.action : "";
    if (action === "cancel") {
      finish(undefined);
      return { ok: true };
    }
    if (current.mode === "credentials") {
      if (action !== "login") return { error: "提交方式无效" };
      const username =
          typeof row.username === "string" ? row.username.trim() : "",
        password = typeof row.password === "string" ? row.password : "";
      if (!username || username.length > 300)
        return { error: "请填写有效的账号" };
      if (!password || password.length > 2000)
        return { error: "请填写有效的密码" };
      current.submitted = true;
      setTimeout(() => finish({ action: "login", username, password }, current), 30);
      return { ok: true };
    }
    if (action !== "continue") return { error: "提交方式无效" };
    current.submitted = true;
    setTimeout(() => finish({ action: "continue" }, current), 30);
    return { ok: true };
  }

  ipcMain.handle("web-prompt:result", onResult);

  async function openWindow(
    mode: "credentials" | "takeover",
    request: {
      origin: string;
      pageOrigin?: string;
      title: string;
      reason?: string;
      signal: AbortSignal;
    },
  ): Promise<PromptResult | undefined> {
    if (disposed || request.signal.aborted) return undefined;
    const window = new BrowserWindow({
      width: 470,
      height: mode === "credentials" ? 500 : 340,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      parent: options.parent,
      modal: false,
      show: false,
      autoHideMenuBar: true,
      title: mode === "credentials" ? "网页助手 · 登录" : "网页助手 · 人工验证",
      backgroundColor: "#ffffff",
      webPreferences: {
        preload: join(options.dir, "web-prompt-preload.cjs"),
        partition: "steplume-web-prompt",
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
        spellcheck: false,
      },
    });
    window.removeMenu();
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_w, _p, cb) =>
      cb(false),
    );
    window.webContents.session.setPermissionCheckHandler(() => false);
    let prompt: ActivePrompt;
    const result = new Promise<PromptResult | undefined>((resolve) => {
      const abort = () => finish(undefined, prompt);
      active = prompt = {
        window,
        mode,
        done: false,
        submitted: false,
        resolve,
        detach: () => request.signal.removeEventListener("abort", abort),
      };
      request.signal.addEventListener("abort", abort, { once: true });
      window.on("closed", abort);
      window.once("ready-to-show", () => {
        if (!window.isDestroyed()) {
          window.show();
          window.focus();
        }
      });
    });
    try {
      await window.loadFile(page, {
        query: {
          mode,
          origin: request.origin.slice(0, 300),
          pageOrigin: (request.pageOrigin ?? "").slice(0, 300),
          title: request.title.slice(0, 300),
          reason: (request.reason ?? "").slice(0, 300),
        },
      });
    } catch {
      finish(undefined, prompt!);
    }
    return result;
  }
  async function open(mode: Parameters<typeof openWindow>[0], request: Parameters<typeof openWindow>[1]) {
    if (disposed || request.signal.aborted) return undefined;
    const next = promptQueue.then(() => openWindow(mode, request));
    promptQueue = next.then(() => {}, () => {});
    let abort!: () => void;
    const cancelled = new Promise<undefined>(resolve => {
      abort = () => resolve(undefined);
      request.signal.addEventListener("abort", abort, { once: true });
    });
    try { return await Promise.race([next, cancelled]); }
    finally { request.signal.removeEventListener("abort", abort); }
  }

  return {
    credentials: async (request) => {
      const result = await open("credentials", request);
      return result?.action === "login"
        ? {
            username: result.username ?? "",
            password: result.password ?? "",
          }
        : undefined;
    },
    takeover: async (request) => {
      const result = await open("takeover", request);
      return result?.action === "continue";
    },
    reveal: () => {
      const current = active;
      if (!current || current.done || current.window.isDestroyed()) return false;
      if (current.window.isMinimized()) current.window.restore();
      current.window.show();
      current.window.focus();
      return true;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      ipcMain.removeHandler("web-prompt:result");
      finish(undefined);
    },
  };
}
