import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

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

    await page.getByRole("button", { name: /能力扩展/ }).first().click();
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