import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { Store } from "../packages/agent-engine/store";
import { createLocalSkills, skillKey } from "../packages/local-skills";

test("未聘用专家时，通用助手可试运行和重跑当前技能草稿", async () => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-skill-trial-"));
  const profile = join(root, "profile");
  const example = "运费样例.txt";
  const exampleText = "示例包裹重 2.2 千克。";
  const instructions = "试算运费时，先读取随附运费样例，再按样例重量运行计费动作。";
  const title = "运费试算技能创建会话";
  const action = "calculate_fee";
  const firstResult = "样例包裹运费为 14 元。";
  const retryResult = "重新试算后运费为 11 元。";
  const supplement = "按 1.2 千克重新试算。";
  const oldInstallPrompt = "如果这个配置没问题，请在输入框输入“确认安装”，我来完成注册。";
  const requests: string[] = [];
  let key = "";
  const model = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    if (!raw) { response.writeHead(404).end(); return; }
    requests.push(raw);
    const plan = [
      { name: "read_skill_resource", args: { key, name: example } },
      { name: "run_skill_action", args: { key, action, input: JSON.stringify({ weight: 2.2 }) } },
      firstResult,
      { name: "run_skill_action", args: { key, action, input: JSON.stringify({ weight: 1.2 }) } },
      retryResult,
    ];
    const step = plan[requests.length - 1] ?? "已结束。";
    const tool = typeof step !== "string";
    const delta = tool ? { role: "assistant", tool_calls: [{ index: 0, id: "call_" + randomUUID().replaceAll("-", ""),
      type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] }
      : { role: "assistant", content: step };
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
    await mkdir(profile, { recursive: true });
    const source = join(root, example);
    await writeFile(source, exampleText);
    const skills = createLocalSkills(join(profile, "skills"));
    const draft = skills.createDraft({
      patch: {
        name: "运费试算", description: "按包裹重量试算运费", instructions,
        actions: [{
          id: action, language: "javascript", description: "按重量计算运费", input: "对象含 weight", output: "对象含 fee",
          script: "function run(input) { return { fee: 8 + 3 * Math.max(0, Math.ceil(input.weight - 1)) }; }",
          cases: [{ input: { weight: 1 }, expected: { fee: 8 } }],
        }],
      },
      resources: [{ name: example, source }],
    });
    key = skillKey(draft.id, "draft-" + draft.revision);
    const store = new Store(join(profile, "desktop.sqlite"));
    const ask = store.workspace(join(profile, "ask-space"), "ask");
    const host = store.createSession(ask, title);
    const creation = store.begin({ workspace: ask, requestId: randomUUID(), mode: "ask",
      agentId: "expert-builder", prompt: "创建运费试算技能", bases: [], builderDraftId: draft.id, draftRevision: draft.revision });
    skills.bindSession(draft.id, creation.session);
    skills.bindHostSession(draft.id, host);
    store.setSessionHost(creation.session, host);
    store.setSessionDraft(host, draft.id);
    store.finish(creation.id, "completed", "技能草稿已准备好。\n\n" + oldInstallPrompt);
    store.db.close();

    await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    if (!address || typeof address === "string") throw Error("无法启动测试模型");
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await page.evaluate(port => window.desk.configure({ provider: "custom", model: "trial-fixture", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: `http://127.0.0.1:${port}/v1` } } }), address.port);
    const catalog = await page.evaluate(() => window.desk.capabilities());
    expect(catalog.experts.filter(expert => expert.hired)).toHaveLength(0);
    await page.locator(".recent-list").getByText(title, { exact: true }).click();
    await expect(page.locator(".history")).toContainText("技能草稿已准备好。");
    await expect(page.locator(".history")).not.toContainText(oldInstallPrompt);
    await expect(page.getByRole("textbox", { name: "继续任务" })).toHaveAttribute("data-placeholder", "继续补充要求…");
    await expect(page.getByRole("combobox", { name: "试运行专家" })).toHaveCount(0);
    await page.getByRole("button", { name: "试运行", exact: true }).click();

    const trial = page.locator(".history [data-run-id]").filter({ hasText: firstResult });
    const retry = trial.getByRole("button", { name: "补充后重新试运行" });
    await expect(retry).toBeVisible({ timeout: 55_000 });
    expect(requests[0]).toContain("通用任务助手");
    expect(requests[0]).toContain(instructions);
    expect(requests[0]).toContain(key);
    expect(requests[1]).toContain(exampleText);
    expect(requests[2]).toMatch(/fee[^:]{0,6}:\s*14/);

    await retry.click();
    await trial.getByRole("textbox", { name: "给这次试运行的补充" }).fill(supplement);
    await trial.getByRole("button", { name: "重新试运行", exact: true }).click();
    await expect(page.getByText(retryResult, { exact: true })).toBeVisible({ timeout: 55_000 });
    expect(requests[3]).toContain("通用任务助手");
    expect(requests[3]).toContain(supplement);
    expect(requests[4]).toMatch(/fee[^:]{0,6}:\s*11/);

    const state = await page.evaluate(session => window.desk.state({ session, after: 0 }), host);
    const trials = state.runs.filter(run => run.trial && run.draftId === draft.id);
    expect(trials).toHaveLength(2);
    for (const run of trials) {
      expect(run).toMatchObject({ status: "completed", draftRevision: draft.revision });
      expect(state.events).toEqual(expect.arrayContaining([
        expect.objectContaining({ run: run.id, type: "skill.loaded", ref: key }),
        expect.objectContaining({ run: run.id, type: "tool.finished", text: "run_skill_action" }),
      ]));
    }
    expect(skills.isInstalled(draft.id)).toBe(false);
    await page.getByRole("button", { name: "确认安装", exact: true }).click();
    const installed = page.locator(".history").getByText(/已安装技能「运费试算」 · v1/);
    await expect(installed).toBeVisible();
    expect(skills.isInstalled(draft.id)).toBe(true);
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    await page.locator(".recent-list").getByText(draft.name, { exact: true }).click();
    await expect(installed).toBeVisible();
    await expect(page.locator(".history")).not.toContainText(oldInstallPrompt);
  } finally {
    await app?.close().catch(() => undefined);
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
