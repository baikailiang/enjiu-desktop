import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ExcelJS from "exceljs";
import { createAgentEngine, type FinishedTask } from "../packages/agent-engine";
import type { AgentSpec } from "../packages/agent-engine/agents";

test("单文件授权只读取所选文件，表格工具与 Excel 成果落盘", { timeout: 80000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-grant-"));
  const askRoot = join(root, "ask");
  await mkdir(askRoot);
  const book = new ExcelJS.Workbook();
  book.addWorksheet("报价").addRows([
    ["供应商", "金额", "交期"],
    ["甲公司", 1200, 12],
    ["乙公司", 800, ""],
  ]);
  const quote = join(root, "甲报价.xlsx");
  await book.xlsx.writeFile(quote);
  const secret = join(root, "乙报价.xlsx");
  await book.xlsx.writeFile(secret);

  let steps = 0;
  let handle = "";
  const toolResults: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (!req.url?.includes("messages")) {
      res.writeHead(404).end();
      return;
    }
    const request = JSON.parse(raw);
    const id = "msg-" + ++steps;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, rest: object) => {
      res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...rest }) + "\n\n");
    };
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
    const conversation = JSON.stringify(request.messages);
    const found = handle || /"table":"table:([0-9a-f-]+)"/i.exec(conversation)?.[1] || "";
    const calls: Record<number, { name: string; input: Record<string, unknown> }> = {
      1: { name: "read_excel", input: { path: "file:grant-甲" } },
      2: { name: "read_excel", input: { path: "file:grant-甲/../乙报价.xlsx" } },
      3: { name: "search_materials", input: { query: "甲" } },
      4: {
        name: "transform_table",
        input: {
          plan: JSON.stringify({
            sources: [{ ref: "file:grant-甲", sheet: "报价" }],
            ops: [{ type: "group", by: ["供应商"], agg: [{ column: "金额", fn: "sum", as: "金额合计" }] }],
          }),
        },
      },
      5: {
        name: "create_excel_report",
        input: {
          content: JSON.stringify({
            title: "报价汇总",
            sheets: [{ name: "汇总", source: "table:" + found }],
          }),
        },
      },
    };
    const call = calls[steps];
    if (call) {
      emit("content_block_start", {
        index: 0,
        content_block: { type: "tool_use", id: "call-" + steps, name: call.name, input: {} },
      });
      emit("content_block_delta", {
        index: 0,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) },
      });
    } else {
      emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: "已完成" } });
    }
    emit("content_block_stop", { index: 0 });
    emit("message_delta", {
      delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 12 },
    });
    emit("message_stop", {});
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const finished: FinishedTask[] = [];
  const engine = createAgentEngine({
    data: root,
    documents: root,
    plugin: resolve("build/tools.mjs"),
    finished: (task) => finished.push(task),
    settings: () => ({
      model: "deepseek-v4-flash",
      apiKey: "fixture",
      enterprise: "",
      token: "",
    }),
  });
  const spec: AgentSpec = {
    id: "material-test",
    name: "资料测试",
    prompt: "按授权资料完成表格任务。",
    tools: ["read_excel", "transform_table", "create_excel_report"],
    limits: { timeoutSeconds: 60, maxToolCalls: 20 },
  };
  try {
    const workspace = await engine.workspace(askRoot, "ask");
    const session = crypto.randomUUID();
    engine.store.db
      .prepare("INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)")
      .run(session, workspace, "表格任务", spec.id);
    const profile = join(root, "dsh", workspace, session, "profiles", "sdk-minimal");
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
    const run = engine.start(
      {
        workspace,
        session,
        agentId: spec.id,
        requestId: "grant",
        prompt: "汇总报价",
        bases: [],
        fileAccess: true,
        materialFiles: [{ id: "grant-甲", name: "甲报价.xlsx", path: quote }],
      },
      { spec, version: "1", kind: "custom" },
    );
    const timer = setInterval(() => {
      const events = engine.store.snapshot().events;
      const open = events.find(
        (event) =>
          event.type === "interaction.approval" &&
          !events.some((closed) => closed.ref === event.ref && closed.type === "interaction.closed"),
      );
      if (open) engine.answer(run, open.ref, "allow");
      const table = engine.store.db
        .prepare("SELECT result FROM calls WHERE run=? ORDER BY rowid")
        .all(run) as Array<{ result: string | null }>;
      const transform = table.find((row) => row.result?.includes('"table":"table:'));
      if (transform?.result) handle = JSON.parse(transform.result).table?.slice(6) ?? "";
    }, 30);
    const guard = setTimeout(() => void engine.cancel(run), 70000);
    try {
      await engine.active!.done;
    } finally {
      clearTimeout(guard);
      clearInterval(timer);
    }
    const snapshot = engine.store.snapshot();
    assert.equal(snapshot.runs.find((item) => item.id === run)?.status, "completed");
    const results = (
      engine.store.db.prepare("SELECT result FROM calls WHERE run=? ORDER BY rowid").all(run) as Array<{
        result: string | null;
      }>
    ).map((row) => String(row.result ?? ""));
    toolResults.push(...results);
    assert.match(results[0], /甲公司/);
    const denied = snapshot.events.find(
      (event) => event.type === "tool.failed" && event.text.startsWith("read_excel"),
    );
    assert.match(String(denied?.text ?? ""), /未授权/);
    assert.match(results[2], /file:grant-甲/);
    assert.match(results[3], /"rowCount":2/);
    assert.match(results[4], /"state":"saved"/);
    const artifact = snapshot.events.find((event) => event.type === "artifact.created");
    assert.ok(artifact);
    assert.equal(
      engine.store.db.prepare("SELECT state FROM artifact_files WHERE id=?").get(artifact!.ref)?.state,
      "saved",
    );
    const file = await engine.projects!.publish(artifact!.ref);
    assert.match(file, /\.xlsx$/);
    const bytes = await readFile(file);
    assert.equal(bytes.subarray(0, 2).toString(), "PK");
  } finally {
    await engine.shutdown().catch(() => {});
    server.close();
  }
});
