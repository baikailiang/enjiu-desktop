import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright";
import executablePath from "electron";
import { tsImport } from "tsx/esm/api";

const { createExpertService } = await tsImport("../packages/custom-experts/index.ts", import.meta.url);
const temp = await mkdtemp(join(tmpdir(), "enjiu-project-ui-"));
const paths = ["采购项目", "报价资料", "独立成果"].map((n) => join(temp, n));
await Promise.all(paths.map((p) => mkdir(p)));
const profile = join(temp, "profile");
await mkdir(profile, { recursive: true });
const experts = createExpertService(join(profile, "experts"));
const seed = experts.createDraft({
  patch: {
    name: "项目冒烟专家",
    description: "项目冒烟测试",
    instructions: "读取本轮资料并回答。",
    tools: ["list_materials", "read_text"],
  },
  resources: [],
});
experts.enableDraft(seed.id, seed.revision);
await writeFile(join(profile, "capabilities.json"), JSON.stringify({ hired: [seed.id] }));
const launch = () =>
  _electron.launch({
    executablePath,
    args: [resolve("."), "--user-data-dir=" + profile],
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
  const planId = await reopened.evaluate(async () => {
    const api = window.desk;
    const project = (await api.state()).projects.find(p => p.name === "采购项目");
    const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
    return api.saveSchedule({
      name: "采购周报", prompt: "汇总采购资料", expertId: seed.id, projectId: project.id,
      skills: [], documents: [], browseConnector: false,
      frequency: "daily", clock: "08:30", startsOn: date, weekdays: [], monthDay: 1,
      intervalDays: 1, semesterWeek: 1, semesterStarts: [], validity: "long", remind: false,
    });
  });
  await reopened.getByRole("button", { name: "工作区", exact: true }).click();
  await reopened.locator(".project-tile").filter({ hasText: "采购项目" }).click();
  await reopened.getByRole("button", { name: "目录", exact: true }).click();
  await reopened.getByRole("button", { name: "归档工作区", exact: true }).click();
  await reopened.getByRole("button", { name: "恢复工作区", exact: true }).waitFor();
  const plan = await reopened.evaluate(async id => (await window.desk.schedules()).plans.find(p => p.id === id), planId);
  assert.equal(plan.state, "paused");
  assert.match(plan.reason, /工作区/);
  console.log(
    "Windows Electron 工作区创建、资料授权、任务选择、存储设置、重启恢复和归档后定时计划暂停通过",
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
