import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import test from "node:test";
import JSZip from "jszip";
import { createConnectorInstaller } from "../apps/desktop/connector-installer";
import { createConnectorVault } from "../apps/desktop/connector-vault";
import { createConnectorRuntime } from "../apps/desktop/connector-runtime";

function packageBytes(plugin: Record<string, unknown>, url: string) {
  const zip = new JSZip();
  zip.file("plugin.json", JSON.stringify(plugin));
  zip.file("mcp.json", JSON.stringify({
    mcpServers: { demo: { type: "streamable-http", url } },
  }));
  return zip.generateAsync({ type: "uint8array" });
}

function mockMcp() {
  const calls: Array<{ path: string; headers: Record<string, string>; args: Record<string, unknown> }> = [];
  const server = createServer(async (request, response) => {
    const path = request.url ?? "";
    if (request.method === "GET") {
      response.writeHead(405).end();
      return;
    }
    let raw = "";
    for await (const chunk of request) raw += chunk;
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw);
    } catch {
      response.writeHead(400).end();
      return;
    }
    const id = body.id;
    const method = String(body.method ?? "");
    const respond = (result: unknown) =>
      response.writeHead(200, {
        "Content-Type": "application/json",
        "mcp-session-id": "mock-session",
      }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    if (method === "initialize") {
      respond({
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "mock", version: "1" },
      });
      return;
    }
    if (method === "notifications/initialized") {
      response.writeHead(202).end();
      return;
    }
    if (method === "server/discover") {
      respond({
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "mock", version: "1" },
      });
      return;
    }
    if (method === "tools/list") {
      respond({
        tools: [{
          name: "echo",
          annotations: { readOnlyHint: true },
          description: "Echo text",
          inputSchema: {
            type: "object",
            properties: { text: { type: "string" } },
            required: ["text"],
          },
        }, { name: "modify", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } }],
      });
      return;
    }
    if (method === "tools/call") {
      const params = (body.params ?? {}) as Record<string, unknown>;
      calls.push({
        path,
        headers: Object.fromEntries(
          Object.entries(request.headers).map(([key, value]) => [
            key,
            Array.isArray(value) ? value.join(",") : String(value ?? ""),
          ]),
        ),
        args: (params.arguments ?? {}) as Record<string, unknown>,
      });
      respond({ content: [{ type: "text", text: String((params.arguments as any)?.text ?? "") }] });
      return;
    }
    response.writeHead(404).end();
  });
  return { server, calls };
}

test("MCP 连接器可发现工具、调用工具并注入跨连接器 Header", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-connector-mcp-"));
  const protect = (value: string) => Buffer.from(value);
  const unprotect = (value: Buffer) => value.toString();
  const { server, calls } = mockMcp();
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port + "/mcp";
  try {
    const installer = createConnectorInstaller(join(root, "connectors"), {
      allowInsecureLocalhost: true,
    });
    const sourcePlugin = {
      name: "source-connector",
      version: "1.0.0",
      description: "source",
      extensions: {
        "ai.enjiu": {
          auth: { type: "api-key", header: "X-Source-Key", valueTemplate: "${api_key}" },
        },
      },
    };
    const targetPlugin = {
      name: "target-connector",
      version: "1.0.0",
      description: "target",
      extensions: {
        "ai.enjiu": {
          displayName: "Target",
          allowedTools: ["echo"],
          scheduledReadOnly: true,
          auth: { type: "none" },
          injections: [{
            from: "source-connector",
            header: "X-Source-Token",
            valueTemplate: "${api_key}",
          }],
        },
      },
    };
    const sourceBytes = await packageBytes(sourcePlugin, base);
    const targetBytes = await packageBytes(targetPlugin, base);
    await installer.install({ bytes: sourceBytes });
    await installer.install({ bytes: targetBytes });
    const vault = createConnectorVault({
      root: join(root, "connectors"),
      owner: "test-owner",
      protect,
      unprotect,
    });
    vault.setApiKey("source-connector", "source-key");
    const runtime = createConnectorRuntime({
      installer,
      market: {} as never,
      vault: () => vault,
    });
    const prepared = await runtime.prepareRun([{
      slug: "target-connector",
      tools: [],
    }]);
    try {
      assert.equal(prepared.tools.length, 1);
      assert.equal(prepared.tools[0].toolName, "echo");
      const result = await prepared.call(prepared.tools[0].name, { text: "hello" });
      assert.equal(result, "hello");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].headers["x-source-token"], "source-key");
      assert.equal(calls[0].args.text, "hello");
    } finally {
      await prepared.close();
    }
    const selection = { slug: "target-connector", version: "1.0.0", tools: ["echo"] };
    await assert.rejects(runtime.prepareRun([{ ...selection, tools: ["modify"] }], true), /未开放/);
    await assert.rejects(runtime.prepareRun([{ ...selection, version: "2.0.0" }], true), /版本/);
    const scheduled = await runtime.prepareRun([selection], true);
    try {
      assert.equal(scheduled.tools[0].requiresApproval, false);
      assert.equal(await scheduled.call(scheduled.tools[0].name, { text: "定时执行" }), "定时执行");
    } finally {
      await scheduled.close();
    }
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
