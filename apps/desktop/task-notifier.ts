import { app, nativeImage, Notification, type BrowserWindow } from "electron";
import { join } from "node:path";
import type { FinishedTask } from "../../packages/agent-engine";

export function createTaskNotifier(options: {
  dir: string;
  window: () => BrowserWindow | undefined;
  isQuitting: () => boolean;
}) {
  const unread = new Map<string, string>();
  const notifications = new Set<Notification>();
  let activeSession = "";

  function badgeIcon(count: number) {
    const file = count > 9 ? "badge-9plus.png" : "badge-" + count + ".png";
    return nativeImage.createFromPath(join(options.dir, file));
  }

  function updateBadge() {
    const win = options.window();
    if (!win || win.isDestroyed()) return;
    const count = unread.size;
    if (process.platform !== "win32") {
      app.setBadgeCount(count);
      return;
    }
    if (!count) {
      win.setOverlayIcon(null, "");
      return;
    }
    const image = badgeIcon(count);
    win.setOverlayIcon(image.isEmpty() ? null : image, count + " 个未读任务");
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

  function notify(task: FinishedTask) {
    if (task.status !== "completed" || options.isQuitting()) return;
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
  }

  function dispose() {
    notifications.clear();
    unread.clear();
    updateBadge();
  }

  return { notify, setActiveSession, onFocus, dispose };
}