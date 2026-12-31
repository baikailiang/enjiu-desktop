import test from "node:test";
import assert from "node:assert/strict";
import type { AgentSpec } from "../packages/agent-engine/agents";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createAgentEngine,
  type FinishedTask,
} from "../packages/agent-engine";
for (const withProject of [false,true]) test(
  withProject ? "项目任务通过 DSH 读取附加目录，审批后自动落盘，后续会话继承相同工作区" : "真实 DSH 进程使用模型协议夹具完成工具调用与审批",
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "桌面 模型协议 "));
    const mainSpec: AgentSpec = {
      id: "custom-test-main",
      name: "测试主专家",
      prompt: "读取报价并生成报告。",
      tools: ["list_materials", "read_text", "create_report"],
      limits: { timeoutSeconds: 60, maxToolCalls: 20 },
    };
    const researchSpec: AgentSpec = {
      id: "custom-test-research",
      name: "测试只读专家",
      prompt: "只读查询并列出依据。",
      tools: ["list_materials", "read_text"],
      limits: { timeoutSeconds: 60, maxToolCalls: 20 },
    };
    await writeFile(join(root, "报价.md"), "交期 18 天");
    let requestedPath = "报价.md";
    let returnedMaterial = false,
      restoredContext = false,
      wantReport = false;
    let steps = 0;
    const seen = new Set<string>();
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const c of req) raw += c;
      if (!req.url?.includes("messages")) {
        res.writeHead(404).end();
        return;
      }
      const request = JSON.parse(raw);
      if (steps === 1)
        returnedMaterial = JSON.stringify(request.messages).includes(
          "交期 18 天",
        );
      if (steps === 3)
        restoredContext = JSON.stringify(request.messages).includes(
          "读取报价并生成报告",
        );
      for (const t of request.tools ?? []) seen.add(t.name);
      const id = "msg-" + ++steps,
        kind = steps <= 2 || wantReport ? "tool_use" : "text";
      wantReport = false;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      function emit(type: string, rest: object) {
        res.write(
          "event: " +
            type +
            "\ndata: " +
            JSON.stringify({ type, ...rest }) +
            "\n\n",
        );
      }
      emit("message_start", {
        message: {
          id,
          type: "message",
          role: "assistant",
          model: request.model,
          content: [],
          stop_reason: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      });
      if (kind === "tool_use") {
        const name = steps === 1 ? "read_text" : "create_report";
        emit("content_block_start", {
          index: 0,
          content_block: { type: kind, id: "call-" + steps, name, input: {} },
        });
        emit("content_block_delta", {
          index: 0,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify(
              steps === 1
                ? { path: requestedPath }
                : { content: "# 对比报告\n交期 18 天" },
            ),
          },
        });
      } else {
        emit("content_block_start", {
          index: 0,
          content_block: { type: "text", text: "" },
        });
        emit("content_block_delta", {
          index: 0,
          delta: { type: "text_delta", text: "报告已生成" },
        });
      }
      emit("content_block_stop", { index: 0 });
      emit("message_delta", {
        delta: {
          stop_reason: kind === "tool_use" ? "tool_use" : "end_turn",
          stop_sequence: null,
        },
        usage: { output_tokens: 12 },
      });
      emit("message_stop", {});
      res.end();
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const finished: FinishedTask[] = [];
    const profileRoot = withProject ? join(root,"profile") : root;
    await mkdir(profileRoot,{recursive:true});
    const engine = createAgentEngine({
      data: profileRoot, documents: withProject ? root : undefined,
      plugin: resolve("build/tools.mjs"),
      finished: (task) => finished.push(task),
      settings: () => ({
        model: "deepseek-v4-flash",
        apiKey: "fixture",
        enterprise: "",
        token: "",
      }),
    });
    try {
      const workspace = await engine.workspace(root),
        session = crypto.randomUUID();
      engine.store.db
        .prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
        .run(session, workspace, "测试", mainSpec.id);
      if (withProject) {
        const main = join(root,"项目"), extra=join(root,"补充报价");
        await Promise.all([mkdir(main),mkdir(extra)]);
        await writeFile(join(main,"报价.md"),"其他供应商");
        await writeFile(join(extra,"报价.md"),"交期 18 天");
        const storage = engine.projects!, project = storage.create("秋季采购",main);
        storage.change(project.id,"addFolder",extra);
        requestedPath=storage.get(project.id).folders[0].id + "/报价.md";
        engine.store.db.prepare("UPDATE sessions SET projectId=? WHERE id=?").run(project.id,session);
        storage.bind(session,project.id);
      }
      const profile = join(
        profileRoot,
        "dsh",
        workspace,
        session,
        "profiles",
        "sdk-minimal",
      );
      await mkdir(profile, { recursive: true });
      await writeFile(
        join(profile, "cordis.patch.yml"),
        JSON.stringify([
          {
            id: "llm-deepseek",
            name: "@deepseek-ai/dsh-llm-deepseek-api-key",
            config: { baseURL: "http://127.0.0.1:" + addr.port },
          },
        ]),
      );
      const mainContext = { spec: mainSpec, version: "1", kind: "custom" as const };
      const run = engine.start({
        workspace,
        session,
        agentId: mainSpec.id,
        requestId: "fixture",
        prompt: "读取报价并生成报告",
        bases: [],
      }, mainContext);
      const timer = setInterval(() => {
        const events = engine.store.snapshot().events;
        const open = events.find(
          (e) =>
            e.type === "interaction.approval" &&
            !events.some(
              (c) => c.ref === e.ref && c.type === "interaction.closed",
            ),
        );
        if (open) engine.answer(run, open.ref, "allow");
      }, 50);
      const deadline = setTimeout(() => void engine.cancel(run), 55000);
      try {
        await engine.active!.done;
      } finally {
        clearTimeout(deadline);
        clearInterval(timer);
      }
      const data = engine.store.snapshot();
      assert.equal(data.runs[0].status, "completed", data.runs[0].result);
      assert.deepEqual(
        finished.map((task) => ({
          id: task.id,
          session: task.session,
          status: task.status,
          title: task.title,
        })),
        [{ id: run, session, status: "completed", title: "测试" }],
      );
      assert.ok(data.events.some((e) => e.type === "artifact.created"));
      assert.deepEqual([...seen].sort(), [
        "create_csv_report",
        "create_excel_report",
        ...(withProject ? ["create_pptx_report"] : []),
        "create_report",
        "create_word_report",
        "list_materials",
        "read_excel",
        "read_text",
        "search_materials",
        "transform_table",
        "web_fetch",
      ]);
      assert.equal(returnedMaterial, true, "工作区文件内容应返回给模型");
      if (withProject) {
        const artifact = data.events.find(e=>e.type==="artifact.created")!;
        assert.equal(engine.store.db.prepare("SELECT state FROM artifact_files WHERE id=?").get(artifact.ref)?.state,"saved");
        const file = await engine.projects!.publish(artifact.ref);
        assert.ok(file.startsWith(await realpath(join(root,"项目","Steplume 成果"))));
        assert.match(await readFile(file,"utf8"),/交期 18 天/);
      }
      const followup = engine.start({
        workspace,
        session,
        agentId: mainSpec.id,
        requestId: "followup",
        prompt: "继续上次的任务",
        bases: [],
      }, mainContext);
      await engine.active!.done;
      assert.equal(finished.length, 2);
      assert.deepEqual(finished[1], {
        id: followup,
        session,
        status: "completed",
        title: "测试",
        prompt: "继续上次的任务",
      });
      assert.equal(
        engine.store.snapshot().runs.find((r) => r.id === followup)?.status,
        "completed",
      );
      assert.equal(restoredContext, true, "重启 DSH 后应恢复原上下文");
      const followEvents = engine.store.snapshot().events.filter((event) => event.run === followup);
      const followMetrics = followEvents.find((event) => event.type === "runtime.metrics");
      assert.ok(followMetrics, "后续会话应记录性能指标");
      assert.equal(JSON.parse(String(followMetrics!.detail || "{}")).mode, "reuse", "相同会话连续执行应复用执行环境");
      const followStages = followEvents.filter((event) => event.type === "runtime.timing").map((event) => event.text);
      assert.ok(followStages.includes("task_total"));
      assert.ok(followStages.includes("runtime_initialize"));
      wantReport = true;
      const denied = engine.start({
        workspace,
        session,
        agentId: mainSpec.id,
        requestId: "reject",
        prompt: "创建另一个报告",
        bases: [],
      }, mainContext);
      const rejectTimer = setInterval(() => {
        const event = engine.store
          .snapshot()
          .events.find(
            (e) => e.run === denied && e.type === "interaction.approval",
          );
        if (event) {
          clearInterval(rejectTimer);
          engine.answer(denied, event.ref, "deny");
        }
      }, 50);
      const rejectDeadline = setTimeout(
        () => void engine.cancel(denied),
        15000,
      );
      try {
        await engine.active!.done;
      } finally {
        clearInterval(rejectTimer);
        clearTimeout(rejectDeadline);
      }
      const refused = engine.store
        .snapshot()
        .events.filter((e) => e.run === denied);
      assert.ok(
        refused.some(
          (e) => e.type === "tool.failed" && e.text.includes("未批准"),
        ),
      );
      assert.ok(!refused.some((e) => e.type === "artifact.created"));
      const research = crypto.randomUUID();
      engine.store.db
        .prepare(
          "INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)",
        )
        .run(research, workspace, "只读测试", researchSpec.id);
      const otherProfile = join(
        profileRoot,
        "dsh",
        workspace,
        research,
        "profiles",
        "sdk-minimal",
      );
      await mkdir(otherProfile, { recursive: true });
      await writeFile(
        join(otherProfile, "cordis.patch.yml"),
        JSON.stringify([
          {
            id: "llm-deepseek",
            name: "@deepseek-ai/dsh-llm-deepseek-api-key",
            config: { baseURL: "http://127.0.0.1:" + addr.port },
          },
        ]),
      );
      assert.throws(
        () =>
          engine.start({
            workspace,
            session: research,
            agentId: mainSpec.id,
            requestId: "swap",
            prompt: "更换助手",
            bases: [],
          }, { spec: researchSpec, version: "1", kind: "custom" }),
        /不能切换助手/,
      );
      seen.clear();
      const researchContext = { spec: researchSpec, version: "1", kind: "custom" as const };
      const restricted = engine.start({
        workspace,
        session: research,
        agentId: researchSpec.id,
        requestId: "locked",
        prompt: "请保存报告",
        bases: [],
      }, researchContext);
      await engine.active!.done;
      assert.deepEqual([...seen].sort(), [
        "create_csv_report",
        "create_excel_report",
        ...(withProject ? ["create_pptx_report"] : []),
        "create_report",
        "create_word_report",
        "list_materials",
        "read_excel",
        "read_text",
        "search_materials",
        "transform_table",
        "web_fetch",
      ]);
      assert.equal(
        engine.store.snapshot().runs.find((r) => r.id === restricted)?.status,
        "completed",
      );
      assert.ok(
        !engine.store
          .snapshot()
          .events.some(
            (e) =>
              e.run === restricted &&
              ["artifact.created", "interaction.approval"].includes(e.type),
          ),
      );
      if (withProject) {
        const context = { spec: researchSpec, version: "1", kind: "custom" as const,
          selection: { id: researchSpec.id, name: researchSpec.name, prompt: researchSpec.prompt, previous: { id: mainSpec.id, name: mainSpec.name } } };
        const request = { workspace, session, agentId: researchSpec.id, requestId: "switch",
          prompt: "在同一项目中切换专家", bases: [] };
        const dir = engine.projects!.taskDir(session);
        assert.equal(engine.store.sessionExpertState(request)?.agentId, mainSpec.id);
        seen.clear();
        engine.start(request, context);
        await engine.active!.done;
        assert.equal(engine.store.sessionExpertState(request)?.agentId, researchSpec.id);
        assert.equal(engine.store.sessionExpertState(request)?.previousExpertId, mainSpec.id);
        assert.equal(engine.projects!.taskDir(session), dir);
        assert.deepEqual([...seen].sort(), [
          "create_csv_report",
          "create_excel_report",
          "create_pptx_report",
          "create_report",
          "create_word_report",
          "list_materials",
          "read_excel",
          "read_text",
          "search_materials",
          "transform_table",
          "web_fetch",
        ]);
      }
      const nextSpec = withProject ? researchSpec : mainSpec;
      const next = engine.start({
        workspace,
        session,
        agentId: nextSpec.id,
        requestId: "stop",
        prompt: "取消测试",
        bases: [],
      }, { spec: nextSpec, version: "1", kind: "custom" });
      await engine.cancel(next);
      assert.equal(
        engine.store.snapshot().runs.find((r) => r.id === next)?.status,
        "cancelled",
      );
    } finally {
      await engine.shutdown();
      server.closeAllConnections();
      server.close();
    }
  },
);
