import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, chromium, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import JSZip from "jszip";
import { deliverDesktopCallback } from "./desktop-auth-fixture";

const webOrigin = process.env.STEPLUME_TEST_SCHOOL_WEB;
const apiOrigin = process.env.STEPLUME_TEST_SCHOOL_API;
const marketOnly = process.env.STEPLUME_TEST_SCHOOL_MARKET_ONLY === "1";
const password = "School-fixture-123!";

async function skillZip(marker: number, name: string) {
  const zip = new JSZip();
  zip.file("SKILL.md", "---\nname: " + name + "\ndescription: School score test\n---\nCall score_action to get the score.\n");
  zip.file("actions.json", JSON.stringify([{
    id: "score_action", language: "javascript", description: "返回验收值", input: "JSON 对象", output: "JSON 对象",
    script: "function run(input) { return { score: " + marker + " }; }",
    cases: [{ input: {}, expected: { score: marker } }],
  }]));
  return zip.generateAsync({ type: "nodebuffer" });
}

test(marketOnly ? "恢复的管理页面发布三种能力，桌面安装、更新、撤权和停用生效"
  : "学校管理页发布三种能力，授权成员在桌面执行并更新，撤权和停用拦截", async () => {
  test.skip(!webOrigin || !apiOrigin, "需要启动隔离的学校 Web 和后端测试服务");
  test.setTimeout(360_000);
  const temp = await mkdtemp(join(tmpdir(), "smp-"));
  const suffix = randomUUID().slice(0, 6);
  const names = { expert: "学校专家 " + suffix, skill: "学校技能 " + suffix, connector: "学校连接器 " + suffix };
  const apps: ElectronApplication[] = [];
  let next: (payload: string, tools: string[]) => { name: string; args: object } | string = () => "已完成";
  const model = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    if (!body.stream) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { content: '{"action":"normal","confidence":1}' } }],
      }));
      return;
    }
    const value = next(raw, (body.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name));
    const isText = typeof value === "string";
    const delta = isText ? { role: "assistant", content: value } : {
      role: "assistant", tool_calls: [{ index: 0, id: "call_" + randomUUID().replaceAll("-", ""),
        type: "function", function: { name: value.name, arguments: JSON.stringify(value.args) } }],
    };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const [data, reason] of [[delta, null], [{}, isText ? "stop" : "tool_calls"]] as const)
      res.write("data: " + JSON.stringify({ id: "cmpl-1", object: "chat.completion.chunk", model: "school-fixture", created: 1,
        choices: [{ index: 0, delta: data, finish_reason: reason }] }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  const browser = await chromium.launch({ channel: "msedge" });

  async function desktop(user: string) {
    const profile = join(temp, user);
    const warmCache = user === "school-buyer" && !marketOnly ? process.env.STEPLUME_TEST_SCHOOL_DSH_CACHE : undefined;
    if (warmCache) {
      await mkdir(profile, { recursive: true });
      await cp(warmCache, join(profile, "dsh-compile-cache"), { recursive: true });
    }
    const env = { ...process.env, STEPLUME_LOGIN_WEB_URL: webOrigin + "/desktop/login", STEPLUME_LOGIN_API_URL: apiOrigin + "/api/v1" };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    const app = await _electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    apps.push(app);
    await app.evaluate(({ shell }) => {
      shell.openExternal = async url => { Reflect.set(globalThis, "schoolTestLoginUrl", url); };
    });
    const page = await app.firstWindow();
    await page.getByRole("button", { name: "在浏览器登录", exact: true }).click({ timeout: 45_000 });
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "schoolTestLoginUrl"))).toContain("/desktop/login");
    const auth = await browser.newContext();
    try {
      const loginPage = await auth.newPage();
      await loginPage.goto(await app.evaluate(() => Reflect.get(globalThis, "schoolTestLoginUrl") as string));
      await loginPage.locator('[name="username"]').fill(user);
      await loginPage.locator('[name="password"]').fill(password);
      await loginPage.getByRole("button", { name: "登录并继续" }).click();
      const callback = await loginPage.getByRole("link", { name: "打开 Steplume" }).getAttribute("href", { timeout: 30_000 });
      await deliverDesktopCallback(app, callback!);
      await expect(page.locator(".app-body")).toBeVisible({ timeout: 45_000 });
    } finally { await auth.close(); }
    return { app, page };
  }

  async function listing(page: Page) {
    return page.evaluate(async names => ({
      expert: (await window.desk.expertMarket({})).items.filter(item => item.display_name === names.expert),
      skill: (await window.desk.skillMarket({})).items.filter(item => item.name === names.skill),
      connector: (await window.desk.connectorMarket({})).items.filter(item => item.display_name === names.connector),
    }), names);
  }

  async function ask(page: Page, fields: Record<string, unknown>, expected: string, connector = false, retry = true): Promise<string> {
    const prompt = "执行学校能力验收 " + randomUUID().slice(0, 6);
    const { runId, sessionId } = await page.evaluate(({ fields, prompt }) => window.desk.submitTask({
      requestId: crypto.randomUUID(), mode: fields.connectorSelections ? "do" : "ask",
      ...(fields.connectorSelections ? { approvalMode: "always" as const } : {}),
      prompt, bases: [], ...fields,
    }), { fields, prompt });
    if (connector) {
      const sidebar = page.locator(".recent-list button").filter({ hasText: prompt });
      await sidebar.first().click({ timeout: 25_000 });
      for (const title of [/联网准备已选连接器/, /允许调用连接器工具/]) {
        await page.getByRole("region", { name: "操作审批" }).filter({ hasText: title })
          .getByRole("button", { name: "允许本次操作", exact: true }).click({ timeout: 35_000 });
      }
    }
    const get = () => page.evaluate(id => window.desk.state().then(state => state.runs.find(item => item.id === id)), runId);
    await expect.poll(async () => ["completed", "failed", "cancelled", "interrupted"].includes((await get())?.status ?? ""),
      { timeout: 70_000 }).toBeTruthy();
    const result = (await get())?.result;
    if (retry && result?.includes("initialize timed out"))
      return ask(page, fields, expected, connector, false);
    expect(result).toContain(expected);
    return sessionId;
  }

  try {
    await new Promise<void>(done => model.listen(0, "127.0.0.1", done));
    const addr = model.address();
    if (!addr || typeof addr === "string") throw Error("测试模型未启动");
    const admin = await browser.newPage();
    admin.setDefaultTimeout(30_000);
    const credentials = await admin.request.post(apiOrigin + "/api/v1/auth/login", {
      form: { username: "school-admin", password },
    });
    expect(credentials.ok()).toBeTruthy();
    const accountToken = (await credentials.json()).access_token;
    await admin.addInitScript(token => localStorage.setItem("enjiu_token", token), accountToken);
    const { page: buyer } = await desktop("school-buyer");
    const { page: teacher, app: teacherApp } = await desktop("school-teacher");

    const paths = { expert: "experts", skill: "skills", connector: "connectors" };
    const kinds = ["expert", "skill", "connector"] as const;
    const itemRow = (kind: typeof kinds[number]) => admin.getByRole("row").filter({ hasText: names[kind] });
    const roleRow = () => admin.getByRole("row").filter({ hasText: "采购人员" });
    const editExpert = () => itemRow("expert").getByRole("button", { name: "配置", exact: true }).click();
    const editConnector = () => itemRow("connector").getByRole("button", { name: "接入配置", exact: true }).click();
    const openAccess = async (kind: typeof kinds[number]) => {
      if (kind === "expert") await editExpert();
      else await itemRow(kind).getByRole("button", { name: "编辑开放范围", exact: true }).click();
      await expect(roleRow()).toBeVisible();
    };
    const uploadSkill = async (marker: number) => {
      await admin.locator('input[type="file"]').setInputFiles({
        name: "skill.zip", mimeType: "application/zip", buffer: await skillZip(marker, names.skill),
      });
      await expect(admin.getByRole("heading", { name: names.skill, exact: true })).toBeVisible();
    };
    const saveExpert = async (marker: string) => {
      await admin.getByPlaceholder("写明专家角色、输出要求与边界。").fill("必须返回 " + marker);
      await admin.getByRole("button", { name: "保存配置", exact: true }).click();
      await expect(admin.getByText("专家配置已保存。", { exact: true })).toBeVisible();
      await admin.getByRole("button", { name: "返回专家列表", exact: true }).click();
    };
    const saveConnector = async (marker: number) => {
      await admin.getByPlaceholder("例如 https://academic.example.invalid/api/v1/timetable")
        .fill("https://school-market-fixture.test/orders/" + marker);
      await admin.getByRole("button", { name: "保存", exact: true }).click();
      await expect(admin.getByRole("heading", { name: names.connector, exact: true })).toBeVisible();
      await expect(admin.getByRole("button", { name: "测试接入", exact: true })).toBeEnabled();
      await admin.getByRole("button", { name: "测试接入", exact: true }).click();
      await expect(admin.getByText("连接成功", { exact: true })).toBeVisible();
      await admin.getByRole("button", { name: "返回连接器列表", exact: true }).click();
    };
    const grant = async () => {
      await roleRow().getByRole("button", { name: /^开放/ }).click();
      await expect(roleRow().getByText("已授权", { exact: true })).toBeVisible();
    };

    for (const kind of kinds) {
      await admin.goto(webOrigin + "/admin/" + paths[kind]);
      if (kind === "expert") {
        await admin.getByRole("button", { name: "新增专家", exact: true }).first().click();
        await admin.getByLabel("专家名称", { exact: true }).fill(names[kind]);
        await admin.getByRole("button", { name: "创建并配置", exact: true }).click();
        await saveExpert("SCHOOL-EXPERT-1");
        await itemRow(kind).getByRole("button", { name: "启用", exact: true }).click();
        await expect(itemRow(kind).getByRole("button", { name: "停用", exact: true })).toBeVisible();
        await openAccess(kind);
        await admin.getByText("角色与成员", { exact: true }).click();
        await admin.getByRole("combobox", { name: "管理成员所属角色" }).selectOption("20");
        const member = admin.getByRole("checkbox", { name: "school-buyer", exact: true });
        if (!await member.isChecked()) await member.click();
        await expect(member).toBeChecked();
      } else if (kind === "skill") {
        await admin.getByRole("button", { name: "导入技能", exact: true }).click();
        await uploadSkill(111);
        await admin.getByRole("button", { name: "启用技能", exact: true }).click();
        await expect(admin.getByRole("button", { name: "停用技能", exact: true })).toBeVisible();
        await admin.getByRole("button", { name: "编辑开放范围", exact: true }).click();
      } else {
        await admin.getByRole("button", { name: "新增连接器", exact: true }).first().click();
        await admin.getByPlaceholder("输入本校只读接口名称").fill(names[kind]);
        await saveConnector(1);
        await openAccess(kind);
        await admin.getByRole("button", { name: "启用连接器", exact: true }).click();
        await expect(admin.getByRole("button", { name: "停用连接器", exact: true })).toBeVisible();
      }
      expect((await listing(buyer))[kind]).toHaveLength(0);
      await grant();
      expect((await listing(buyer))[kind]).toHaveLength(1);
      expect((await listing(teacher))[kind]).toHaveLength(0);
    }

    await teacherApp.close();
    apps.splice(apps.indexOf(teacherApp), 1);
    const listed = await listing(buyer);
    const keys = {
      expert: listed.expert[0].bundle, skill: listed.skill[0].slug, connector: listed.connector[0].slug,
    };
    const initial = {
      expert: listed.expert[0].latest_version, skill: listed.skill[0].latest_version, connector: listed.connector[0].latest_version,
    };
    await buyer.evaluate(async ({ keys, port }) => {
      await window.desk.configure({ provider: "custom", model: "school-fixture", apiKey: "fixture", enterprise: "", token: "",
        providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1:" + port + "/v1" } } });
      await window.desk.expertMarketInstall(keys.expert);
      await window.desk.skillMarketInstall(keys.skill);
      await window.desk.connectorMarketInstall(keys.connector);
    }, { keys, port: addr.port });
    const runExpert = (marker: string) => {
      next = raw => raw.includes("必须返回 " + marker) ? marker : "缺少预期专家指令";
      return ask(buyer, { expertId: "market-" + keys.expert }, marker);
    };
    const runSkill = async (version: string, marker: number, session?: string) => {
      let step = 0;
      const key = "market:" + keys.skill + "@" + version;
      next = raw => {
        if (!step++) return { name: "load_skill", args: { key } };
        if (step === 2) return { name: "run_skill_action", args: { key, action: "score_action", input: "{}" } };
        return (raw.includes('"score":' + marker) || raw.includes('\\"score\\":' + marker))
          ? "SCHOOL-SKILL-" + marker : "未得到预期技能执行值";
      };
      const workspace = session ? await buyer.evaluate(id => window.desk.state()
        .then(state => state.sessions.find(item => item.id === id)?.workspace), session) : undefined;
      return ask(buyer, session ? { session, workspace } : { skills: ["market:" + keys.skill + "@" + initial.skill] }, "SCHOOL-SKILL-" + marker);
    };
    const runConnector = (number: number) => {
      const marker = "SCHOOL-ORDER-" + number;
      let called = false;
      next = (raw, tools) => {
        const tool = tools.find(name => name.endsWith("_query"));
        if (!called && tool) { called = true; return { name: tool, args: {} }; }
        return raw.includes(marker) ? marker : "未取得预期订单";
      };
      return ask(buyer, { connectorSelections: [{ slug: keys.connector, tools: ["query"], version: initial.connector }] }, marker, true);
    };
    let skillSession: string | undefined;
    if (!marketOnly) {
      await runExpert("SCHOOL-EXPERT-1");
      skillSession = await runSkill(initial.skill, 111);
      await runConnector(1);
    }

    for (const kind of kinds) {
      await admin.goto(webOrigin + "/admin/" + paths[kind]);
      if (kind === "expert") {
        await editExpert();
        await saveExpert("SCHOOL-EXPERT-2");
        await itemRow(kind).getByRole("button", { name: "发布更新", exact: true }).click();
        await expect(itemRow(kind).getByRole("button", { name: "发布更新", exact: true })).toHaveCount(0);
        await openAccess(kind);
      } else if (kind === "connector") {
        await editConnector();
        await saveConnector(2);
        await openAccess(kind);
        await admin.getByRole("button", { name: "发布更新", exact: true }).click();
        await expect(admin.getByRole("button", { name: "发布更新", exact: true })).toHaveCount(0);
      } else {
        await itemRow(kind).getByRole("button", { name: names.skill, exact: true }).click();
        await admin.getByRole("button", { name: "导入新版本", exact: true }).click();
        await uploadSkill(222);
        await admin.getByRole("button", { name: "发布更新", exact: true }).click();
        await expect(admin.getByRole("button", { name: "发布更新", exact: true })).toHaveCount(0);
        await admin.getByRole("button", { name: "查看版本记录", exact: true }).click();
        await expect(admin.getByText("共 2 个版本", { exact: true })).toBeVisible();
        await admin.getByRole("button", { name: "返回技能详情", exact: true }).click();
        await admin.getByRole("button", { name: "编辑开放范围", exact: true }).click();
      }
      const seen = (await listing(buyer))[kind][0].latest_version;
      expect(seen).not.toBe(initial[kind]);
      if (!marketOnly) {
        if (kind === "expert") await runExpert("SCHOOL-EXPERT-2");
        else if (kind === "skill") await runSkill(seen, 222, skillSession);
        else await runConnector(2);
      }
      await roleRow().getByRole("button", { name: "撤回授权", exact: true }).click();
      await admin.getByRole("dialog").getByRole("button", { name: "撤回授权", exact: true }).click();
      await expect(roleRow().getByText("未授权", { exact: true })).toBeVisible();
      expect((await listing(buyer))[kind]).toHaveLength(0);
      await verifyDisabled(kind);
      await grant();
      expect((await listing(buyer))[kind]).toHaveLength(1);
      const disable = kind === "expert" ? "停用" : kind === "skill" ? "停用技能" : "停用连接器";
      if (kind === "expert") await admin.getByRole("button", { name: "返回专家列表", exact: true }).click();
      await (kind === "expert" ? itemRow(kind) : admin).getByRole("button", { name: disable, exact: true }).click();
      await admin.getByRole("dialog").getByRole("button", { name: /^停用(?:专家|技能|连接器)?$/ }).click();
      await expect((kind === "expert" ? itemRow(kind) : admin).getByText("已停用", { exact: true })).toBeVisible();
      expect((await listing(buyer))[kind]).toHaveLength(0);
      await verifyDisabled(kind);
    }

    async function verifyDisabled(kind: typeof kinds[number]) {
      const result = await buyer.evaluate(async ({ kind, keys }) => {
        const desk = window.desk;
        if (kind === "expert") return (await desk.capabilities()).experts.find(item => item.bundle === keys.expert)?.unavailableReason;
        if (kind === "skill") return (await desk.capabilities()).skills.find(item => item.packageId === keys.skill)?.unavailableReason;
        return (await desk.connectorPlugins()).find(item => item.slug === keys.connector)?.unavailableReason;
      }, { kind, keys });
      expect(result).toMatch(/权限|授权|停用/);
      await expect(buyer.evaluate(({ kind, keys, initial }) => window.desk.submitTask({
        requestId: crypto.randomUUID(), mode: "ask", prompt: "尝试使用已撤回的学校能力", bases: [],
        ...(kind === "expert" ? { expertId: "market-" + keys.expert }
          : kind === "skill" ? { skills: ["market:" + keys.skill + "@" + initial.skill] }
            : { connectorSelections: [{ slug: keys.connector, tools: ["query"], version: initial.connector }] }),
      }), { kind, keys, initial })).rejects.toThrow(/权限|授权|停用/);
    }
  } finally {
    await Promise.allSettled(apps.map(app => app.close()));
    await browser.close();
    model.closeAllConnections();
    if (model.listening) await new Promise<void>(done => model.close(() => done()));
    await rm(temp, { recursive: true, force: true, maxRetries: 4 });
  }
});
