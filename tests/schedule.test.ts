import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { Store } from "../packages/agent-engine/store";
import { createScheduleService, ScheduleAuthorizationError, scheduleRecordsCsv } from "../packages/agent-engine/schedule";
import { beijingDateTime, nextScheduleAt, scheduledTimeText, validScheduleDates } from "../packages/agent-engine/schedule-time";
import type { ScheduleDraft, ScheduleOptions } from "../packages/contracts/schedule";

const bj = (text: string) => Date.parse(text + ":00+08:00");
const configuration: ScheduleOptions = { notify: true, confirm: false, retries: 0, failurePause: false, retention: 12, intensity: "standard" };
function draft(patch: Partial<ScheduleDraft> = {}): ScheduleDraft {
  return { name: "每周教研动态简报", prompt: "整理教研动态", expertId: "general", skills: [],
    frequency: "daily", clock: "08:30", startsOn: "2026-11-23",
    weekdays: [1, 3], monthDay: 31, intervalDays: 3, semesterWeek: 2, semesterStarts: ["2027-03-01", "2027-09-01"],
    validity: "long", remind: false, options: configuration, ...patch };
}

test("北京时间重复规则覆盖双周多日、月末、间隔和学期校历", () => {
  assert.equal(nextScheduleAt(draft({ frequency: "workday" }), bj("2026-11-27T08:30")), bj("2026-11-30T08:30"));
  assert.equal(nextScheduleAt(draft({ frequency: "biweekly" }), bj("2026-11-25T08:30")), bj("2026-12-07T08:30"));
  assert.equal(nextScheduleAt(draft({ frequency: "weekly" }), bj("2026-11-23T08:30")), bj("2026-11-25T08:30"));
  assert.equal(nextScheduleAt(draft({ frequency: "monthly" }), bj("2027-02-01T08:30")), bj("2027-02-28T08:30"));
  assert.equal(nextScheduleAt(draft({ frequency: "interval" }), bj("2026-11-24T08:30")), bj("2026-11-26T08:30"));
  assert.equal(nextScheduleAt(draft({ frequency: "semester" }), bj("2027-01-01T08:30")), bj("2027-03-08T08:30"));
  assert.equal(nextScheduleAt(draft({ frequency: "once" }), bj("2026-11-23T08:30")), undefined);
  assert.equal(nextScheduleAt(draft({ validity: "date", endsOn: "2026-11-24" }), bj("2026-11-24T08:30")), undefined);
  assert.equal(nextScheduleAt(draft({ validity: "count", limit: 3 }), bj("2026-11-24T08:30"), 3), undefined);
  assert.equal(beijingDateTime(bj("2026-11-23T08:30")), "2026-11-23 08:30");
  assert.equal(scheduledTimeText(bj("2026-11-23T08:30"), bj("2026-11-23T08:29")),
    "当前北京时间：2026-11-23 08:30（Asia/Shanghai）。本次执行计划时间：2026-11-23 08:29（Asia/Shanghai）。用户指令中的“今天”“本周”“现在”等相对时间，均以当前北京时间为准。");
  assert.throws(() => validScheduleDates(draft({ startsOn: "2026-02-30" })));
});

test("关闭时排队和运行中的定时工作保留原始输入，重启后等待用户重试", async () => {
  await fixture(async ({ store, service }) => {
    const options = { ...configuration, retries: 1 };
    const pendingPlan = service.save(draft({ prompt: "原来排队的指令", options }));
    const pending = service.runNow(pendingPlan);
    const runningPlan = service.save(draft({ prompt: "原来执行的指令", options }));
    const running = service.runNow(runningPlan);
    const workspace = store.snapshot(false).workspaces[0].id;
    const execution = store.begin({ workspace, requestId: running, prompt: "原来执行的指令", bases: [] });
    store.db.prepare("UPDATE schedule_runs SET status='running',run_id=?,session=? WHERE id=?")
      .run(execution.id, execution.session, running);
    store.finish(execution.id, "interrupted", "工作台已退出");
    service.dispose();

    const started: string[] = [];
    const restarted = createScheduleService({
      db: store.db, owner: () => "teacher", busy: () => false, validate() {},
      async start(input) {
        started.push(input.prompt);
        const result = store.begin({ ...input, workspace });
        store.finish(result.id, "completed", "已完成");
        return result.id;
      },
      async cancel() {},
      now: () => bj("2026-11-23T07:01"),
    });
    try {
      await restarted.tick();
      assert.deepEqual(restarted.snapshot().runs.map(row => row.status), ["interrupted", "interrupted"]);
      assert.deepEqual(started, []);
      restarted.retry(pending);
      await restarted.tick();
      assert.deepEqual(started, ["原来排队的指令"]);
    } finally { restarted.dispose(); }
  });
});

async function fixture<T>(fn: (value: {
  store: Store;
  clock: (value: number) => void;
  account: (value: string) => void;
  fail: (error?: Error) => void;
  service: ReturnType<typeof createScheduleService>;
  notices: string[];
  published: string[];
  selections: NonNullable<ScheduleDraft["connectorSelections"]>[];
  contexts: Array<{ plannedAt?: number; trigger?: string }>;
}) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), "steplume-scheduler-"));
  const store = new Store(join(root, "desktop.sqlite"));
  const workspace = store.workspace(root, "ask");
  const notices: string[] = [], published: string[] = [];
  const selections: NonNullable<ScheduleDraft["connectorSelections"]>[] = [];
  const contexts: Array<{ plannedAt?: number; trigger?: string }> = [];
  let time = bj("2026-11-23T07:00"), user = "teacher", error: Error | undefined;
  const service = createScheduleService({
    db: store.db, owner: () => user, busy: () => false, validate() {},
    async start(input, _intensity, context) {
      contexts.push(context ?? {});
      if (error) throw error;
      if (input.connectorSelections) selections.push(input.connectorSelections);
      const row = store.begin({ ...input, workspace });
      store.finish(row.id, "completed", "每周简报正文");
      return row.id;
    },
    async cancel() {},
    publishArtifacts: id=>{published.push(id);},
    notify: (request) => notices.push(request.title),
    now: () => time,
  });
  try {
    return await fn({ store, service, notices, published, selections, contexts,
      clock: (value) => { time = value; }, account: (value) => { user = value; }, fail: (value) => { error = value; } });
  } finally { service.dispose(); store.db.close(); await rm(root, { recursive: true, force: true }); }
}

test("错过多个触发点只补跑一次，暂停恢复不补跑暂停期间，归档前禁止导出", async () => {
  await fixture(async ({ service, clock, account, notices, published }) => {
    const id = service.save(draft({ options: { ...configuration, confirm: true } }));
    clock(bj("2026-11-27T12:00"));
    await service.tick();
    await service.tick();
    await service.tick();
    const records = service.snapshot();
    assert.equal(records.runs.length, 1);
    const entry = records.runs[0];
    assert.equal(entry.trigger, "catchup");
    assert.equal(entry.status, "review");
    assert.equal(records.plans[0].count, 1);
    assert.equal(records.plans[0].nextAt, bj("2026-11-28T08:30"));
    assert.equal(service.canExport(entry.runId!), false);
    assert.doesNotMatch(scheduleRecordsCsv(records.runs), /每周简报正文/);
    assert.deepEqual(notices, ["产出待确认"]);
    assert.deepEqual(published, []);
    service.review(entry.id, true);
    assert.deepEqual(published,[entry.runId]);
    assert.equal(service.canExport(entry.runId!), true);
    assert.match(scheduleRecordsCsv(service.snapshot().runs), /每周简报正文/);
    service.pause(id, true);
    clock(bj("2026-11-30T10:30"));
    assert.equal(service.snapshot().plans[0].nextAt, undefined);
    service.pause(id, false);
    assert.equal(service.snapshot().plans[0].nextAt, bj("2026-12-01T08:30"));
    assert.equal(service.snapshot().runs.length, 1);
    account("other");
    assert.equal(service.snapshot().plans.length, 0);
    assert.equal(service.snapshot().runs.length, 0);
    assert.throws(() => service.runNow(id), /不存在/);
    account("teacher");
    await service.remove(id, false);
    assert.equal(service.snapshot().plans.length, 0);
    assert.equal(service.snapshot().runs[0].deletedPlan, true);
  });
});

test("恢复定时执行记录时发布已完成且无需审核的成果", async () => {
  await fixture(async ({ service, store, published }) => {
    const planId = service.save(draft());
    const executionId = service.runNow(planId);
    await service.tick();
    const execution = service.snapshot().runs.find(row => row.id === executionId)!;
    assert.ok(execution.runId);
    store.db.prepare("UPDATE schedule_runs SET status='starting',run_id=NULL,session=NULL WHERE id=?").run(executionId);

    await service.tick();
    assert.deepEqual(published, [execution.runId]);
    assert.equal(service.canExport(execution.runId), true);
  });
});

test("定时任务只传递计划保存的市场连接器版本和工具", async () => {
  await fixture(async ({ service, selections }) => {
    const selection = { slug: "github", version: "1.0.0", tools: ["get_file_contents"] };
    const id = service.save(draft({ connectorSelections: [selection] }));
    service.runNow(id);
    await service.tick();
    const allTools = service.save(draft({ connectorSelections: [{ ...selection, tools: [] }] }));
    service.runNow(allTools);
    await service.tick();
    assert.deepEqual(selections, [[selection], [{ ...selection, tools: [] }]]);
  });
});

test("自动重试单独留痕，授权失效进入待恢复，失败重试不会消耗有效期次数", async () => {
  await fixture(async ({ service, fail, clock }) => {
    const id = service.save(draft({ options: { ...configuration, retries: 1 }, validity: "count", limit: 3 }));
    fail(Error("网络暂不可用"));
    const original = service.runNow(id);
    await service.tick();
    assert.equal(service.snapshot().runs.find((row) => row.id === original)?.status, "failed");
    assert.equal(service.snapshot().runs.find((row) => row.retryOf === original)?.status, "queued");
    assert.equal(service.snapshot().plans[0].count, 1);
    await service.tick();
    assert.equal(service.snapshot().runs.length, 2);
    clock(bj("2026-11-23T07:02"));
    fail();
    await service.tick();
    await service.tick();
    assert.equal(service.snapshot().runs.find((row) => row.retryOf === original)?.status, "completed");
    assert.equal(service.snapshot().plans[0].count, 1);
    fail(new ScheduleAuthorizationError("授权已断开"));
    const revoked = service.runNow(id);
    await service.tick();
    assert.equal(service.snapshot().runs.find((row) => row.id === revoked)?.status, "authorization");
    assert.equal(service.snapshot().plans[0].state, "paused");
    assert.equal(service.snapshot().runs.length, 3);
  });
});

test("三份待确认会暂停；编辑用修订号防止覆盖，另存模板不包含执行记录", async () => {
  await fixture(async ({ service }) => {
    const id = service.save(draft({ options: { ...configuration, confirm: true } }));
    const revision = service.snapshot().plans[0].revision;
    service.save(draft({ name: "新名称", options: { ...configuration, confirm: true } }), id, revision);
    assert.throws(() => service.save(draft(), id, revision), /已更新/);
    for (let index = 0; index < 3; index++) {
      service.runNow(id);
      await service.tick();
      await service.tick();
    }
    assert.equal(service.snapshot().plans[0].state, "paused");
    assert.throws(() => service.pause(id, false), /处理/);
    service.review(service.snapshot().runs[0].id, false);
    service.pause(id, false);
    service.saveTemplate(id);
    assert.equal(service.snapshot().templates[0].name, "新名称");
    assert.equal(service.snapshot().runs.length, 3);
    assert.equal(service.snapshot().runs[0].status, "discarded");
  });
});

test("授权暂停时若也有待确认产出，启用提示同时说明授权原因", async () => {
  await fixture(async ({ service, store }) => {
    const id = service.save(draft({ options: { ...configuration, confirm: true } }));
    for (let index = 0; index < 3; index++) {
      service.runNow(id);
      await service.tick();
      await service.tick();
    }
    assert.equal(service.snapshot().plans[0].reason, "有 3 份产出待确认");
    assert.throws(() => service.pause(id, false), /请先处理至少一份待确认产出/);
    store.db.prepare("UPDATE schedule_plans SET reason=? WHERE id=?").run("授权待恢复", id);
    assert.throws(() => service.pause(id, false), /授权待恢复。另有 3 份产出待确认/);
  });
});

test("限次计划启动前失败不提前结束，重试成功后消费唯一一次", async () => {
  await fixture(async ({ service, clock, fail, contexts }) => {
    const id = service.save(draft({ validity: "count", limit: 1, options: { ...configuration, retries: 1 } }));
    clock(bj("2026-11-23T08:30"));
    fail(Error("专家授权服务暂时不可用，请稍后自动重试"));
    await service.tick();
    let records = service.snapshot();
    assert.equal(records.plans[0].state, "active");
    assert.equal(records.plans[0].nextAt, undefined);
    assert.equal(records.plans[0].count, 1);
    const original = records.runs.find((row) => !row.retryOf);
    assert.equal(original?.status, "failed");
    assert.equal(records.runs.find((row) => row.retryOf === original?.id)?.status, "queued");
    assert.deepEqual(contexts[0], { plannedAt: bj("2026-11-23T08:30"), trigger: "scheduled" });

    fail(undefined);
    clock(bj("2026-11-23T08:31"));
    await service.tick();
    await service.tick();
    records = service.snapshot();
    assert.equal(records.plans[0].state, "ended");
    assert.equal(records.plans[0].count, 1);
    assert.equal(records.runs.find((row) => row.trigger === "retry")?.status, "completed");
  });
});

test("次数已用完的计划暂停后不能再启用，也不会被静默结束", async () => {
  await fixture(async ({ service, clock, fail }) => {
    const id = service.save(draft({ validity: "count", limit: 1,
      options: { ...configuration, retries: 0, failurePause: true } }));
    clock(bj("2026-11-23T08:30"));
    fail(Error("专家授权服务暂时不可用"));
    await service.tick();
    assert.equal(service.snapshot().plans[0].state, "paused");
    assert.equal(service.snapshot().plans[0].count, 1);
    assert.throws(() => service.pause(id, false), /已用完/);
    assert.equal(service.snapshot().plans[0].state, "paused");
  });
});

for (const [status, reason] of [["interrupted", /中断/], ["cancelled", /停止/]] as const) {
  test(`最后一次执行${status === "interrupted" ? "中断" : "停止"}后，已用完次数的计划进入已结束`, async () => {
    await fixture(async ({ store, service }) => {
      service.save(draft({ validity: "count", limit: 1 }));
      service.dispose();
      const workspace = store.snapshot(false).workspaces[0].id;
      let execution = "";
      const restarted = createScheduleService({
        db: store.db, owner: () => "teacher", busy: () => false, validate() {},
        async start(input) { execution = store.begin({ ...input, workspace }).id; return execution; },
        async cancel() {}, now: () => bj("2026-11-23T08:30"),
      });
      try {
        await restarted.tick();
        assert.equal(restarted.snapshot().plans[0].state, "active");
        assert.equal(restarted.snapshot().plans[0].nextAt, undefined);
        store.finish(execution, status, "最后一次执行未完成");
        await restarted.tick();
        const plan = restarted.snapshot().plans[0];
        assert.equal(plan.state, "ended");
        assert.match(plan.reason ?? "", reason);
      } finally { restarted.dispose(); }
    });
  });
}

test("重启时被标记中断的排队重试，也会让已用完次数的计划进入已结束", async () => {
  await fixture(async ({ store, service, clock, fail }) => {
    service.save(draft({ validity: "count", limit: 1, options: { ...configuration, retries: 1 } }));
    clock(bj("2026-11-23T08:30"));
    fail(Error("网关暂时不可用"));
    await service.tick();
    assert.equal(service.snapshot().plans[0].state, "active");
    assert.equal(service.snapshot().runs.find((row) => row.trigger === "retry")?.status, "queued");
    service.dispose();
    const restarted = createScheduleService({
      db: store.db, owner: () => "teacher", busy: () => false, validate() {},
      async start() { throw Error("不应启动"); },
      async cancel() {}, now: () => bj("2026-11-23T08:31"),
    });
    try {
      await restarted.tick();
      const plan = restarted.snapshot().plans[0];
      assert.equal(plan.state, "ended");
      assert.match(plan.reason ?? "", /中断/);
    } finally { restarted.dispose(); }
  });
});

test("手动执行一次性计划后结束并记录原因", async () => {
  await fixture(async ({ service }) => {
    const id = service.save(draft({ frequency: "once", startsOn: "2026-11-24" }));
    service.runNow(id);
    const plan = service.snapshot().plans[0];
    assert.equal(plan.state, "ended");
    assert.equal(plan.count, 1);
    assert.equal(plan.nextAt, undefined);
    assert.match(plan.reason ?? "", /仅执行一次/);
  });
});

test("手动执行消耗最后一次次数后结束并记录原因", async () => {
  await fixture(async ({ service }) => {
    const id = service.save(draft({ validity: "count", limit: 1 }));
    service.runNow(id);
    const plan = service.snapshot().plans[0];
    assert.equal(plan.state, "ended");
    assert.match(plan.reason ?? "", /次数已用完/);
  });
});

test("手动结束计划后不再执行，排队中的执行被取消", async () => {
  await fixture(async ({ service }) => {
    const id = service.save(draft());
    const queued = service.runNow(id);
    await service.end(id);
    const plan = service.snapshot().plans[0];
    assert.equal(plan.state, "ended");
    assert.equal(plan.nextAt, undefined);
    assert.equal(plan.reason, "已手动结束");
    assert.equal(service.snapshot().runs.find((row) => row.id === queued)?.status, "cancelled");
    assert.throws(() => service.pause(id, false), /已结束/);
    assert.throws(() => service.save(draft(), id, plan.revision), /另存为新计划/);
    await assert.rejects(service.end(id), /已结束/);
  });
});

test("不绑定专家也能保存并执行计划", async () => {
  await fixture(async ({ service }) => {
    const id = service.save(draft({ expertId: "" }));
    const plan = service.snapshot().plans[0];
    assert.equal(plan.draft.expertId, "");
    service.runNow(id);
    await service.tick();
    await service.tick();
    assert.equal(service.snapshot().runs[0].status, "completed");
  });
});
