import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as tar from "tar";
import { createExpertMarketRegistry, fingerprintFiles } from "../packages/expert-market";
import { createCapabilityState } from "../apps/desktop/capability-state";
import type { Settings } from "../packages/contracts";

function plugin(bundle: string, version: string, agent = "你是报价审核专家。") {
  return {
    format: "enjiu-expert-1",
    bundle,
    version,
    displayName: "报价审核专家",
    profession: "采购与报价",
    displayDescription: "核对报价金额、交期和币种。",
    category: "采购",
    tags: ["报价"],
    quickPrompts: ["核对这两份报价"],
    agentName: "main",
    agents: ["main"],
    skills: [{ id: "check", name: "报价核对", tools: ["read_text"] }],
    permissions: {
      tools: ["read_text", "create_word_report"],
      connectors: [],
      limits: { timeoutSeconds: 900, maxToolCalls: 48 },
    },
  };
}

async function pack(root: string, bundle: string, version: string, agent = "你是报价审核专家。") {
  const source = join(root, "source-" + bundle + "-" + version);
  mkdirSync(join(source, "agents"), { recursive: true });
  mkdirSync(join(source, "skills", "check"), { recursive: true });
  mkdirSync(join(source, "resources"), { recursive: true });
  writeFileSync(join(source, "plugin.json"), JSON.stringify(plugin(bundle, version, agent)));
  writeFileSync(join(source, "agents", "main.md"), agent);
  writeFileSync(join(source, "skills", "check", "SKILL.md"), "逐项核对金额、交期与币种。");
  writeFileSync(join(source, "resources", "guide.md"), "核对规则。");
  const archive = join(root, bundle + "-" + version + ".tar.gz");
  await tar.c({ gzip: true, cwd: source, file: archive, portable: true }, [
    "plugin.json",
    "agents/main.md",
    "skills/check/SKILL.md",
    "resources/guide.md",
  ]);
  const bytes = readFileSync(archive);
  return {
    bytes,
    meta: {
      version,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      fingerprint: fingerprintFiles(source),
      resourceId: "ex_abcdef1234567890",
    },
  };
}

test("market registry installs, resolves, updates and uninstalls", async () => {
  const root = join(tmpdir(), "steplume-market-" + process.pid + "-" + Date.now());
  mkdirSync(root, { recursive: true });
  try {
    const registry = createExpertMarketRegistry(join(root, "plugins"));
    const first = await pack(root, "demo-expert", "1.0.0");
    const installed = await registry.install(first.bytes, first.meta);
    assert.equal(installed.id, "market-demo-expert");
    assert.equal(installed.version, "1.0.0");
    assert.equal(installed.skills[0].id, "check");
    assert.match(installed.agentMd, /报价审核/);
    assert.deepEqual(registry.list().map((item) => item.id), ["market-demo-expert"]);
    assert.ok(existsSync(join(registry.root, ".enjiu-plugin", "marketplace.json")));

    const second = await pack(root, "demo-expert", "1.1.0", "你是升级后的审核专家。");
    await registry.install(second.bytes, second.meta);
    assert.equal(registry.resolve("market-demo-expert").version, "1.1.0");
    assert.equal(registry.resolve("market-demo-expert", "1.0.0").version, "1.0.0");

    registry.uninstall("demo-expert");
    assert.equal(registry.list().length, 0);
    assert.throws(() => registry.resolve("market-demo-expert"), /未安装/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("market registry rejects tampered packages", async () => {
  const root = join(tmpdir(), "steplume-market-bad-" + process.pid + "-" + Date.now());
  mkdirSync(root, { recursive: true });
  try {
    const registry = createExpertMarketRegistry(join(root, "plugins"));
    const good = await pack(root, "demo-expert", "1.0.0");
    const tampered = Buffer.from(good.bytes);
    tampered[tampered.length - 5] ^= 0xff;
    await assert.rejects(() => registry.install(tampered, good.meta), /校验失败/);
    await assert.rejects(
      () => registry.install(good.bytes, { ...good.meta, fingerprint: "0".repeat(64) }),
      /指纹/,
    );
    await assert.rejects(
      () => registry.install(good.bytes, { ...good.meta, version: "9.9.9" }),
      /版本/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("market registry refuses modified files on summon", async () => {
  const root = join(tmpdir(), "steplume-market-mod-" + process.pid + "-" + Date.now());
  mkdirSync(root, { recursive: true });
  try {
    const registry = createExpertMarketRegistry(join(root, "plugins"));
    const pkg = await pack(root, "demo-expert", "1.0.0");
    await registry.install(pkg.bytes, pkg.meta);
    writeFileSync(join(registry.bundleDir("demo-expert"), "agents", "main.md"), "被篡改的提示词");
    assert.throws(() => registry.resolve("market-demo-expert"), /重新安装/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("market experts join the capability catalog and hire set", async () => {
  const root = join(tmpdir(), "steplume-market-cat-" + process.pid + "-" + Date.now());
  mkdirSync(root, { recursive: true });
  try {
    const registry = createExpertMarketRegistry(join(root, "plugins"));
    const pkg = await pack(root, "demo-expert", "1.0.0");
    await registry.install(pkg.bytes, pkg.meta);
    const state = createCapabilityState(
      join(root, "capabilities.json"),
      () => ({ model: "", apiKey: "", enterprise: "", token: "" }) as Settings,
      undefined,
      undefined,
      true,
      () => registry.list(),
    );
    const market = state.catalog().experts.find((item) => item.id === "market-demo-expert");
    assert.equal(market?.kind, "market");
    assert.equal(market?.bundle, "demo-expert");
    assert.equal(market?.hired, false);
    state.setHired("market-demo-expert", true);
    assert.equal(state.catalog().experts.find((item) => item.id === "market-demo-expert")?.hired, true);
    const persisted = JSON.parse(readFileSync(join(root, "capabilities.json"), "utf8")) as { hired: string[] };
    assert.ok(persisted.hired.includes("market-demo-expert"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});