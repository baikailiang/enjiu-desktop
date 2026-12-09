import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createAgentEngine } from "../packages/agent-engine";


test(
  "问一问在没有工作区文件权限时走无工具执行",
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "steplume-ask-"));
    let served = 0;
    const toolLists: string[][] = [];
    const prompts: string[] = [];
    const captured: Array<{ runId: string; session: string; user: string; assistant: string }> = [];
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
    const server = createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      if (!request.url?.includes("messages")) {
        response.writeHead(404).end();
        return;
      }
      const payload = JSON.parse(raw);
      prompts.push(JSON.stringify(payload.system));
      toolLists.push(
        (payload.tools ?? []).map((tool: { name: string }) => tool.name),
      );
      const id = "ask-" + ++served;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const emit = (type: string, rest: object) =>
        response.write(
          "event: " +
            type +
            "\ndata: " +
            JSON.stringify({ type, ...rest }) +
            "\n\n",
        );
      emit("message_start", {
        message: {
          id,
          type: "message",
          role: "assistant",
          model: payload.model,
          content: [],
          stop_reason: null,
          usage: { input_tokens: 8, output_tokens: 0 },
        },
      });
      emit("content_block_start", {
        index: 0,
        content_block: { type: "text", text: "" },
      });
      emit("content_block_delta", {
        index: 0,
        delta: { type: "text_delta", text: "这是不读取本地文件的" },
      });
      await responseGate;
      emit("content_block_delta", {
        index: 0,
        delta: { type: "text_delta", text: "纯问答回答" },
      });
      emit("content_block_stop", { index: 0 });
      emit("message_delta", {
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 10 },
      });
      emit("message_stop", {});
      response.end();
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    await mkdir(join(root, "ask"), { recursive: true });
    const engine = createAgentEngine({
      data: root,
      plugin: resolve("build/tools.mjs"),
      settings: () => ({
        model: "deepseek-v4-flash",
        apiKey: "fixture",
        enterprise: "",
        token: "",
      }),
      memory: () => ({ enabled: true, items: [] }),
      longMemory: {
        context: () => ({ owner: "fixture", epoch: 0, startedAt: Date.now() }),
        recall: async () => [{ title: "个人记忆", lines: ["用户偏好先给结论"] }],
        remember: (_context, runId, session, user, assistant) => {
          captured.push({ runId, session, user, assistant });
        },
      },
    });
    try {
      const workspace = await engine.workspace(join(root, "ask"), "ask"),
        session = randomUUID();
      engine.store.db
        .prepare(
          "INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)",
        )
        .run(session, workspace, "纯问答", "custom-test-ask");
      const profile = join(
        root,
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
            config: { baseURL: "http://127.0.0.1:" + address.port },
          },
        ]),
      );
      const spec = {
        id: "custom-test-ask",
        name: "测试问答",
        prompt: "你是问答测试助手。",
        tools: [],
        limits: { timeoutSeconds: 60, maxToolCalls: 10 },
      };
      const runId = engine.start({
        workspace,
        session,
        mode: "ask",
        agentId: spec.id,
        fileAccess: false,
        skills: [],
        connectors: [],
        requestId: "ask-fixture",
        prompt: "不需要文件，请直接回答这个问题",
        bases: [],
      }, { spec, version: "1", kind: "custom" });
      const deadline = setTimeout(() => void engine.cancel(runId), 60000);
      try {
        const finished = engine.active!.done;
        try {
          for (let i = 0; !engine.liveAnswer(runId) && engine.active && i < 1000; i++) await delay(50);
          assert.equal(engine.liveAnswer(runId), "这是不读取本地文件的");
          assert.ok(!engine.store.eventsSince([runId], 0).some(event => event.type === "message.delta"));
        } finally {
          releaseResponse();
        }
        await finished;
      } finally {
        clearTimeout(deadline);
      }
      const snapshot = engine.store.snapshot();
      const run = snapshot.runs.find((item) => item.id === runId);
      assert.equal(run?.status, "completed", run?.result);
      assert.equal(engine.liveAnswer(runId), undefined);
      assert.equal(run?.mode, "ask");
      assert.ok(prompts.some(prompt => prompt?.includes("用户偏好先给结论")));
      assert.deepEqual(captured, [{
        runId,
        session,
        user: "不需要文件，请直接回答这个问题",
        assistant: "这是不读取本地文件的纯问答回答",
      }]);
      assert.deepEqual(toolLists.flat(), ["web_fetch"]);
      assert.ok(
        !snapshot.events.some(
          (event) => event.run === runId && event.type === "tool.started",
        ),
      );
      assert.match(
        snapshot.events
          .filter((event) => event.run === runId && event.type === "message.delta")
          .map((event) => event.text)
          .join("\n"),
        /纯问答回答/,
      );
    } finally {
      await engine.shutdown().catch(() => {});
      server.closeAllConnections();
      server.close();
    }
  },
);
