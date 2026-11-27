import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { Store } from "../packages/agent-engine/store";
import { createScheduleService, ScheduleAuthorizationError, scheduleRecordsCsv } from "../packages/agent-engine/schedule";
import { nextScheduleAt, validScheduleDates } from "../packages/agent-engine/schedule-time";
import type { ScheduleDraft, ScheduleOptions } from "../packages/contracts/schedule";

const bj = (text: string) => Date.parse(text + ":00+08:00");
const configuration: ScheduleOptions = { notify: true, confirm: false, retries: 0, failurePause: false, retention: 12, intensity: "standard" };
function draft(patch: Partial<ScheduleDraft> = {}): ScheduleDraft {
  return { name: "每周教研动态简报", prompt: "整理教研动态", expertId: "general", skills: [],
    documents: [], browseConnector: false, frequency: "daily", clock: "08:30", startsOn: "2026-11-23",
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
  assert.throws(() => validScheduleDates(draft({ startsOn: "2026-02-30" })));
});

async function fixture<T>(fn: (value: {
  store: Store;
  clock: (value: number) => void;
  account: (value: string) => void;
  fail: (error?: Error) => void;
  service: ReturnType<typeof createScheduleService>;
  notices: string[];
  published: string[];
}) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), "enjiu-scheduler-"));
  const store = new Store(join(root, "desktop.sqlite"));
  const workspace = store.workspace(root, "ask");
  const notices: string[] = [], published: string[] = [];
  let time = bj("2026-11-23T07:00"), user = "teacher", error: Error | undefined;
  const service = createScheduleService({
    db: store.db, owner: () => user, busy: () => false, validate() {},
    async start(input) {
      if (error) throw error;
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
    return await fn({ store, service, notices, published,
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