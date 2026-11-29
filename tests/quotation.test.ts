import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { createAgentEngine } from "../packages/agent-engine";
import { wordReport } from "../packages/agent-engine/office";
test(
  "报价审核：两份 Excel、选库与原文、人工确认和可读取的 Word 文件",
  { timeout: 80000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "桌面报价验收 ")),
      rule = "交期超过 15 天须说明原因。";
    for (const [vendor, days] of [
      ["甲", 12],
      ["乙", 18],
    ] as const) {
      const book = new ExcelJS.Workbook();
      book.addWorksheet("交期").addRows([
        ["供应商", "天数"],
        [vendor, days],
      ]);
      await book.xlsx.writeFile(join(root, vendor + ".xlsx"));
    }
    const urls: string[] = [];
    t.mock.method(
      globalThis,
      "fetch",
      async (url: string, opts: RequestInit) => {
        assert.equal(
          (opts.headers as Record<string, string>).Authorization,
          "Bearer user-fixture",
        );
        urls.push(url);
        if (url.includes("/knowledge/17/import-tasks?"))
          return Response.json({
            items: [{ filename: "采购规则", task_id: "doc-9" }],
            total: 1,
          });
        if (url.includes("/doc-9/chunks?"))
          return Response.json({
            items: [
              { chunk_index: 2, enabled: true, content: rule, section: "交期" },
            ],
          });
        if (url.endsWith("/doc-9/chunks/by-index/2"))
          return Response.json({
            chunk_index: 2,
            enabled: true,
            content: rule,
          });
        throw Error("意外的服务 URL " + url);
      },
    );
    let step = 0,
      evidence = "",
      history = "";
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const c of req) raw += c;
      const request = JSON.parse(raw);
      history = JSON.stringify(request.messages);
      if (step === 3)
        evidence =
          history.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i)?.[0] ??
          "";
      const action = [
        { name: "read_excel", args: { path: "甲.xlsx" } },
        { name: "read_excel", args: { path: "乙.xlsx" } },
        { name: "search_rules", args: { query: "交期" } },
        { name: "read_rule", args: { evidence } },
        {
          name: "create_word_report",
          args: {
            content:
              "# 报价审核\n甲.xlsx / 交期 B2 为 12 天；乙.xlsx / 交期 B2 为 18 天，须说明原因。[" +
              evidence +
              "]",
          },
        },
      ][step++];
      const kind = action ? "tool_use" : "text",
        id = "q-" + step;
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
        const name = action!.name;
        emit("content_block_start", {
          index: 0,
          content_block: { type: kind, id: "call-" + step, name, input: {} },
        });
        emit("content_block_delta", {
          index: 0,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify(action!.args),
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
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const engine = createAgentEngine({
      data: root,
      plugin: resolve("build/tools.mjs"),
      settings: () => ({
        model: "deepseek-v4-flash",
        apiKey: "fixture",
        enterprise: "https://fixture.example/api/v1",
        token: "user-fixture",
      }),
    });
    try {
      const workspace = await engine.workspace(root),
        session = crypto.randomUUID();
      engine.store.db
        .prepare(
          "INSERT INTO sessions(id,workspace,title,agentId) VALUES (?,?,?,?)",
        )
        .run(session, workspace, "审核", "custom-quotation-test");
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
        id: "custom-quotation-test",
        name: "报价审核测试",
        prompt: "读取报价并生成审核报告。",
        tools: ["list_materials", "read_text", "read_excel", "search_rules", "read_rule", "create_word_report"],
        limits: { timeoutSeconds: 60, maxToolCalls: 20 },
      };
      const run = engine.start({
        workspace,
        session,
        agentId: spec.id,
        connectors: ["enterprise-knowledge"],
        prompt: "审核两份报价",
        requestId: "test",
        bases: ["17"],
      }, { spec, version: "1", kind: "custom" });
      const poll = setInterval(() => {
        const open = engine.store
          .snapshot()
          .events.find((e) => e.type === "interaction.approval");
        if (open) {
          clearInterval(poll);
          engine.answer(run, open.ref, "allow");
        }
      }, 50);
      const stop = setTimeout(() => void engine.cancel(run), 45000);
      try {
        await engine.active!.done;
      } finally {
        clearInterval(poll);
        clearTimeout(stop);
      }
      const events = engine.store.snapshot().events;
      assert.equal(
        events
          .filter((e) => e.type === "tool.failed")
          .map((e) => e.text)
          .join(";"),
        "",
      );
      assert.ok(history.includes("B2=12") && history.includes("B2=18"));
      assert.equal(urls.length, 3);
      const row = engine.store.db
        .prepare("SELECT content,format FROM artifacts WHERE run=?")
        .get(run);
      assert.equal(row?.format, "docx");
      const zip = await JSZip.loadAsync(await wordReport(String(row!.content)));
      const xml = await zip.file("word/document.xml")!.async("string");
      assert.ok(
        xml.includes(rule) &&
          xml.includes("doc-9") &&
          xml.includes(evidence) &&
          xml.includes("乙.xlsx"),
      );
    } finally {
      await engine.shutdown();
      server.closeAllConnections();
      server.close();
    }
  },
);
