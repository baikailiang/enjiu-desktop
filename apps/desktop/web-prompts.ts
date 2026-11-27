import {
  BrowserWindow,
  ipcMain,
  type IpcMainInvokeEvent,
} from "electron";
import { join } from "node:path";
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
  resolve: (result: PromptResult | undefined) => void;
  detach: () => void;
}

export interface WebPrompts {
  credentials: (
    request: WebCredentialRequest,
  ) => Promise<{ username: string; password: string } | undefined>;
  takeover: (request: WebTakeoverRequest) => Promise<boolean>;
  dispose: () => void;
}

export function createWebPrompts(options: {
  dir: string;
  parent: BrowserWindow;
}): WebPrompts {
  let active: ActivePrompt | undefined;
  let disposed = false;

  function finish(result: PromptResult | undefined) {
    const current = active;
    if (!current || current.done) return;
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
      event.sender !== current.window.webContents ||
      event.senderFrame !== current.window.webContents.mainFrame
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
      setTimeout(() => finish({ action: "login", username, password }), 30);
      return { ok: true };
    }
    if (action !== "continue") return { error: "提交方式无效" };
    setTimeout(() => finish({ action: "continue" }), 30);
    return { ok: true };
  }

  ipcMain.handle("web-prompt:result", onResult);

  async function open(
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
    if (active) finish(undefined);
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
    const result = new Promise<PromptResult | undefined>((resolve) => {
      const abort = () => finish(undefined);
      active = {
        window,
        mode,
        done: false,
        resolve,
        detach: () => request.signal.removeEventListener("abort", abort),
      };
      request.signal.addEventListener("abort", abort, { once: true });
      window.on("close", () => finish(undefined));
      window.on("closed", () => {
        if (active?.window === window) finish(undefined);
      });
      window.once("ready-to-show", () => {
        if (!window.isDestroyed()) {
          window.show();
          window.focus();
        }
      });
    });
    try {
      await window.loadFile(join(options.dir, "web-prompt.html"), {
        query: {
          mode,
          origin: request.origin.slice(0, 300),
          pageOrigin: (request.pageOrigin ?? "").slice(0, 300),
          title: request.title.slice(0, 300),
          reason: (request.reason ?? "").slice(0, 300),
        },
      });
    } catch {
      finish(undefined);
    }
    return result;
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
    dispose: () => {
      if (disposed) return;
      disposed = true;
      ipcMain.removeHandler("web-prompt:result");
      finish(undefined);
    },
  };
}