import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import JSZip from "jszip";
import { createConnectorInstaller } from "../apps/desktop/connector-installer";
import { createExpertService } from "../packages/custom-experts";
import { createLocalSkills, skillKey } from "../packages/local-skills";

test("一句话创建通过模型识别时间和能力，确认之前不保存", async () => {
  test.setTimeout(120_000);
  const profile = await mkdtemp(join(tmpdir(), "steplume-schedule-e2e-"));
  const requests: { messages: { content: unknown }[]; tools?: unknown[] }[] = [];
  let modelReply = "";
  const server = createServer(async (request, response) => {
    if (request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    const reply = { id: randomUUID(), object: "chat.completion.chunk", created: 1, model: "schedule-test" };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [
      { delta: { role: "assistant", content: modelReply }, finish_reason: null },
      { delta: {}, finish_reason: "stop" },
    ]) response.write("data: " + JSON.stringify({ ...reply, choices: [{ index: 0, ...choice }] }) + "\n\n");
    response.end("data: [DONE]\n\n");
  });
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const experts = createExpertService(join(profile, "experts"));
    const expert = experts.createDraft({ patch: {
      name: "采购稽核专员", description: "核对历史采购价格及供应商异常", instructions: "按采购审核流程核对资料。",
    }, resources: [] });
    experts.enableDraft(expert.id, expert.revision);
    await writeFile(join(profile, "capabilities.json"), JSON.stringify({ hired: [expert.id] }));
    const skills = createLocalSkills(join(profile, "skills"));
    const skill = skills.createDraft({ patch: {
      name: "供应商报价比对", description: "按物料分组对比多个供应商报价", instructions: "以物料编码关联历史报价。",
    }, resources: [] });
    const skillId = skillKey(skill.id, skills.enableDraft(skill.id, skill.revision).version);
    const zip = new JSZip();
    zip.file("plugin.json", JSON.stringify({
      name: "order-ledger", version: "1.0.0", description: "查询采购历史订单和报价",
      extensions: { "ai.enjiu": {
        displayName: "订单账簿", auth: { type: "none" }, allowedTools: ["list_prices", "create_order"],
      } },
    }));
    zip.file("mcp.json", JSON.stringify({ mcpServers: { "order-ledger": { type: "http", url: "https://example.com/mcp" } } }));
    await createConnectorInstaller(join(profile, "connectors")).install({ bytes: await zip.generateAsync({ type: "uint8array" }) });

    modelReply = JSON.stringify({
      name: "月末报价核对", frequency: "monthly", clock: "09:30", startsOn: "2099-01-01", monthDay: 31,
      expertId: expert.id, skills: [skillId, "missing-skill"],
      connectors: [{ slug: "order-ledger", version: "9.9.9", tools: ["list_prices", "missing_tool"] }],
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("无法启动本地模型测试服务");
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await app.evaluate(({ app, safeStorage }, port) => {
      const fs = process.getBuiltinModule("fs");
      const path = process.getBuiltinModule("path");
      fs.writeFileSync(path.join(app.getPath("userData"), "connector-account.enc"), safeStorage.encryptString(JSON.stringify({
        endpoint: "http://127.0.0.1:" + port + "/api/v1", username: "schedule-test", token: "fixture", owner: "schedule-test",
      })));
    }, address.port);
    await page.evaluate(async port => window.desk.configure({
      provider: "custom", model: "schedule-test", apiKey: "fixture", enterprise: "", token: "",
      providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1:" + port + "/v1" } },
    }), address.port);
    await page.getByRole("button", { name: "定时工作", exact: true }).click();

    async function openDescription() {
      await page.getByRole("button", { name: "新建定时工作" }).click();
      await page.getByRole("button", { name: /通过对话创建/ }).click();
      return page.getByRole("dialog", { name: "用一句话创建定时工作" });
    }
    const input = "2099 年开始，每月最后一天上午九点半从业务系统核对历史报价，整理成表格。";
    const description = await openDescription();
    await description.getByRole("textbox", { name: "工作要求" }).fill(input);
    await description.getByRole("button", { name: "识别计划" }).click();

    const review = page.getByRole("dialog", { name: "确认识别的定时计划" });
    await expect(review).toBeVisible({ timeout: 55_000 });
    await expect(review.getByLabel("重复")).toHaveValue("monthly");
    await expect(review.getByLabel("时间", { exact: true })).toHaveValue("09:30");
    await expect(review.getByLabel("每月执行日")).toHaveValue("31");
    await expect(review.getByRole("button", { name: "采购稽核专员", exact: true })).toBeVisible();
    await expect(review.getByRole("button", { name: "移出 供应商报价比对" })).toBeVisible();
    await expect(review.getByRole("button", { name: "订单账簿", exact: true })).toHaveAttribute("title", "list_prices");
    const call = requests.at(-1)!;
    expect(JSON.stringify(call.messages)).toContain(input);
    expect(JSON.stringify(call.messages)).toContain("供应商报价比对");
    expect(JSON.stringify(call.messages)).toContain("订单账簿");
    expect(call.tools ?? []).toHaveLength(0);
    expect(await page.evaluate(async () => (await window.desk.schedules()).plans)).toHaveLength(0);
    expect(await page.evaluate(async () => (await window.desk.state()).runs)).toHaveLength(0);

    await review.getByRole("button", { name: "移除专家 采购稽核专员" }).click();
    await review.getByRole("button", { name: "创建并启用" }).click();
    await expect(review).toBeHidden();
    const plans = await page.evaluate(async () => (await window.desk.schedules()).plans);
    expect(plans[0]?.draft).toMatchObject({
      prompt: input, expertId: "", skills: [skillId],
      connectorSelections: [{ slug: "order-ledger", version: "1.0.0", tools: ["list_prices"] }],
    });

    modelReply = "无效计划";
    const retry = await openDescription();
    await retry.getByRole("textbox", { name: "工作要求" }).fill("明天再核对一次");
    await retry.getByRole("button", { name: "识别计划" }).click();
    await expect(retry.getByRole("alert")).toContainText("模型未返回有效", { timeout: 55_000 });
    await retry.getByRole("button", { name: "手动填写" }).click();
    await expect(page.getByPlaceholder("例如：每周教研动态简报")).toHaveValue("明天再核对一次");
    expect(await page.evaluate(async () => (await window.desk.schedules()).plans)).toHaveLength(1);
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
