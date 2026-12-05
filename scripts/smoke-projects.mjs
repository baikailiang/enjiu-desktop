import assert from "node:assert/strict";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright";
import { expect } from "@playwright/test";
import executablePath from "electron";
import { tsImport } from "tsx/esm/api";

const { createExpertService } = await tsImport("../packages/custom-experts/index.ts", import.meta.url);
const { Store } = await tsImport("../packages/agent-engine/store.ts", import.meta.url);
const { ProjectStorage } = await tsImport("../packages/agent-engine/projects.ts", import.meta.url);
const temp = await mkdtemp(join(tmpdir(), "steplume-project-ui-"));
const paths = ["采购项目", "报价资料", "独立成果", "教学项目"].map((n) => join(temp, n));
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
let verificationPage;
async function stubFolders(choices = []) {
  await app.evaluate(({ dialog, shell }, folderChoices) => {
    globalThis.openedFolders = [];
    dialog.showOpenDialog = async () => ({ canceled: !folderChoices.length, filePaths: folderChoices.splice(0, 1) });
    shell.openPath = async folder => { globalThis.openedFolders.push(folder); return ""; };
  }, choices);
}
async function chooseMenu(page, row, title, action) {
  const menuButton = row.getByRole("button", { name: title, exact: true });
  await menuButton.locator("..").hover();
  await menuButton.click();
  await page.locator(".workspace-popover").getByRole("button", { name: action, exact: true }).click();
}
try {
  app = await launch();
  await stubFolders([paths[0], paths[1], paths[3], paths[2]]);
  const page = await app.firstWindow();
  verificationPage = page;
  await page.waitForLoadState("load");
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const heading = page.locator(".workspace-heading");
  const create = heading.getByRole("button", { name: "新建工作区" });
  assert.equal(await create.evaluate(node => getComputedStyle(node).opacity), "0");
  await heading.hover();
  assert.equal(await create.evaluate(node => getComputedStyle(node).opacity), "1");
  await create.click();
  let editor = page.getByRole("dialog", { name: "新建工作区" });
  assert.equal(await editor.getByText(/文件所在位置|工作区索引/).count(), 0);
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal((await page.evaluate(() => window.desk.state())).projects.length, 0);
  async function createProject(name, icon, color, extraFolder) {
    await heading.hover();
    await create.click();
    await editor.getByRole("button", { name: "源文件夹" }).click();
    if (extraFolder) {
      await editor.getByRole("button", { name: "源文件夹" }).click();
      await editor.getByText(extraFolder, { exact: true }).waitFor();
    }
    await editor.getByLabel("工作区名称").fill(name);
    await editor.getByRole("button", { name: icon, exact: true }).click();
    await editor.getByRole("button", { name: "颜色 " + color, exact: true }).click();
    await editor.getByRole("button", { name: "创建", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    await page.locator(".workspace-list").getByRole("button", { name, exact: true }).waitFor();
  }
  await createProject("采购项目", "公文包", "#236eca", paths[1]);
  await createProject("教学项目", "图书", "#8664a4");
  await heading.hover();
  await btn("工作区").click();
  await page.locator(".workspace-list").waitFor({ state: "hidden" });
  await btn("工作区").click();
  await page.locator(".workspace-list").waitFor();
  const branch = name => page.locator(".workspace-branch").filter({ has: page.getByRole("button", { name, exact: true }) });
  const procurement = branch("采购项目").getByRole("button", { name: "采购项目", exact: true });
  assert.equal(await procurement.getAttribute("aria-expanded"), "true");
  await procurement.click();
  assert.equal(await procurement.getAttribute("aria-expanded"), "false");
  assert.equal(await branch("教学项目").getByRole("button", { name: "教学项目", exact: true }).getAttribute("aria-expanded"), "true");
  await chooseMenu(page, branch("采购项目"), "采购项目的操作", "打开源文件夹");
  await expect.poll(() => app.evaluate(() => globalThis.openedFolders)).toEqual([paths[0]]);
  await chooseMenu(page, branch("采购项目"), "采购项目的操作", "在此新建任务");
  await page.getByText("工作区 · 采购项目", { exact: true }).waitFor();
  await page.locator(".account-card").click();
  await page.getByRole("menuitem", { name: "设置" }).click();
  await btn("通用").click();
  await btn("更改位置").click();
  await page.getByText(paths[2], { exact: true }).waitFor();
  await app.close();
  const store = new Store(join(profile, "desktop.sqlite"));
  let seeded, output, runtime, artifact;
  try {
    const storage = new ProjectStorage(store.db, paths[2], profile);
    const project = storage.list().find(row => row.name === "采购项目");
    assert.deepEqual(project.folders.map(folder => folder.path), [paths[1]]);
    const workspace = store.workspace(profile, "ask");
    seeded = store.begin({ requestId: randomUUID(), workspace, projectId: project.id, prompt: "供应商报价核对", bases: [] },
      undefined, undefined, undefined, id => storage.bind(id, project.id));
    store.finish(seeded.id, "completed", "测试任务已完成");
    artifact = randomUUID();
    store.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES(?,?,?,'md')").run(artifact, seeded.id, "采购结果");
    storage.record(artifact, "采购结果", "md");
    store.log(seeded.id, "artifact.created", "采购结果", artifact);
    output = await storage.publish(artifact);
    runtime = join(profile, "dsh", workspace, seeded.session);
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, "marker.txt"), "本地执行记录");
  } finally { store.db.close(); }
  app = await launch();
  await stubFolders();
  const reopened = await app.firstWindow();
  verificationPage = reopened;
  await reopened.waitForLoadState("load");
  const reopenedTree = reopened.locator(".workspace-list");
  const reopenedButton = name => reopened.getByRole("button", { name, exact: true });
  const workspaceBranch = name => reopenedTree.locator(".workspace-branch").filter({ has: reopenedButton(name) });
  const activeProcurement = workspaceBranch("采购项目");
  await reopenedTree.getByRole("button", { name: "供应商报价核对", exact: true }).click();
  await reopened.locator(".session-bar").getByText("供应商报价核对", { exact: true }).waitFor();
  const currentTask = reopened.getByRole("textbox", { name: "继续任务" });
  await reopenedButton("工作区").click();
  await reopenedTree.waitFor({ state: "hidden" });
  await currentTask.waitFor();
  await reopenedButton("工作区").click();
  const educationToggle = workspaceBranch("教学项目").getByRole("button", { name: "教学项目", exact: true });
  await educationToggle.click();
  await reopened.locator(".session-bar").getByText("供应商报价核对", { exact: true }).waitFor();
  assert.equal(await reopened.locator(".project-page").count(), 0);
  const taskRow = reopened.locator(".workspace-task").filter({ hasText: "供应商报价核对" });
  const recentTask = reopened.locator(".recent-list").getByRole("button", { name: "供应商报价核对", exact: true });
  await recentTask.click();
  assert.equal(await taskRow.locator(".sidebar-task").getAttribute("aria-current"), "page");
  await chooseMenu(reopened, taskRow, "供应商报价核对的任务操作", "打开任务文件夹");
  await expect.poll(() => app.evaluate(() => globalThis.openedFolders)).toEqual([resolve(output, "..")]);
  await chooseMenu(reopened, activeProcurement, "采购项目的操作", "归档");
  await reopened.getByRole("dialog", { name: "归档工作区" }).getByRole("button", { name: "归档", exact: true }).click();
  const archive = reopened.locator("#workspace-archive-list");
  await archive.getByRole("button", { name: "供应商报价核对", exact: true }).click();
  await reopened.getByText("此工作区已归档，恢复后可以继续任务。", { exact: true }).waitFor();
  assert.equal(await currentTask.count(), 0);
  await reopenedButton("打开文件").click();
  await expect.poll(() => app.evaluate(() => globalThis.openedFolders)).toEqual([resolve(output, ".."), output]);
  await chooseMenu(reopened, archive, "采购项目的操作", "恢复工作区");
  await reopened.getByRole("dialog", { name: "恢复工作区" }).getByRole("button", { name: "恢复", exact: true }).click();
  await currentTask.waitFor();
  assert.equal(await currentTask.getAttribute("contenteditable"), "true");
  assert.equal(await archive.count(), 0);
  await chooseMenu(reopened, taskRow, "供应商报价核对的任务操作", "重命名");
  const rename = reopened.getByRole("dialog", { name: "重命名任务" });
  await rename.waitFor();
  await rename.getByLabel("任务名称").fill("报价复核");
  await rename.getByRole("button", { name: "保存", exact: true }).click();
  await reopened.locator(".session-bar").getByText("报价复核", { exact: true }).waitFor();
  await reopened.locator(".recent-list").getByRole("button", { name: "报价复核", exact: true }).waitFor();
  assert.equal(await readFile(output, "utf8"), "采购结果");
  const renamed = reopened.locator(".workspace-task").filter({ hasText: "报价复核" });
  await chooseMenu(reopened, renamed, "报价复核的任务操作", "删除");
  await reopened.getByRole("dialog", { name: "删除任务" }).getByRole("button", { name: "删除", exact: true }).click();
  await renamed.waitFor({ state: "hidden" });
  assert.ok(!(await reopened.evaluate(async id => (await window.desk.state()).sessions.some(row => row.id === id), seeded.session)));
  assert.equal(await readFile(output, "utf8"), "采购结果");
  await assert.rejects(access(runtime), /ENOENT/);
  const education = reopened.locator(".workspace-branch").filter({ has: reopened.getByRole("button", { name: "教学项目", exact: true }) });
  await chooseMenu(reopened, education, "教学项目的操作", "编辑工作区");
  const edit = reopened.getByRole("dialog", { name: "编辑工作区" });
  assert.equal(await edit.getByRole("button", { name: "图书", exact: true }).getAttribute("aria-pressed"), "true");
  assert.equal(await edit.getByRole("button", { name: "颜色 #8664a4", exact: true }).getAttribute("aria-pressed"), "true");
  await edit.getByLabel("工作区名称").fill("教学协作");
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  const renamedProject = reopened.locator(".workspace-branch").filter({ has: reopened.getByRole("button", { name: "教学协作", exact: true }) });
  await chooseMenu(reopened, renamedProject, "教学协作的操作", "删除");
  await reopened.getByRole("dialog", { name: "删除工作区" }).getByRole("button", { name: "删除", exact: true }).click();
  await renamedProject.waitFor({ state: "hidden" });
  await access(paths[3]);
  const storage = await reopened.evaluate(() => window.desk.projects.storage());
  assert.equal(storage.root, paths[2]);
  const planId = await reopened.evaluate(async (expertId) => {
    const api = window.desk;
    const project = (await api.state()).projects.find(p => p.name === "采购项目");
    const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
    return api.saveSchedule({
      name: "采购周报", prompt: "汇总采购资料", expertId, projectId: project.id,
      skills: [],
      frequency: "daily", clock: "08:30", startsOn: date, weekdays: [], monthDay: 1,
      intervalDays: 1, semesterWeek: 1, semesterStarts: [], validity: "long", remind: false,
    });
  }, seed.id);
  await chooseMenu(reopened, activeProcurement, "采购项目的操作", "查看定时工作");
  const schedule = reopened.getByRole("region", { name: "定时工作" });
  await schedule.locator(":scope > p").filter({ hasText: /^工作区 · 采购项目$/ }).waitFor();
  await schedule.getByText("采购周报", { exact: true }).waitFor();
  await chooseMenu(reopened, activeProcurement, "采购项目的操作", "删除");
  await reopened.getByRole("dialog", { name: "删除工作区" }).getByRole("button", { name: "删除", exact: true }).click();
  await reopened.locator(".workspace-list").getByRole("button", { name: "采购项目", exact: true }).waitFor({ state: "hidden" });
  const plan = await reopened.evaluate(async id => (await window.desk.schedules()).plans.find(p => p.id === id), planId);
  assert.equal(plan.state, "paused");
  assert.match(plan.reason, /工作区/);
  assert.equal(await readFile(output, "utf8"), "采购结果");
  console.log(
    "Windows Electron 工作区侧栏、归档恢复、历史成果、任务改名删除和关联定时工作通过",
  );
} catch (error) {
  if (verificationPage && !verificationPage.isClosed()) {
    const overlays = await verificationPage.locator("dialog, .workspace-popover").evaluateAll(elements =>
      elements.map(element => ({ label: element.getAttribute("aria-label"), text: element.textContent }))).catch(() => []);
    console.error(overlays);
  }
  throw error;
} finally {
  if (app) await app.close().catch(() => {});
  await rm(temp, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 150,
  });
}
