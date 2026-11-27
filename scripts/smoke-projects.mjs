import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright";
import executablePath from "electron";

const temp = await mkdtemp(join(tmpdir(), "enjiu-project-ui-"));
const paths = ["采购项目", "报价资料", "独立成果"].map((n) => join(temp, n));
await Promise.all(paths.map((p) => mkdir(p)));
const launch = () =>
  _electron.launch({
    executablePath,
    args: [resolve("."), "--user-data-dir=" + join(temp, "profile")],
    timeout: 60000,
  });
let app;
try {
  app = await launch();
  await app.evaluate(({ dialog }, choices) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [choices.shift()],
    });
  }, paths);
  const page = await app.firstWindow();
  const btn = (name) => page.getByRole("button", { name, exact: true });
  await btn("工作区").click();
  await btn("新建工作区").click();
  await page.getByLabel("工作区名称").fill("采购项目");
  await btn("选择主目录").click();
  await btn("目录").click();
  await btn("添加目录").click();
  await page.getByText(paths[1], { exact: true }).waitFor();
  await btn("在此新建任务").click();
  assert.equal(
    await page
      .getByLabel("任务所属工作区")
      .locator("option:checked")
      .textContent(),
    "采购项目",
  );
  await page.locator(".account-card").click();
  await page.getByRole("menuitem", { name: "设置" }).click();
  await btn("工作区与存储").click();
  await btn("更改位置").click();
  await page.getByText(paths[2], { exact: true }).waitFor();
  await app.close();
  app = await launch();
  const reopened = await app.firstWindow();
  await reopened.getByRole("button", { name: "工作区", exact: true }).click();
  await reopened
    .locator(".project-tile")
    .filter({ hasText: "采购项目" })
    .click();
  await reopened.getByRole("button", { name: "关联的定时工作" }).click();
  await reopened.getByText("工作区 · 采购项目", { exact: true }).waitFor();
  const storage = await reopened.evaluate(() => window.desk.projects.storage());
  assert.equal(storage.root, paths[2]);
  console.log(
    "Windows Electron 工作区创建、资料授权、任务选择、定时工作入口、存储设置与重启恢复通过",
  );
} finally {
  if (app) await app.close().catch(() => {});
  await rm(temp, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 150,
  });
}
