import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createAgentEngine } from "../packages/agent-engine";

test(
  "没有选择专家时使用通用执行上下文完成任务",
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "steplume-no-expert-"));
    const server = createServer(async (request, response) => {
      for await (const _chunk of request) {
        // Drain the request body before responding.
      }
      const id = "no-expert-" + randomUUID();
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
          model: "fixture",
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
        delta: { type: "text_delta", text: "无专家任务已完成" },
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
    });
    try {
      const workspace = await engine.workspace(join(root, "ask"), "ask");
      const session = randomUUID();
      engine.store.db
        .prepare(
          "INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)",
        )
        .run(session, workspace, "无专家任务", "");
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
        id: "",
        name: "通用任务",
        prompt: "你是 Steplume 桌面工作台的通用任务助手。",
        tools: [],
        limits: { timeoutSeconds: 60, maxToolCalls: 10 },
      };
      const runId = engine.start(
        {
          workspace,
          session,
          mode: "ask",
          agentId: "",
          fileAccess: false,
          skills: [],
          connectors: [],
          requestId: "no-expert-fixture",
          prompt: "直接回答，不需要专家",
          bases: [],
        },
        { spec, version: "", kind: "builtin" },
      );
      const deadline = setTimeout(() => void engine.cancel(runId), 60000);
      try {
        await engine.active!.done;
      } finally {
        clearTimeout(deadline);
      }
      const snapshot = engine.store.snapshot();
      const run = snapshot.runs.find((item) => item.id === runId);
      assert.equal(run?.status, "completed", run?.result);
      assert.equal(snapshot.sessions.find((item) => item.id === session)?.agentId ?? "", "");
      const usage = engine.store.usage.summary("");
      assert.equal(usage.totals.calls, 1);
      assert.equal(usage.totals.inputTokens, 8);
      assert.equal(usage.totals.outputTokens, 10);
      assert.equal(usage.byModel.length, 1);
      assert.equal(usage.byModel[0]?.model, "deepseek-v4-flash");
      assert.ok(usage.byModel[0]?.provider);
      const page = engine.store.usage.page("", { limit: 50 });
      assert.equal(page.total, 1);
      assert.equal(page.items[0]?.inputTokens, 8);
      assert.equal(page.items[0]?.outputTokens, 10);
      assert.equal(page.items[0]?.model, "deepseek-v4-flash");
      assert.equal(page.items[0]?.source, "task");
      for (let i = 0; i < 4; i++)
        engine.store.log(runId, "usage.updated", JSON.stringify({ inputTokens: 1, outputTokens: 1 }),
          "", "", JSON.stringify({ provider: "deepseek", model: "deepseek-v4-flash" }));
      const firstPage = engine.store.usage.page("", { limit: 2 });
      assert.equal(firstPage.total, 5);
      assert.equal(firstPage.items.length, 2);
      assert.equal(typeof firstPage.next, "number");
      const secondPage = engine.store.usage.page("", { limit: 2, before: firstPage.next! });
      assert.equal(secondPage.total, 5);
      assert.equal(secondPage.items.length, 2);
      assert.equal(typeof secondPage.next, "number");
    } finally {
      await engine.shutdown().catch(() => {});
      server.closeAllConnections();
      server.close();
    }
  },
);
