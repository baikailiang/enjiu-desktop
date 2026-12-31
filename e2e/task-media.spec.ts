import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { Store } from "../packages/agent-engine/store";

test("媒体附件位于输入框下方，历史引用可播放并定位原文件", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-task-media-"));
  const profile = join(root, "profile");
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const space = join(profile, "ask-space");
    await mkdir(space, { recursive: true });
    const source = join(root, "会议.wav");
    const sampleCount = 16_000 * 3;
    const wav = Buffer.alloc(44 + 2 * sampleCount);
    wav.write("RIFF");
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16_000, 24);
    wav.writeUInt32LE(32_000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(2 * sampleCount, 40);
    await writeFile(source, wav);
    const store = new Store(join(profile, "desktop.sqlite"));
    try {
      const workspace = store.workspace(space, "ask");
      const { id: runId } = store.begin({ workspace, mode: "ask", bases: [],
        requestId: randomUUID(), prompt: "会议确认了什么" });
      const mediaId = "9".repeat(32);
      const info = await stat(source);
      store.db.prepare("INSERT INTO task_media_sources VALUES (?,?,?,?,?,?,?,?)")
        .run(runId, mediaId, randomUUID(), "会议.wav", source, info.size, info.mtimeMs, "");
      store.log(runId, "media.status", JSON.stringify({
        name: "会议.wav", state: "ready", progress: 100, message: "解析完成",
      }), mediaId);
      store.log(runId, "citation.added", JSON.stringify({
        title: "会议.wav", mediaId, startMs: 1200, range: "00:01–00:02", snippet: "周五验收",
      }), mediaId + "/1");
      store.finish(runId, "completed", "会议确认周五验收。");
    } finally { store.db.close(); }
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
    }, source);

    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    const composer = page.locator(".entry .task-composer");
    await composer.getByRole("textbox").fill("对照会议和其他文件");
    await composer.getByRole("button", { name: /^添加文件、/ }).click();
    await page.getByRole("button", { name: "本地文件", exact: true }).click();
    const localCard = composer.locator(".attachment-card").filter({ hasText: "会议.wav" });
    await localCard.getByRole("button", { name: "预览", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "媒体预览" });
    await expect(preview.locator("audio")).toHaveCount(1);
    await expect(composer.getByRole("textbox")).toHaveText("对照会议和其他文件");
    await preview.getByRole("button", { name: "关闭媒体预览" }).click();
    await localCard.hover();
    await localCard.getByRole("button", { name: "移除附件 会议.wav" }).click();
    await expect(localCard).toHaveCount(0);

    const imported = await page.evaluate(() => window.desk.library.import());
    expect(imported.imported).toHaveLength(1);
    await composer.getByRole("button", { name: /^添加文件、/ }).click();
    await page.getByRole("button", { name: "引用资料", exact: true }).click();
    await page.locator(".picksub").getByRole("button", { name: "资料库", exact: true }).click();
    const library = page.getByRole("dialog", { name: "从资料库选择" });
    await library.getByRole('tab', { name: '我的文档' }).click();
    await library.getByRole('checkbox', { name: '选择 会议.wav' }).check();
    await library.getByRole("button", { name: "确定", exact: true }).click();
    await composer.locator(".entry-selection").getByRole("button", { name: "预览媒体 会议.wav" }).click();
    await expect(preview.locator("audio")).toHaveCount(1);
    await preview.getByRole("button", { name: "关闭媒体预览" }).click();

    await page.getByText("会议确认了什么", { exact: true }).first().click();
    await expect(page.getByText("解析完成", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "跳转播放" }).click();
    await expect(preview.getByText("引用位置 00:01")).toBeVisible();
    await expect.poll(() => preview.locator("audio").evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeCloseTo(1.2);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
});
