import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

test("带引号的专家和技能创建请求进入对应的草稿流程", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-capability-creation-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const desktop = app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await desktop.firstWindow();
    await page.locator(".app-body").waitFor();
    await desktop.evaluate(({ ipcMain }) => {
      const calls: { channel: string; message: string }[] = [];
      Reflect.set(globalThis, "capabilityCreationTestCalls", calls);
      for (const channel of ["startExpertCreation", "startSkillCreation", "submitTask"]) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, input: string | { prompt: string }) => {
          calls.push({ channel, message: typeof input === "string" ? input : input.prompt });
          throw Error("测试已记录提交入口");
        });
      }
    });

    const expert = "帮我创建一个「会议纪要验收专家」。只根据我粘贴的会议记录，整理已决定事项、待办、负责人和截止日期。原文缺少负责人或日期时，填「待确认」。工作方法写成说明即可。";
    const skill = "请新增一个“会议纪要技能”，整理会议记录里的待办。";
    const document = "帮我创建一个「会议纪要验收专家」的配置说明，保存为 Word。";
    const cases = [
      { entry: "新建聊天", submit: "提问", channel: "startExpertCreation", message: expert },
      { entry: "新建任务", submit: "开始工作", channel: "startExpertCreation", message: expert },
      { entry: "新建聊天", submit: "提问", channel: "startSkillCreation", message: skill },
      { entry: "新建任务", submit: "开始工作", channel: "submitTask", message: document },
    ];
    const expected: { channel: string; message: string }[] = [];
    const composer = page.locator(".entry .task-composer");
    for (const { entry, submit, channel, message } of cases) {
      await page.getByRole("button", { name: entry, exact: true }).click();
      await composer.getByRole("textbox").fill(message);
      await composer.getByRole("button", { name: submit, exact: true }).click();
      expected.push({ channel, message });
      await expect.poll(() => desktop.evaluate(() => Reflect.get(globalThis, "capabilityCreationTestCalls"))).toEqual(expected);
    }
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
