import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { Store } from "../packages/agent-engine/store";
import { createExpertService } from "../packages/custom-experts";

test("录音时显示右向左传播的波形与红色停止按钮，多标签不换行", async () => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-recording-qa-"));
  const profile = join(root, "profile");
  await mkdir(profile, { recursive: true });
  await mkdir(join(profile, "ask-space"), { recursive: true });
  const experts = createExpertService(join(profile, "experts"));
  const expert = experts.createDraft({
    patch: { name: "课程设计顾问", description: "课程", instructions: "给出课程建议。", samples: [] },
    resources: [],
  });
  experts.enableDraft(expert.id, expert.revision);
  await writeFile(join(profile, "capabilities.json"), JSON.stringify({ hired: [expert.id] }));
  const connectors = [
    { source: "local", slug: "kb-one", name: "kb-one", version: "1.0.0", enabled: true, installedAt: 1,
      displayName: "校内知识库", description: "资料", category: "知识库", authType: "none", mcpUrl: "http://127.0.0.1:1/mcp", status: "已连接" },
    { source: "local", slug: "kb-two", name: "kb-two", version: "1.0.0", enabled: true, installedAt: 2,
      displayName: "培养方案系统", description: "方案", category: "业务系统", authType: "none", mcpUrl: "http://127.0.0.1:1/mcp", status: "已连接" },
  ];
  const store = new Store(join(profile, "desktop.sqlite"));
  const workspace = store.workspace(join(profile, "ask-space"), "ask");
  for (const [title, mode] of [["聊天会话录音", "ask"], ["任务会话录音", "do"]] as const) {
    const session = store.createSession(workspace, title);
    const run = store.begin({ requestId: randomUUID(), workspace, session, prompt: "上一条", bases: [], mode });
    store.finish(run.id, "completed", "已处理。");
  }
  store.db.close();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    await app.evaluate(({ ipcMain }, payload) => {
      ipcMain.removeHandler("connectorPlugins");
      ipcMain.handle("connectorPlugins", () => payload);
      ipcMain.removeHandler("dictation:arm");
      ipcMain.handle("dictation:arm", () => ({ microphone: "granted" }));
      ipcMain.removeHandler("dictation:transcribe");
      ipcMain.handle("dictation:transcribe", (_event, request: { id: string }) => {
        if (Reflect.get(globalThis, "__dictationEmpty")) {
          return { ok: false, id: request.id, code: "empty", message: "未识别到语音，请重新录制" };
        }
        return { ok: true, id: request.id, text: "语音测试" };
      });
    }, connectors);
    const page = await app.firstWindow();
    await page.reload();
    await page.locator(".app-body").waitFor();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: { getUserMedia: async () => ({ getTracks: () => [] }) },
      });
      class FakeRecorder {
        state = "inactive";
        ondataavailable: ((event: { data: Blob }) => void) | null = null;
        onstop: (() => void) | null = null;
        onerror: (() => void) | null = null;
        mimeType = "audio/webm";
        static isTypeSupported() { return false; }
        start() { this.state = "recording"; }
        stop() {
          this.state = "inactive";
          this.ondataavailable?.({ data: new Blob(["audio"], { type: "audio/webm" }) });
          setTimeout(() => this.onstop?.(), 0);
        }
      }
      Object.defineProperty(window, "MediaRecorder", { configurable: true, value: FakeRecorder });
    });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([1440, 900]);

    const pickAll = async (composer: ReturnType<typeof page.locator>, scope: string) => {
      const picker = page.locator(`.pickwrap[data-entry="${scope}"]`);
      await composer.locator(".plusbtn").click();
      await picker.getByRole("button", { name: "专家", exact: true }).click();
      await picker.locator(".pkrow").filter({ hasText: "课程设计顾问" }).click();
      await composer.locator(".plusbtn").click();
      await picker.getByRole("button", { name: "连接器", exact: true }).click();
      await picker.locator(".pkrow").filter({ hasText: "校内知识库" }).click();
      await composer.locator(".plusbtn").click();
      await picker.getByRole("button", { name: "连接器", exact: true }).click();
      await picker.locator(".pkrow").filter({ hasText: "培养方案系统" }).click();
    };
    const checkRecording = async (composer: ReturnType<typeof page.locator>) => {
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const pillsBefore = await composer.locator(".connector-pill").evaluateAll(els => els.map(el => {
        const r = el.getBoundingClientRect();
        return [Math.round(r.left), Math.round(r.top), Math.round(r.width)];
      }));
      const sendBefore = await composer.locator(".send").evaluate(el => {
        const r = el.getBoundingClientRect();
        return [r.width, r.height];
      });
      await composer.locator(".dictation-mic").click();
      await expect(composer.locator(".dictation.is-recording")).toBeVisible();
      const recording = await composer.locator(".dictation.is-recording").evaluate(el => {
        const s = getComputedStyle(el);
        const wave = el.querySelector<HTMLElement>(".dictation-wave")!;
        const track = el.querySelector<HTMLElement>(".dictation-wave-track")!;
        const stop = document.querySelector<HTMLElement>(".dictation-stop")!;
        const square = document.querySelector<HTMLElement>(".dictation-stop-square")!;
        const stopStyle = getComputedStyle(stop);
        const squareStyle = getComputedStyle(square);
        return {
          background: s.backgroundColor,
          height: el.getBoundingClientRect().height,
          waveWidth: wave.getBoundingClientRect().width,
          animation: getComputedStyle(track).animationName,
          bars: el.querySelectorAll(".dictation-wave-bar").length,
          stop: [stop.getBoundingClientRect().width, stop.getBoundingClientRect().height, stopStyle.backgroundColor],
          square: [square.getBoundingClientRect().width, squareStyle.backgroundColor],
        };
      });
      expect(recording.background).toBe("rgba(0, 0, 0, 0)");
      expect(recording.height).toBe(32);
      expect(recording.waveWidth).toBe(32);
      expect(recording.animation).toBe("dictation-wave-flow");
      expect(recording.bars).toBe(16);
      expect(Math.abs(recording.stop[0] - sendBefore[0])).toBeLessThanOrEqual(0.2);
      expect(Math.abs(recording.stop[1] - sendBefore[1])).toBeLessThanOrEqual(0.2);
      expect(recording.stop[2]).toBe("rgb(74, 32, 38)");
      expect(recording.square).toEqual([12, "rgb(255, 91, 91)"]);
      const pillsAfter = await composer.locator(".connector-pill").evaluateAll(els => els.map(el => {
        const r = el.getBoundingClientRect();
        return [Math.round(r.left), Math.round(r.top), Math.round(r.width)];
      }));
      expect(pillsAfter).toEqual(pillsBefore);
      expect(await composer.locator(".dictation-row").count()).toBe(0);
      await composer.locator(".dictation-stop").click();
      await expect(composer.locator(".dictation.is-recording")).toHaveCount(0);
      await expect(composer.locator(".token-input")).toContainText("语音测试");
    };

    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    const entryComposer = page.locator('.entry[data-entry="new-chat"] .task-composer');
    await pickAll(entryComposer, "new-chat");
    await checkRecording(entryComposer);

    for (const title of ["聊天会话录音", "任务会话录音"]) {
      await page.locator(".recent-list").getByRole("button", { name: title, exact: true }).click();
      await expect(page.locator(".session .session-bar b")).toHaveText(title);
      const sessionComposer = page.locator(".session.conversation .conversation-footer .task-composer");
      await pickAll(sessionComposer, "session");
      await checkRecording(sessionComposer);
    }

    // 空录音不展示错误提示，安静回到待录音状态。
    const emptyComposer = page.locator(".session.conversation .conversation-footer .task-composer");
    await emptyComposer.locator(".token-input").fill("");
    await app.evaluate(() => Reflect.set(globalThis, "__dictationEmpty", true));
    await emptyComposer.locator(".dictation-mic").click();
    await expect(emptyComposer.locator(".dictation.is-recording")).toBeVisible();
    await emptyComposer.locator(".dictation-stop").click();
    await expect(emptyComposer.locator(".dictation-mic")).toBeVisible();
    await expect(emptyComposer.locator(".dictation-note.error")).toHaveCount(0);
    await expect(page.getByText(/未识别到语音|没有录到声音/)).toHaveCount(0);
    await expect(emptyComposer.locator(".token-input")).toBeEmpty();
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8 }).catch(() => undefined);
  }
});
