import { app, nativeImage, Notification, type BrowserWindow } from "electron";
import { join } from "node:path";
import type { FinishedTask } from "../../packages/agent-engine";
import type { PendingItem } from "../../packages/contracts/pending";

/** 通知跳转目标：会话 + 执行轮次 + 交互，网页人工操作额外打开对应窗口。 */
export type PendingTarget = {
  session: string;
  run: string;
  interactionId: string;
  kind: string;
  state: string;
};

export function createTaskNotifier(options: {
  dir: string;
  window: () => BrowserWindow | undefined;
  isQuitting: () => boolean;
  /** 重新读取待处理事项，点击通知时用它复核权限与当前状态。 */
  pending?: (id: string) => PendingTarget | undefined;
  /** 仍需处理的数量，和已完成未读一起计入任务栏角标。 */
  pendingCount?: () => number;
  /** 网页人工操作：把已打开的网页操作窗口恢复到前台。 */
  revealWebPrompt?: () => boolean;
}) {
  const unread = new Map<string, string>();
  const notifications = new Set<Notification>();
  /** 已提醒过的交互，同一事项只提醒一次。 */
  const notified = new Set<string>();
  /** 短时间内到达的多项待处理，合并成一条通知。 */
  const batched = new Set<string>();
  let batchTimer: NodeJS.Timeout | undefined;
  let activeSession = "";
  let disposed = false;
  const inactive = () => disposed || options.isQuitting();

  function badgeIcon(count: number) {
    const file = count > 9 ? "badge-9plus.png" : "badge-" + count + ".png";
    return nativeImage.createFromPath(join(options.dir, file));
  }

  function setBadge(win: BrowserWindow, count: number) {
    if (process.platform !== "win32") {
      app.setBadgeCount(count);
      return;
    }
    if (!count) {
      win.setOverlayIcon(null, "");
      return;
    }
    const image = badgeIcon(count);
    win.setOverlayIcon(image.isEmpty() ? null : image, count + " 项待处理");
  }

  function updateBadge() {
    if (inactive()) return;
    const win = options.window();
    if (!win || win.isDestroyed()) return;
    setBadge(win, unread.size + (options.pendingCount?.() ?? 0));
  }

  function readSession(session: string) {
    if (!session) return;
    let changed = false;
    for (const [run, id] of unread) {
      if (id !== session) continue;
      unread.delete(run);
      changed = true;
    }
    if (changed) updateBadge();
  }

  function taskLabel(task: FinishedTask) {
    const value = (task.title || task.prompt || "未命名任务")
      .replace(/\s+/g, " ")
      .trim();
    return value.length > 56 ? value.slice(0, 55) + "…" : value;
  }

  function taskVisible(task: FinishedTask) {
    const win = options.window();
    return Boolean(
      win &&
        !win.isDestroyed() &&
        win.isFocused() &&
        !win.isMinimized() &&
        activeSession === task.session,
    );
  }

  function readRun(run: string) {
    if (unread.delete(run)) updateBadge();
  }

  function notify(task: FinishedTask) {
    if (task.status !== "completed" || inactive()) return;
    if (!taskVisible(task)) {
      unread.set(task.id, task.session);
      updateBadge();
    }
    if (!Notification.isSupported()) return;
    const notification = new Notification({
      title: "任务已完成",
      body: "「" + taskLabel(task) + "」已完成，点击查看结果。",
      icon: join(options.dir, "brand.png"),
      timeoutType: "default",
    });
    notifications.add(notification);
    notification.on("close", () => notifications.delete(notification));
    notification.on("click", () => {
      notifications.delete(notification);
      if (inactive()) return;
      readSession(task.session);
      const win = options.window();
      if (!win || win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send("open-session", task.session);
    });
    notification.show();
  }

  /** 把窗口恢复到前台并定位到具体交互；旧通知点击时重新核对权限和状态。 */
  function openTarget(target: PendingTarget) {
    const win = options.window();
    if (!win || win.isDestroyed()) return;
    if (target.kind.startsWith("web-")) {
      // 网页人工操作没有可定位的卡片，只把对应的网页操作窗口恢复到前台。
      options.revealWebPrompt?.();
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    readSession(target.session);
    win.webContents.send("open-interaction", {
      session: target.session,
      run: target.run,
      interactionId: target.interactionId,
    });
  }

  function flushPending() {
    const ids = [...batched];
    batched.clear();
    if (!ids.length || inactive() || !Notification.isSupported()) return;
    const targets = ids
      .map(id => options.pending?.(id))
      .filter((target): target is PendingTarget => Boolean(target));
    if (!targets.length) return;
    const notification = new Notification({
      title: "待处理事项",
      body: targets.length > 1
        ? "Steplume 有 " + targets.length + " 项操作需要确认"
        : "Steplume 有一项操作需要确认",
      icon: join(options.dir, "brand.png"),
      timeoutType: "default",
    });
    notifications.add(notification);
    notification.on("close", () => notifications.delete(notification));
    notification.on("click", () => {
      notifications.delete(notification);
      if (inactive()) return;
      // 逐项复核：已经答复、超时或无权访问的事项只展示原记录，不再单独弹窗。
      for (const id of ids) {
        const target = options.pending?.(id);
        if (target) {
          openTarget(target);
          break;
        }
      }
      const win = options.window();
      if (win && !win.isDestroyed()) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
    });
    notification.show();
  }

  /**
   * 新登记的待处理事项。桌面端在前台时由渲染进程显示一次应用内提示，
   * 失焦、最小化或隐藏时才发系统通知；同一事项不重复提醒。
   */
  function notifyPending(item: PendingItem) {
    if (inactive() || notified.has(item.id)) return;
    const win = options.window();
    if (!win || win.isDestroyed()) return;
    const foreground = win.isVisible() && !win.isMinimized() && win.isFocused();
    if (foreground) return;
    notified.add(item.id);
    batched.add(item.id);
    updateBadge();
    batchTimer ??= setTimeout(() => {
      batchTimer = undefined;
      flushPending();
    }, 600);
  }

  function setActiveSession(session: string) {
    activeSession = session;
    const win = options.window();
    if (
      session &&
      win &&
      !win.isDestroyed() &&
      win.isFocused() &&
      !win.isMinimized()
    )
      readSession(session);
  }

  function onFocus() {
    const win = options.window();
    if (win && !win.isDestroyed() && activeSession) readSession(activeSession);
    updateBadge();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (batchTimer) clearTimeout(batchTimer);
    batchTimer = undefined;
    batched.clear();
    for (const notification of notifications) notification.close();
    notifications.clear();
    unread.clear();
    const win = options.window();
    if (win && !win.isDestroyed()) setBadge(win, 0);
  }

  return { notify, notifyPending, setActiveSession, onFocus, updateBadge, readRun, dispose };
}
