import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import JSZip from "jszip";
import {
  parseConnectorPlugin,
  renderInjectionHeader,
} from "../packages/connector-plugins";
import { createConnectorInstaller } from "../apps/desktop/connector-installer";
import { createConnectorVault } from "../apps/desktop/connector-vault";

function packageBytes() {
  const zip = new JSZip();
  zip.file("plugin.json", JSON.stringify({
    name: "demo-connector",
    version: "1.0.0",
    description: "测试连接器",
    extensions: {
      "ai.enjiu": {
        displayName: "演示连接器",
        category: "测试",
        auth: {
          type: "oauth",
          authorizeUrl: "https://auth.example.com/authorize",
          tokenUrl: "https://auth.example.com/token",
          clientId: "public-client",
          scopes: ["read"],
          header: "Authorization",
          valueTemplate: "Bearer ${access_token}",
        },
        injections: [{
          from: "source-connector",
          header: "X-Source-Token",
          valueTemplate: "${access_token}",
        }],
      },
    },
  }));
  zip.file("mcp.json", JSON.stringify({
    mcpServers: {
      demo: { type: "streamable-http", url: "https://mcp.example.com/mcp" },
    },
  }));
  return zip.generateAsync({ type: "uint8array" });
}

test("连接器包解析、安装、启停和卸载", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-connector-package-"));
  try {
    const bytes = await packageBytes();
    const parsed = parseConnectorPlugin({
      plugin: JSON.parse(await JSZip.loadAsync(bytes).then((zip) => zip.file("plugin.json")!.async("string"))),
      mcp: JSON.parse(await JSZip.loadAsync(bytes).then((zip) => zip.file("mcp.json")!.async("string"))),
      version: "1.0.0",
    });
    assert.equal(parsed.slug, "demo-connector");
    assert.equal(parsed.auth.type, "oauth");
    assert.equal(parsed.injections[0].header, "X-Source-Token");
    assert.equal(
      parseConnectorPlugin({
        plugin: { name: "demo-connector", version: "1.0.0" },
        mcp: { mcpServers: { demo: { type: "http", url: "https://mcp.example.com/mcp" } } },
        version: "1.0.0",
      }).mcpUrl,
      "https://mcp.example.com/mcp",
    );
    assert.throws(
      () => parseConnectorPlugin({
        plugin: { name: "demo-connector", version: "1.0.0" },
        mcp: { mcpServers: { demo: { type: "sse", url: "https://mcp.example.com/mcp" } } },
        version: "1.0.0",
      }),
      /MCP 连接方式暂不支持/,
    );
    assert.deepEqual(renderInjectionHeader(parsed.injections[0], "token-a"), [
      "X-Source-Token",
      "token-a",
    ]);

    const installer = createConnectorInstaller(join(root, "connectors"));
    const installed = await installer.install({
      bytes,
      expectedSha256: createHash("sha256").update(bytes).digest("hex"),
    });
    assert.equal(installed.slug, "demo-connector");
    assert.equal(installer.list().length, 1);
    installer.setEnabled("demo-connector", false);
    assert.equal(installer.get("demo-connector")?.enabled, false);
    await installer.remove("demo-connector");
    assert.equal(installer.list().length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("连接器包拒绝错误校验和和非法 MCP 地址", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-connector-invalid-"));
  try {
    const bytes = await packageBytes();
    const installer = createConnectorInstaller(join(root, "connectors"));
    await assert.rejects(
      () => installer.install({ bytes, expectedSha256: "0".repeat(64) }),
      /校验失败/,
    );
    assert.throws(
      () => parseConnectorPlugin({
        plugin: { name: "demo-connector", version: "1.0.0" },
        mcp: { mcpServers: { demo: { type: "streamable-http", url: "http://example.com/mcp" } } },
        version: "1.0.0",
      }),
      /HTTPS/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("连接器凭据保险箱按账号隔离并可重开", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-connector-vault-"));
  const protect = (value: string) => Buffer.from(value, "utf8");
  const unprotect = (value: Buffer) => value.toString("utf8");
  try {
    const vault = createConnectorVault({
      root,
      owner: "owner-a",
      protect,
      unprotect,
    });
    vault.setAccessToken("demo-connector", "access-a", Date.now() + 60_000);
    vault.setApiKey("demo-connector", "key-a");
    vault.setHeader("demo-connector", "X-Test", "value-a");
    assert.equal(vault.getAccessToken("demo-connector")?.token, "access-a");
    assert.equal(vault.getApiKey("demo-connector"), "key-a");
    assert.equal(vault.getHeaders("demo-connector")["X-Test"], "value-a");

    const reopened = createConnectorVault({
      root,
      owner: "owner-a",
      protect,
      unprotect,
    });
    assert.equal(reopened.getAccessToken("demo-connector")?.token, "access-a");

    await cp(join(root, "vaults", "owner-a"), join(root, "vaults", "owner-b"), { recursive: true });
    assert.throws(
      () => createConnectorVault({ root, owner: "owner-b", protect, unprotect }),
      /账号不匹配/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
