import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { ProjectStorage } from "../packages/agent-engine/projects";
import { createScheduleService } from "../packages/agent-engine/schedule";
import { emptySchedule } from "../packages/agent-engine/schedule-time";
import { Store } from "../packages/agent-engine/store";

test("本地产物按任务、工作区与定时批次浏览，两个入口使用同一份成果", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-library-folders-"));
  const profile = join(root, "profile");
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const [ask, output, purchasing, finance] = ["profile/ask-space", "output", "purchasing", "finance"]
      .map(name => join(root, name));
    await Promise.all([ask, output, purchasing, finance].map(path => mkdir(path, { recursive: true })));
    const store = new Store(join(profile, "desktop.sqlite"));
    const projects = new ProjectStorage(store.db, root, profile);
    projects.setDefault(output);
    const workspace = store.workspace(ask, "ask");
    const purchasingId = projects.create("采购工作区", purchasing).id;
    const financeId = projects.create("财务工作区", finance).id;
    const date = new Date("2026-12-03T09:00:00+08:00").valueOf();
    let owner: string | undefined;
    const schedules = createScheduleService({
      db: store.db, owner: () => owner, busy: () => true, validate() {},
      async start() { throw Error("本测试无需启动计划"); },
      async cancel() {}, now: () => date,
    });
    async function outputFile(task: string, title: string, options: {
      projectId?: string; session?: string; requestId?: string; save?: boolean; at?: number;
    } = {}) {
      const { projectId, session, requestId = randomUUID(), save = true, at = date } = options;
      const run = store.begin({ workspace, projectId, session, requestId, prompt: task, bases: [], mode: "ask" },
        undefined, undefined, undefined, id => projects.bind(id, projectId));
      const id = randomUUID();
      store.db.prepare("INSERT INTO artifacts(id,run,content,format) VALUES(?,?,?,'md')").run(id, run.id, "原始文件正文：" + task);
      store.log(run.id, "artifact.created", "Markdown 报告", id, "", title);
      store.db.prepare("UPDATE events SET at=? WHERE type='artifact.created' AND ref=?").run(at, id);
      store.finish(run.id, "completed", "任务回复：" + task);
      projects.record(id, title, "md");
      return { run, id, ref: "library:artifact:" + id, path: save ? await projects.publish(id) : undefined };
    }
    async function execution(
      plan: string, name: string, title: string, at: number,
      patch: { projectId?: string; review?: boolean; fallbackBinding?: boolean } = {},
    ) {
      const requestId = randomUUID();
      const { projectId } = patch;
      const file = await outputFile(name, title, { requestId, projectId, at, save: !patch.review });
      const draft = { ...emptySchedule(at), name, prompt: name, projectId };
      store.db.prepare(`INSERT INTO schedule_runs(id,plan_id,revision,body,trigger,status,planned_at,ready_at,
        started_at,finished_at,run_id,session) VALUES(?,?,1,?,'scheduled',?,?,?,?,?,?,?)`)
        .run(requestId, plan, JSON.stringify(draft), patch.review ? "review" : "completed", at, at, at, at,
          patch.fallbackBinding ? null : file.run.id, file.run.session);
      return { ...file, requestId };
    }
    let purchasingFile, approvedLater;
    try {
      const independent = await outputFile("会议整理", "第一版纪要");
      await outputFile("继续补充", "第二版纪要", { session: independent.run.session, at: date + 1000 });
      purchasingFile = await outputFile("核对供应商报价", "对比报告", { projectId: purchasingId });
      await outputFile("核对财务明细", "对比报告", { projectId: financeId });
      const linkedName = "每周采购简报";
      const plan = schedules.save({ ...emptySchedule(date), name: linkedName, prompt: linkedName, projectId: purchasingId }, undefined, undefined, true);
      await execution(plan, linkedName, "采购简报", date - 7 * 86_400_000, { projectId: purchasingId, fallbackBinding: true });
      await execution(plan, linkedName, "采购简报", date, { projectId: purchasingId });
      approvedLater = await execution(plan, linkedName, "待确认样本", date + 60_000, { projectId: purchasingId, review: true });
      const unlinkedName = "独立定时简报";
      const unlinked = schedules.save({ ...emptySchedule(date), name: unlinkedName, prompt: unlinkedName }, undefined, undefined, true);
      await execution(unlinked, unlinkedName, "每月统计", date);
      owner = "different-account";
      const privatePlan = schedules.save({ ...emptySchedule(date), name: "另一账号计划", prompt: "另一账号计划" }, undefined, undefined, true);
      await execution(privatePlan, "另一账号计划", "另一账号产物", date);
    } finally {
      schedules.dispose();
      store.db.close();
    }

    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.getByRole("button", { name: "资料库", exact: true }).click();
    const library = page.locator(".library-page");
    await library.locator(".lib-tabs-primary").getByRole("tab", { name: "我的", exact: true }).click();
    const rowButtons = library.locator(".lib-file-cell");
    const folder = (name: string) => rowButtons.filter({ has: page.getByText(name, { exact: true }) });
    const backToArtifacts = () => library.locator(".lib-tabs-scope").getByRole("button", { name: "本地产物", exact: true }).click();
    await backToArtifacts();
    await expect(rowButtons).toHaveCount(4);
    await expect(folder("全部产物")).toHaveCount(0);
    await expect(folder("独立任务")).toHaveCount(0);
    await expect(folder("会议整理")).toBeVisible();

    await folder("会议整理").click();
    await expect(rowButtons.locator("b")).toHaveText(["第二版纪要.md", "第一版纪要.md"]);
    await expect(library.locator(".lib-crumb button")).toHaveText(["本地产物", "会议整理"]);
    await library.getByPlaceholder("搜索此目录中的文件").fill("对比报告");
    await expect(library.getByText("没有找到匹配的资料", { exact: true })).toBeVisible();

    await backToArtifacts();
    const search = library.getByPlaceholder("搜索文件、任务或计划");
    await search.fill("对比报告");
    const results = library.locator(".lib-result-item");
    await expect(results).toHaveCount(2);
    await expect(results.filter({ hasText: "采购工作区" })).toContainText("核对供应商报价");
    await expect(results.filter({ hasText: "财务工作区" })).toContainText("核对财务明细");
    await search.fill("独立定时简报");
    await expect(results).toHaveCount(1);
    await expect(results).toContainText("每月统计");
    await search.fill("另一账号产物");
    await expect(results).toHaveCount(0);

    await backToArtifacts();
    await folder("定时工作").click();
    await folder("每周采购简报").click();
    await expect(rowButtons).toHaveCount(2);
    await rowButtons.first().click();
    await expect(rowButtons.locator("b")).toHaveText(["采购简报.md"]);
    await library.locator(".lib-crumb").getByRole("button", { name: "每周采购简报" }).click();
    const scheduleFolder = await page.evaluate(() => window.desk.library.list({ source: "artifacts", artifactFolder: "scheduled" }));
    const scheduledPlan = scheduleFolder.entries.find(entry => entry.name === "每周采购简报")!;
    const workspaceFolder = await page.evaluate(id => window.desk.library.list({
      source: "artifacts", artifactFolder: "workspace:" + id, query: "采购简报",
    }), purchasingId);
    const scheduledFiles = await page.evaluate(ref => window.desk.library.list({
      source: "artifacts", artifactFolder: ref, query: "采购简报",
    }), scheduledPlan.ref);
    expect(workspaceFolder.entries.map(item => item.ref)).toEqual(scheduledFiles.entries.map(item => item.ref));
    expect(workspaceFolder.entries).toHaveLength(2);

    await expect(page.evaluate(ref => window.desk.library.artifactSession(ref), approvedLater.ref)).rejects.toThrow(/尚未确认/);
    await page.evaluate(id => window.desk.reviewSchedule(id, true), approvedLater.requestId);
    await expect(rowButtons).toHaveCount(3);

    await backToArtifacts();
    await folder("采购工作区").click();
    await folder("核对供应商报价").click();
    await folder("对比报告.md").click();
    await expect(library.locator(".lib-doc")).toContainText("原始文件正文：核对供应商报价");
    await app.evaluate(({ shell, app }) => {
      shell.showItemInFolder = (path: string) => { Object.assign(app, { artifactRevealTestPath: path }); };
    });
    await library.getByRole("button", { name: "在文件资源管理器中显示" }).click();
    await expect.poll(() => app!.evaluate(({ app }) => Reflect.get(app, "artifactRevealTestPath"))).toBe(purchasingFile.path);
    await library.getByRole("button", { name: "查看来源任务" }).click();
    await expect(page.locator(".turn-result")).toContainText("任务回复：核对供应商报价");
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
