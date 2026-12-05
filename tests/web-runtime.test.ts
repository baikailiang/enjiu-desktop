import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createAgentEngine } from "../packages/agent-engine";
import { startMockSite } from "../scripts/mock-site";

function edgeInstalled() {
  if (process.platform !== "win32") return false;
  return [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  ].some((file) => existsSync(file));
}

const skip = edgeInstalled() ? false : "未安装 Microsoft Edge";

test(
  "普通任务提供网址后可登录并读取页面，密码不进入模型或任务记录",
  { skip, timeout: 180000 },
  async () => {
    const password = "Engine-" + randomUUID().slice(0, 10);
    const site = await startMockSite({ password });
    const root = await mkdtemp(join(tmpdir(), "steplume-web-engine-"));
    const bodies: string[] = [];
    let served = 0;
    const server = createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      if (!request.url?.includes("messages")) {
        response.writeHead(404).end();
        return;
      }
      bodies.push(raw);
      const payload = JSON.parse(raw);
      const names = (payload.tools ?? []).map(
        (tool: { name: string }) => tool.name,
      );
      assert.ok(names.includes("web_login"), "网页工具应注册到 DSH: " + names.join(","));
      assert.ok(!names.includes("web_type"), "普通网页分析不应开放通用表单填写");
      const id = "msg-" + ++served;
      const calls = [
        { name: "web_open", input: { url: site.url + "/" } },
        { name: "web_login", input: {} },
        { name: "web_click", input: { element: "待审核报价" } },
        { name: "web_read", input: {} },
      ];
      const step = calls[served - 1];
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
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      });
      if (step) {
        emit("content_block_start", {
          index: 0,
          content_block: {
            type: "tool_use",
            id: "call-" + served,
            name: step.name,
            input: {},
          },
        });
        emit("content_block_delta", {
          index: 0,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify(step.input),
          },
        });
      } else {
        emit("content_block_start", {
          index: 0,
          content_block: { type: "text", text: "" },
        });
        emit("content_block_delta", {
          index: 0,
          delta: { type: "text_delta", text: "共 7 条待审核报价" },
        });
      }
      emit("content_block_stop", { index: 0 });
      emit("message_delta", {
        delta: {
          stop_reason: step ? "tool_use" : "end_turn",
          stop_sequence: null,
        },
        usage: { output_tokens: 12 },
      });
      emit("message_stop", {});
      response.end();
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const engine = createAgentEngine({
      data: root,
      plugin: resolve("build/tools.mjs"),
      legacyConnectors: false,
      settings: () => ({
        model: "deepseek-v4-flash",
        apiKey: "fixture",
        enterprise: "",
        token: "",
      }),
      web: {
        cli: resolve("node_modules/@playwright/mcp/cli.js"),
        baseDir: join(root, "web-runs"),
        headless: true,
        credentials: async () => ({ username: "demo", password }),
        takeover: async () => true,
      },
    });
    try {
      const workspace = await engine.workspace(root),
        session = randomUUID();
      engine.store.db
        .prepare(
          "INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)",
        )
        .run(session, workspace, "网页测试", "web");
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
      const runId = engine.start({
        workspace,
        session,
        requestId: "web-fixture",
        prompt: `登录演示门户 ${site.url}/ 并查询待审核报价数量`,
        bases: [],
      }, {
        kind: "custom", version: "1",
        spec: { id: "web", name: "网页测试", prompt: "按要求查询授权的演示门户。", tools: [],
          limits: { timeoutSeconds: 120, maxToolCalls: 12 } },
      });
      const answer = setInterval(() => {
        const events = engine.store.snapshot().events;
        const open = events.find(
          (event) =>
            event.type === "interaction.approval" &&
            !events.some(
              (closed) =>
                closed.ref === event.ref &&
                closed.type === "interaction.closed",
            ),
        );
        if (open) {
          try {
            engine.answer(runId, open.ref, "allow");
          } catch {}
        }
      }, 50);
      const deadline = setTimeout(() => void engine.cancel(runId), 120000);
      try {
        await engine.active!.done;
      } finally {
        clearInterval(answer);
        clearTimeout(deadline);
      }
      const snapshot = engine.store.snapshot();
      assert.equal(
        snapshot.runs.find((run) => run.id === runId)?.status,
        "completed",
        snapshot.runs.find((run) => run.id === runId)?.result,
      );
      const calls = engine.store.db
        .prepare("SELECT result FROM calls WHERE run=? ORDER BY id")
        .all(runId) as { result: string | null }[];
      const results = calls.map((row) => String(row.result ?? "")).join("\n");
      assert.match(results, /登录成功/);
      assert.match(results, /共 7 条待审核报价/);
      assert.ok(
        snapshot.events.some(
          (event) =>
            event.run === runId &&
            event.type === "web.status" &&
            event.text === "等待输入凭据",
        ),
      );
      assert.doesNotMatch(results, new RegExp(password));
      assert.doesNotMatch(
        snapshot.events.map((event) => event.text).join("\n"),
        new RegExp(password),
      );
      for (const body of bodies)
        assert.doesNotMatch(body, new RegExp(password), "模型请求不应包含密码");
      assert.equal(existsSync(join(root, "web-runs", runId)), false);
    } finally {
      await engine.shutdown().catch(() => {});
      server.closeAllConnections();
      server.close();
      await site.close();
    }
  },
);
