import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { Store } from "../packages/agent-engine/store";

test("文字右键菜单按选区和可编辑状态提供操作", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-text-context-menu-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const store = new Store(join(profile, "desktop.sqlite"));
    const title = "右键菜单测试会话";
    const answer = "会议决定下周完成验收。";
    try {
      const workspace = store.workspace(join(profile, "ask-space"), "ask");
      const session = store.createSession(workspace, title);
      const run = store.begin({ requestId: randomUUID(), workspace, session, prompt: "总结结论", bases: [], mode: "ask" });
      store.finish(run.id, "completed", answer);
    } finally {
      store.db.close();
    }

    const desktop = app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await desktop.firstWindow();
    await page.locator(".app-body").waitFor();
    // 记录实际右键事件请求弹出的原生菜单，避免测试操作宿主系统剪贴板。
    await desktop.evaluate(({ Menu }) => {
      Menu.prototype.popup = function () {
        Reflect.set(globalThis, "textContextMenu", this.items.map(({ label, role, enabled }) => ({ label, role, enabled })));
      };
    });
    const menu = () => desktop.evaluate(() => Reflect.get(globalThis, "textContextMenu"));

    await page.locator(".recent-list").getByText(title, { exact: true }).click();
    const message = page.locator(".history").getByText(answer, { exact: true });
    await message.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await message.click({ button: "right", position: { x: 8, y: 8 } });
    await expect.poll(menu).toEqual([{ label: "复制", role: "copy", enabled: true }]);

    for (const entry of ["新建聊天", "新建任务"]) {
      await desktop.evaluate(() => Reflect.deleteProperty(globalThis, "textContextMenu"));
      await page.getByRole("button", { name: entry, exact: true }).click();
      const editor = page.locator(".entry .task-composer").getByRole("textbox");
      await editor.fill("待编辑的文字");
      await editor.press("ControlOrMeta+a");
      await editor.click({ button: "right", position: { x: 8, y: 8 } });
      await expect.poll(menu).toEqual([
        { label: "剪切", role: "cut", enabled: true },
        { label: "复制", role: "copy", enabled: true },
        expect.objectContaining({ label: "粘贴", role: "paste" }),
      ]);
    }
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
