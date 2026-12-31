import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { Store } from "../packages/agent-engine/store";
import { createExpertService } from "../packages/custom-experts";

test("能力扩展专家页可打开，市场不可用不影响入口", async () => {
  test.setTimeout(120_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-e2e-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const app = await electron.launch({
    args: [".", "--user-data-dir=" + profile, "--disable-gpu"],
    env,
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(
      () => Boolean((window as unknown as { desk?: unknown }).desk),
      undefined,
      { timeout: 20_000 },
    );

    await page.getByRole("button", { name: "专家 · 技能 · 连接器", exact: true }).click();
    await page.locator(".dir-tabs button", { hasText: "专家" }).click();

    await expect(page.getByRole("button", { name: "分享码安装" })).toBeVisible();
    await expect(
      page.locator(".scope-buttons button", { hasText: "我的专家" }),
    ).toBeVisible();
    await expect(page.getByPlaceholder("搜索专家名称或业务领域")).toBeVisible();

    await page.getByRole("button", { name: "分享码安装" }).click();
    const code = page.getByPlaceholder("输入 8 位分享码");
    await expect(code).toBeVisible();
    await page.locator(".share-code-row button", { hasText: "取消" }).click();
    await expect(code).toHaveCount(0);
  } finally {
    await app.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
});

test("专家详情示例填入返回后可见的任务输入框", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-expert-sample-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const sample = "整理这份会议记录，列出决定和待办。";
    const experts = createExpertService(join(profile, "experts"));
    const expert = experts.createDraft({ patch: {
      name: "会议纪要验收专家",
      description: "从会议记录提取待办",
      instructions: "按会议记录整理决定和待办。",
      samples: [sample],
    }, resources: [] });
    experts.enableDraft(expert.id, expert.revision);

    const store = new Store(join(profile, "desktop.sqlite"));
    const workspace = store.workspace(join(profile, "ask-space"), "ask");
    const title = "已有会议会话";
    const session = store.createSession(workspace, title);
    const run = store.begin({ requestId: randomUUID(), workspace, session, prompt: "上一条消息", bases: [], mode: "ask" });
    store.finish(run.id, "completed", "已处理。");
    store.db.close();

    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    async function clickSample() {
      await page.getByRole("button", { name: "专家 · 技能 · 连接器", exact: true }).click();
      await page.locator(".dir-tabs button", { hasText: "专家" }).click();
      await page.getByRole("button", { name: /^我的专家/ }).click();
      await page.locator(".cap-open").filter({ hasText: expert.name }).click();
      await page.getByRole("button", { name: sample, exact: true }).click();
    }

    await clickSample();
    await expect(page.locator(".entry .task-composer").getByRole("textbox")).toHaveText(sample);

    await page.locator(".recent-list").getByText(title, { exact: true }).click();
    const editor = page.locator(".session .task-composer").getByRole("textbox");
    await expect(editor).toBeEmpty();
    await clickSample();
    await expect(editor).toHaveText(sample);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
