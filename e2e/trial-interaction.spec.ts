import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { Store } from "../packages/agent-engine/store";
import { createExpertService } from "../packages/custom-experts";

test("试运行在原回合接收选项、文字和补充文件，结束后可带回答重跑", async () => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-trial-interaction-"));
  const profile = join(root, "profile");
  const workspace = join(root, "测试资料");
  const supplemental = join(root, "期限说明.txt");
  const supplementalText = "补充文件里的审核期限为 45 天。";
  const firstQuestion = "要按哪种口径审核？";
  const secondQuestion = "请填写审核期限。";
  const fileQuestion = "请补充最新的期限说明文件。";
  const end = "试运行完成，请确认是否需要再核对。";
  const retryAnswer = "这次改为按发货日期复核";
  const requests: string[] = [];
  let step = 0;
  const model = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    if (!raw) { response.writeHead(404).end(); return; }
    requests.push(raw);
    const ref = raw.match(/file:[a-f0-9-]{36}/i)?.[0];
    const plan = [
      { name: "ask_trial_question", args: { question: firstQuestion, options: JSON.stringify(["自然日", "工作日"]) } },
      { name: "ask_trial_question", args: { question: secondQuestion } },
      { name: "ask_trial_question", args: { question: fileQuestion, materials: "files" } },
      { name: "read_text", args: { path: ref ?? "未授权文件" } },
      end,
      "已收到补充并重新试运行。",
    ];
    const action = plan[step++] ?? "已结束。";
    const tool = typeof action !== "string";
    const delta = tool ? { role: "assistant", tool_calls: [{ index: 0, id: "call_" + randomUUID().replaceAll("-", ""),
      type: "function", function: { name: action.name, arguments: JSON.stringify(action.args) } }] }
      : { role: "assistant", content: action };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = { id: randomUUID(), object: "chat.completion.chunk", created: 1, model: "trial-fixture" };
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: tool ? "tool_calls" : "stop" }])
      response.write("data: " + JSON.stringify({ ...chunk, choices: [{ index: 0, ...choice }] }) + "\n\n");
    response.end("data: [DONE]\n\n");
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await Promise.all([profile, workspace].map(path => mkdir(path, { recursive: true })));
    await writeFile(supplemental, supplementalText);
    const experts = createExpertService(join(profile, "experts"));
    const draft = experts.createDraft({ patch: { name: "审核专家", description: "核对审核口径",
      instructions: "按用户授权的材料核对期限。", tools: ["read_text"] }, resources: [] });
    const store = new Store(join(profile, "desktop.sqlite"));
    const ask = store.workspace(join(profile, "ask-space"), "ask");
    const title = "审核专家创建会话";
    const host = store.createSession(ask, title);
    const creation = store.begin({ workspace: ask, requestId: randomUUID(), mode: "ask",
      agentId: "expert-builder", prompt: "创建审核专家", bases: [], builderDraftId: draft.id, draftRevision: draft.revision });
    experts.bindSession(draft.id, creation.session);
    experts.bindHostSession(draft.id, host);
    store.setSessionHost(creation.session, host);
    store.setSessionDraft(host, draft.id);
    store.finish(creation.id, "completed", "专家草稿已准备好。");
    store.db.close();

    await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    if (!address || typeof address === "string") throw Error("无法启动测试模型");
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await page.evaluate(port => window.desk.configure({ provider: "custom", model: "trial-fixture", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: `http://127.0.0.1:${port}/v1` } } }), address.port);
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async (_window, options) => ({ canceled: false,
        filePaths: [options?.properties?.includes("openDirectory") ? paths.workspace : paths.supplemental] });
    }, { workspace, supplemental });

    await page.locator(".recent-list").getByText(title, { exact: true }).click();
    await page.locator(".session .task-approval-trigger").click();
    await page.getByRole("menuitemradio", { name: /完全访问/ }).click();
    await page.getByRole("dialog", { name: "完全访问授权" }).getByRole("button", { name: "允许完全访问" }).click();
    await expect(page.locator(".session .task-approval-trigger")).toHaveText("完全访问");
    await page.getByRole("button", { name: "试运行", exact: true }).click();
    const questionCard = (question: string) => page.getByRole("region", { name: "试运行补充信息" }).filter({ hasText: question });
    const first = questionCard(firstQuestion);
    await expect(first.getByRole("radio", { name: "工作日" })).toBeVisible({ timeout: 55_000 });
    await expect(page.getByRole("textbox", { name: "继续任务" })).toHaveAttribute("contenteditable", "false");
    await expect(page.locator(".session .task-approval-trigger")).toHaveText("完全访问");
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    await expect(page.locator(".entry .task-approval-trigger")).toHaveText("每次询问");
    await page.getByRole("button", { name: "消息中心 · 1 项待处理", exact: true }).click();
    await page.getByRole("region", { name: "消息中心" }).getByRole("button", { name: "去处理", exact: true }).click();
    await expect(page.locator(".session .session-bar b")).toHaveText(title);
    await expect(page.locator(".session .task-approval-trigger")).toHaveText("完全访问");
    await first.getByRole("radio", { name: "工作日" }).check();
    await first.getByRole("button", { name: "提交回答" }).click();
    const second = questionCard(secondQuestion);
    await second.getByRole("textbox").fill("45 天");
    await second.getByRole("button", { name: "提交回答" }).click();
    await questionCard(fileQuestion).getByRole("button", { name: "添加资料并继续试运行" }).click();

    const trial = page.locator(".history [data-run-id]").filter({ hasText: end });
    const retry = trial.getByRole("button", { name: "补充后重新试运行" });
    await expect(retry).toBeVisible({ timeout: 55_000 });
    expect(requests[1]).toContain("工作日");
    expect(requests[2]).toContain("45 天");
    expect(requests[4]).toContain(supplementalText);
    const state = () => page.evaluate(session => window.desk.state({ session, after: 0 }), host);
    const before = await state();
    const original = before.runs.find(run => run.trial && run.draftId === draft.id);
    expect(original?.status).toBe("completed");
    expect(original?.approvalMode).toBeUndefined();
    expect(before.runs.filter(run => run.draftId === draft.id && !run.trial).map(run => run.id)).toEqual([creation.id]);
    expect(before.events.filter(event => event.run === original?.id && event.type === "interaction.closed")).toHaveLength(3);

    await retry.click();
    await trial.getByRole("textbox", { name: "给这次试运行的补充" }).fill(retryAnswer);
    await trial.getByRole("button", { name: "重新试运行", exact: true }).click();
    await expect(page.getByText("已收到补充并重新试运行。", { exact: true })).toBeVisible({ timeout: 55_000 });
    const after = await state();
    const continued = after.events.find(event => event.type === "run.continued" && event.ref === original?.id);
    expect(after.runs.find(run => run.id === continued?.run)).toMatchObject({ trial: true, draftId: draft.id });
    expect(requests[5]).toContain(retryAnswer);
    expect(requests[5]).toContain(end);
  } finally {
    await app?.close().catch(() => undefined);
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
