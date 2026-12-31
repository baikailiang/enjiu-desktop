import { app, powerMonitor } from "electron";
import electronUpdater from "electron-updater";
import type {
  ProgressInfo,
  UpdateDownloadedEvent,
  UpdateInfo,
} from "electron-updater";
import { appendFileSync, mkdirSync, statSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  UpdateMode,
  UpdateSignature,
  UpdateState,
} from "../../packages/contracts";
import {
  checksumMatches,
  createUpdateState,
  describeUpdateError,
  isAllowedUpdateUrl,
  nextCheckDelay,
  normalizeNotes,
  progressPercent,
  reduce,
  sha512Base64,
  type UpdateEvent,
} from "../../packages/updater";
import { ReleaseFeed } from "./release-feed";
import { inspectSignature } from "./signature";
import { updateConfig } from "./update-config";

type UpdateEventName =
  | "checking-for-update"
  | "update-available"
  | "update-not-available"
  | "download-progress"
  | "update-downloaded"
  | "error";

function createLogger(file: string) {
  let ready = false;
  const write = (level: string, args: unknown[]) => {
    try {
      if (!ready) {
        mkdirSync(dirname(file), { recursive: true });
        try {
          if (statSync(file).size > 2 * 1024 * 1024)
            renameSync(file, file + ".1");
        } catch {}
        ready = true;
      }
      const line = args
        .map((value) => {
          if (typeof value === "string") return value;
          try {
            return JSON.stringify(value);
          } catch {
            return String(value);
          }
        })
        .join(" ");
      appendFileSync(file, `${new Date().toISOString()} ${level} ${line}\n`);
    } catch {}
  };
  return {
    info: (...args: unknown[]) => write("info", args),
    warn: (...args: unknown[]) => write("warn", args),
    error: (...args: unknown[]) => write("error", args),
    debug: (...args: unknown[]) => write("debug", args),
  };
}

export class UpdateService {
  private state: UpdateState;
  private readonly disabled: string | undefined;
  private timer?: NodeJS.Timeout;
  private feed?: ReleaseFeed;
  private scheduled = false;
  private installing = false;
  private starting = false;
  private finishing = false;
  private disposed = false;
  private refused?: { version: string; message: string };
  private lastCheckAt = 0;
  private readonly log: ReturnType<typeof createLogger>;
  private readonly handlers: [
    UpdateEventName,
    (...args: never[]) => void,
  ][] = [];
  private readonly onResume = () => {
    if (!this.disabled && !this.disposed) void this.check(false);
  };
  private readonly onFocus = () => {
    if (!this.disabled && !this.disposed && Date.now() - this.lastCheckAt > 30 * 60 * 1000)
      void this.check(false);
  };

  constructor(
    private options: {
      isBusy: () => boolean;
      shutdownEngine: () => Promise<void>;
      broadcast: (state: UpdateState) => void;
      willInstall: () => void;
      installAborted: () => void;
    },
  ) {
    const version = app.getVersion();
    this.log = createLogger(join(app.getPath("userData"), "updater.log"));
    this.disabled = !app.isPackaged
      ? "开发模式下不检查更新"
      : !updateConfig.url
        ? "此安装包未配置更新源，请联系管理员获取正式安装版"
        : !isAllowedUpdateUrl(updateConfig.url)
          ? "更新源地址无效，请联系管理员"
          : undefined;
    this.state = createUpdateState(
      version,
      this.disabled ? "disabled" : "idle",
      this.disabled,
    );
  }

  snapshot(): UpdateState {
    return { ...this.state };
  }

  reconfigure() {
    if (this.disabled || this.disposed || !this.starting) return;
    this.applyUpdaterFeed(electronUpdater.autoUpdater);
  }

  get blocked() {
    return this.installing || this.scheduled;
  }

  start() {
    if (this.disabled || this.starting || this.disposed) return;
    this.starting = true;
    const updater = electronUpdater.autoUpdater;
    updater.logger = this.log;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.autoRunAppAfterInstall = true;
    updater.disableWebInstaller = true;
    updater.allowPrerelease = false;
    this.applyUpdaterFeed(updater);
    this.bind(updater);
    powerMonitor.on("resume", this.onResume);
    powerMonitor.on("unlock-screen", this.onResume);
    app.on("browser-window-focus", this.onFocus);
    this.schedule(updateConfig.startupDelayMs);
    if (updateConfig.feed) {
      this.feed = new ReleaseFeed({
        url: updateConfig.feed,
        channel: updateConfig.channel,
        onRelease: () => {
          this.refused = undefined;
          void this.check(false);
        },
        log: (message) => this.log.info(message),
      });
      this.feed.start();
    }
  }

  private applyUpdaterFeed(updater: typeof electronUpdater.autoUpdater) {
    if (updateConfig.channel !== "latest")
      updater.channel = updateConfig.channel;
    updater.allowDowngrade = false;
    updater.setFeedURL({
      provider: "generic",
      url: updateConfig.url,
      channel: updateConfig.channel,
    });
  }

  private bind(updater: typeof electronUpdater.autoUpdater) {
    const on = (
      event: UpdateEventName,
      handler: (...args: never[]) => void,
    ) => {
      updater.on(event, handler as never);
      this.handlers.push([event, handler]);
    };
    on("checking-for-update", () => {
      this.lastCheckAt = Date.now();
      this.apply({ type: "checking" });
    });
    on("update-available", (info: UpdateInfo) => {
      const version = String(info.version);
      if (this.refused?.version === version) {
        this.apply({
          type: "error",
          message: this.refused.message,
          at: Date.now(),
        });
        return;
      }
      this.apply({
        type: "available",
        version,
        notes: normalizeNotes(info.releaseNotes),
      });
      void this.download();
    });
    on("update-not-available", (_info: UpdateInfo) => {
      this.lastCheckAt = Date.now();
      this.refused = undefined;
      this.apply({ type: "up-to-date", at: Date.now() });
    });
    on("download-progress", (info: ProgressInfo) => {
      this.apply({
        type: "downloading",
        percent: progressPercent(info.transferred, info.total),
        transferred: info.transferred,
        total: info.total,
        bytesPerSecond: info.bytesPerSecond,
      });
    });
    on("update-downloaded", (info: UpdateDownloadedEvent) => {
      void this.verifyDownload(info);
    });
    on("error", (error: Error) => {
      this.log.error(error instanceof Error ? error.message : String(error));
      const message = describeUpdateError(error);
      if (
        /invalid_signature|sha512|checksum|not signed by the application owner/i.test(
          String(error.message),
        )
      )
        this.refused = {
          version: this.state.version ?? "",
          message,
        };
      this.apply({
        type: "error",
        message,
        at: Date.now(),
      });
    });
  }

  private apply(event: UpdateEvent) {
    if (this.disposed) return;
    this.state = reduce(this.state, event);
    this.options.broadcast(this.snapshot());
  }

  private async download() {
    if (["downloading", "verifying", "ready", "scheduled", "installing"].includes(this.state.phase))
      return;
    this.apply({ type: "downloading", percent: 0 });
    try {
      await electronUpdater.autoUpdater.downloadUpdate();
    } catch (error) {
      if (this.state.phase !== "error")
        this.apply({
          type: "error",
          message: describeUpdateError(error),
          at: Date.now(),
        });
    }
  }

  private async verifyDownload(info: UpdateDownloadedEvent) {
    if (this.disposed || this.installing) return;
    const version = String(info.version);
    this.apply({ type: "verifying" });
    try {
      const file = info.downloadedFile;
      const expected = info.sha512 ?? info.files?.[0]?.sha512;
      if (!file) throw Error("更新包路径缺失");
      if (!expected) throw Error("更新清单缺少 sha512 校验值");
      const actual = await sha512Base64(file);
      if (!checksumMatches(actual, expected))
        throw Error("ERR_UPDATER_SHA512_MISMATCH");
      const signature: { signature: UpdateSignature; ok: boolean } =
        await inspectSignature(file, updateConfig.publisher);
      if (!signature.ok)
        throw Error(
          signature.signature === "unsigned"
            ? "ERR_UPDATER_INVALID_SIGNATURE"
            : "安装包签名无法校验",
        );
      this.log.info(
        `更新 v${version} 校验通过，签名状态 ${signature.signature}`,
      );
      this.refused = undefined;
      this.apply({
        type: "downloaded",
        version,
        notes: normalizeNotes(info.releaseNotes),
        at: Date.now(),
        signature: signature.signature,
      });
    } catch (error) {
      this.log.error(
        "更新包校验失败：" +
          (error instanceof Error ? error.message : String(error)),
      );
      this.refused = {
        version,
        message: describeUpdateError(error),
      };
      this.apply({
        type: "error",
        message: describeUpdateError(error),
        at: Date.now(),
      });
    }
  }

  async check(manual: boolean): Promise<UpdateState> {
    if (
      this.disabled ||
      this.disposed ||
      this.installing ||
      this.scheduled ||
      ["checking", "downloading", "verifying", "ready"].includes(
        this.state.phase,
      )
    )
      return this.snapshot();
    if (manual) this.refused = undefined;
    this.lastCheckAt = Date.now();
    this.apply({ type: "checking" });
    try {
      await electronUpdater.autoUpdater.checkForUpdates();
    } catch (error) {
      if (this.state.phase !== "error")
        this.apply({
          type: "error",
          message: describeUpdateError(error),
          at: Date.now(),
        });
    }
    return this.snapshot();
  }

  async install(mode: UpdateMode): Promise<UpdateState> {
    if (this.installing) throw Error("正在安装更新");
    if (mode !== "now" && mode !== "after-task") throw Error("更新方式无效");
    if (this.state.phase === "scheduled") return this.snapshot();
    if (this.state.phase !== "ready") throw Error("新版本尚未准备好");
    if (mode === "after-task" && this.options.isBusy()) {
      this.scheduled = true;
      this.apply({ type: "scheduled" });
      return this.snapshot();
    }
    if (this.options.isBusy())
      throw Error("任务仍在运行，请选择任务完成后更新");
    await this.performInstall();
    return this.snapshot();
  }

  cancelScheduled(): UpdateState {
    if (this.state.phase !== "scheduled" || this.installing)
      return this.snapshot();
    this.scheduled = false;
    this.apply({ type: "unscheduled" });
    return this.snapshot();
  }

  engineChanged() {
    if (this.disposed || !this.scheduled || this.installing || this.finishing)
      return;
    if (this.options.isBusy()) return;
    this.finishing = true;
    setTimeout(() => {
      this.finishing = false;
      if (!this.scheduled || this.installing || this.options.isBusy()) return;
      this.scheduled = false;
      void this.performInstall();
    }, 300);
  }

  private async performInstall() {
    if (this.installing) return;
    if (!["ready", "scheduled"].includes(this.state.phase)) return;
    if (this.options.isBusy()) {
      if (!this.scheduled) throw Error("任务仍在运行，请选择任务完成后更新");
      return;
    }
    this.installing = true;
    this.scheduled = false;
    this.clearTimer();
    this.feed?.stop();
    this.apply({ type: "installing" });
    this.options.willInstall();
    try {
      await this.options.shutdownEngine();
    } catch (error) {
      this.log.error(
        "关闭引擎失败，取消更新：" +
          (error instanceof Error ? error.message : String(error)),
      );
      this.installing = false;
      this.options.installAborted();
      this.apply({
        type: "error",
        message: "无法安全关闭当前任务，更新已取消。请稍后重试。",
        at: Date.now(),
      });
      this.schedule(updateConfig.intervalMs);
      return;
    }
    try {
      this.log.info("开始静默安装更新并重新打开");
      electronUpdater.autoUpdater.quitAndInstall(true, true);
      setTimeout(() => {
        if (!this.installing) return;
        this.log.error("安装程序未接管退出，重新启动当前版本");
        app.relaunch();
        app.exit(1);
      }, 20000).unref();
    } catch (error) {
      this.installing = false;
      this.options.installAborted();
      this.apply({
        type: "error",
        message: describeUpdateError(error),
        at: Date.now(),
      });
      this.schedule(updateConfig.intervalMs);
    }
  }

  private schedule(delay: number) {
    if (this.disabled || this.disposed) return;
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.check(false);
      this.schedule(nextCheckDelay(updateConfig.intervalMs));
    }, delay);
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTimer();
    this.feed?.stop();
    powerMonitor.off("resume", this.onResume);
    powerMonitor.off("unlock-screen", this.onResume);
    app.off("browser-window-focus", this.onFocus);
    if (!this.disabled) {
      const updater = electronUpdater.autoUpdater;
      for (const [event, handler] of this.handlers)
        updater.off(event, handler as never);
    }
  }
}

export function createUpdateService(
  options: ConstructorParameters<typeof UpdateService>[0],
) {
  return new UpdateService(options);
}