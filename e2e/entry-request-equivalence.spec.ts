import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import { createExpertService } from "../packages/custom-experts";

test("新建聊天和新建任务的意图识别与提交参数保持业务等价", async () => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), "steplume-entry-request-"));
  const profile = join(root, "profile");
  await mkdir(profile, { recursive: true });
  const experts = createExpertService(join(profile, "experts"));
  const expert = experts.createDraft({
    patch: {
      name: "课程设计顾问",
      description: "依据课程标准给出课程建设建议",
      instructions: "围绕课程目标、教学活动和评价方式给出可执行建议。",
      skills: [
        { id: "rubric", name: "评价量规生成", instructions: "根据课程目标生成评价量规。" },
        { id: "standard-check", name: "课程标准核对", instructions: "核对课程标准中的考核要求。" },
      ],
      samples: [],
    },
    resources: [],
  });
  experts.enableDraft(expert.id, expert.revision);
  await writeFile(join(profile, "capabilities.json"), JSON.stringify({ hired: [expert.id] }));

  const connector = {
    source: "local",
    slug: "campus-kb",
    name: "campus-kb",
    version: "1.0.0",
    enabled: true,
    installedAt: 1,
    displayName: "校内知识库",
    description: "校内制度与培养方案资料",
    category: "知识库",
    authType: "none",
    mcpUrl: "http://127.0.0.1:1/mcp",
    status: "已连接",
  };
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    await app.evaluate(({ ipcMain }, fixture) => {
      const intents: unknown[] = [];
      const submissions: unknown[] = [];
      Reflect.set(globalThis, "entryRequestIntents", intents);
      Reflect.set(globalThis, "entryRequestSubmissions", submissions);
      for (const channel of ["connectorPlugins", "attachments:pick", "classifyCapabilityIntent", "submitTask"])
        ipcMain.removeHandler(channel);
      ipcMain.handle("connectorPlugins", () => [fixture.connector]);
      ipcMain.handle("attachments:pick", () => [{
        index: 0,
        name: "课程标准.pdf",
        ok: true,
        attachment: { id: "fixture-pdf", name: "课程标准.pdf", size: 2048, readable: true },
      }]);
      ipcMain.handle("classifyCapabilityIntent", (_event, input: Record<string, unknown>) => {
        intents.push({
          message: input.message ?? null,
          session: input.session ?? null,
          draftId: input.draftId ?? null,
          hasRequestId: typeof input.requestId === "string" && input.requestId.length > 0,
          clickedAtType: typeof input.clickedAt,
        });
        return { action: "normal", confidence: 1 };
      });
      ipcMain.handle("submitTask", (_event, input: Record<string, unknown>) => {
        const normalized: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(input)) {
          if (key === "requestId") continue;
          if (key === "clickedAt") continue;
          normalized[key] = value;
        }
        submissions.push({
          hasRequestId: typeof input.requestId === "string" && /^[0-9a-f-]{36}$/i.test(String(input.requestId)),
          clickedAtNumber: typeof input.clickedAt === "number" && Number.isFinite(input.clickedAt),
          payload: normalized,
        });
        throw Error("测试已拦截发送");
      });
    }, { connector });
    const page = await app.firstWindow();
    await page.reload();
    await page.locator(".app-body").waitFor();
    await page.locator(".entry").waitFor();
    await expect(page.locator(".entry .task-composer")).toBeVisible();
    const composer = page.locator(".entry .task-composer");
    const editor = composer.getByRole("textbox");
    const plainText = () => editor.evaluate(el => {
      const clone = el.cloneNode(true) as HTMLElement;
      clone.querySelectorAll(".inline-chip, .tchip").forEach(node => node.remove());
      return (clone.innerText || "").replace(/\u200b/g, "").replace(/\n+$/, "");
    });
    const picker = () => page.getByRole("dialog", { name: "添加任务内容" });

    const openPlus = async () => {
      await composer.getByRole("button", { name: /^添加文件、/ }).click();
      await expect(picker()).toBeVisible();
    };
    const pickExpert = async (name: string) => {
      await openPlus();
      await picker().getByRole("button", { name: "专家", exact: true }).click();
      await picker().locator(".pkrow").filter({ hasText: name }).click();
      await expect(picker()).toHaveCount(0);
    };
    const pickConnector = async (name: string) => {
      await openPlus();
      await picker().getByRole("button", { name: "连接器", exact: true }).click();
      await picker().locator(".pkrow").filter({ hasText: name }).click();
      await expect(picker()).toHaveCount(0);
    };
    const pickSkill = async (name: string) => {
      await openPlus();
      await picker().getByRole("button", { name: "技能", exact: true }).click();
      await picker().locator(".pkrow").filter({ hasText: name }).click();
      await expect(picker()).toHaveCount(0);
    };
    const pickLocalFile = async () => {
      await openPlus();
      await page.getByRole("button", { name: "本地文件", exact: true }).click();
      await expect(page.locator(".entry").locator(".attachment-card, .inline-chip").filter({ hasText: "课程标准.pdf" }).first()).toBeVisible();
    };
    const submitAndWait = async () => {
      const before = await app!.evaluate(() => Reflect.get(globalThis, "entryRequestSubmissions").length);
      await composer.getByRole("button", { name: /^(开始工作|提问)$/ }).click();
      await expect(page.getByText(/测试已拦截发送/)).toBeVisible();
      await expect.poll(() => app!.evaluate(() => Reflect.get(globalThis, "entryRequestSubmissions").length)).toBe(before + 1);
    };

    // 场景一：新建聊天，选择专家（联动随包技能）、连接器和普通文档附件。
    await page.getByRole("button", { name: "新建聊天", exact: true }).click();
    await editor.fill("请分析这份材料");
    expect(await plainText()).toBe("请分析这份材料");
    await pickExpert("课程设计顾问");
    await pickConnector("校内知识库");
    await pickLocalFile();
    expect(await plainText()).toBe("请分析这份材料");
    await submitAndWait();

    // 场景二：新建任务，手动选择技能并添加普通文档附件，正文保持不变。
    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    await editor.fill("请分析，给出建议。");
    await pickSkill("评价量规生成");
    await pickLocalFile();
    expect(await plainText()).toBe("请分析，给出建议。");
    await submitAndWait();

    const recorded = await app.evaluate(() => ({
      intents: Reflect.get(globalThis, "entryRequestIntents"),
      submissions: Reflect.get(globalThis, "entryRequestSubmissions"),
    }));
    const intents = recorded.intents as Array<{ message: string; hasRequestId: boolean; clickedAtType: string; session: unknown; draftId: unknown }>;
    const submissions = recorded.submissions as Array<{ hasRequestId: boolean; clickedAtNumber: boolean; payload: Record<string, unknown> }>;
    expect(intents).toHaveLength(2);
    expect(intents.map(item => item.message)).toEqual(["请分析这份材料", "请分析，给出建议。"]);
    expect(intents.every(item => item.hasRequestId && item.clickedAtType === "number")).toBe(true);
    expect(submissions).toHaveLength(2);
    expect(submissions.every(item => item.hasRequestId && item.clickedAtNumber)).toBe(true);

    const [chat, task] = submissions.map(item => item.payload);
    expect(chat).toMatchObject({
      prompt: "请分析这份材料",
      mode: "ask",
      expertId: expert.id,
      skills: ["rubric", "standard-check"],
      connectorSelections: [{ slug: "campus-kb", tools: [] }],
      attachments: ["fixture-pdf"],
      bases: [],
    });
    expect(chat.fileRefs).toBeUndefined();
    expect(chat.plazaRefs).toBeUndefined();
    expect(chat.taskReference).toBeUndefined();
    expect(task).toMatchObject({
      prompt: "请分析，给出建议。",
      mode: "do",
      skills: ["rubric"],
      attachments: ["fixture-pdf"],
      bases: [],
    });
    expect(task.expertId).toBeUndefined();
    expect(task.connectorSelections).toBeUndefined();
    expect(task.fileRefs).toBeUndefined();
    expect(task.plazaRefs).toBeUndefined();
    expect(task.taskReference).toBeUndefined();

    const output = process.env.STEPLUME_ENTRY_REQUEST_QA_FILE;
    if (output) {
      const normalized = submissions.map(item => ({
        ...item,
        payload: item.payload.expertId === expert.id
          ? { ...item.payload, expertId: "<selected-expert>" }
          : item.payload,
      }));
      await writeFile(output, JSON.stringify({ intents, submissions: normalized }, null, 2));
    }
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }).catch(() => undefined);
  }
});
