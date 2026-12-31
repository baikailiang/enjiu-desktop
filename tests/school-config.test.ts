import test from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadDesktopLoginConfig,
  loadSchoolConfig,
  refreshSchoolConfig,
  validateSchoolConfigPayload,
  verifySignedSchoolConfig,
  writeUserSchoolConfigCache,
  type SchoolConfigPayload,
  type SignedSchoolConfig,
} from "../apps/desktop/school-config";

const PRIVATE_KEY = "MC4CAQAwBQYDK2VwBCIEIPGD+HftpJZVVmjKZPl+ohgHP1YeTptQSgZBttSPO1UU";
/* 验签公钥统一由测试私钥推导，模拟“构建时注入公钥”。 */
const PUBLIC_KEY = createPublicKey(createPrivateKey({ key: Buffer.from(PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" }))
  .export({ format: "der", type: "spki" })
  .toString("base64");
process.env.STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY = PUBLIC_KEY;

function canonical(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return "{" + Object.keys(obj).filter((key) => obj[key] !== undefined).sort()
      .map((key) => JSON.stringify(key) + ":" + canonical(obj[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function signed(overrides: Partial<SchoolConfigPayload> = {}): SignedSchoolConfig {
  const payload = validateSchoolConfigPayload({
    format: "steplume-school-config-1",
    schoolName: "青松实验学校",
    tenantCode: "tenant-qingsong",
    serviceBaseUrl: "https://school.example.test",
    updateUrl: "https://school.example.test/steplume/updates",
    updateChannel: "tenant-qingsong",
    configVersion: 1,
    issuedAt: "2026-12-16T10:00:00Z",
    ...overrides,
  });
  const key = createPrivateKey({ key: Buffer.from(PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" });
  const value = sign(null, Buffer.from(canonical(payload), "utf8"), key).toString("base64url");
  return { payload, signature: { alg: "Ed25519", value } };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "steplume-school-config-"));
  const machine = join(root, "program-data", "school-config.json");
  const cache = join(root, "local-app-data", "school-config.cache.json");
  await mkdir(join(root, "program-data"), { recursive: true });
  return { root, machine, cache };
}

test("读取并验签学校配置，推导固定地址", async () => {
  const { root, machine, cache } = await fixture();
  try {
    const envelope = signed();
    await writeFile(machine, JSON.stringify(envelope));
    const loaded = loadSchoolConfig({ development: true, paths: { machine, cache } });
    assert.ok(loaded && !("error" in loaded));
    assert.equal(loaded.payload.tenantCode, "tenant-qingsong");
    assert.deepEqual(loaded.derived, {
      webLoginUrl: "https://school.example.test/desktop/login",
      apiBaseUrl: "https://school.example.test/api/v1",
      updateUrl: "https://school.example.test/steplume/updates",
    });
    const login = loadDesktopLoginConfig(true, { web: "", endpoint: "", development: true }, { paths: { machine, cache } });
    assert.equal(login.web, "https://school.example.test/desktop/login");
    assert.equal(login.endpoint, "https://school.example.test/api/v1");
    assert.equal(login.schoolName, "青松实验学校");
    assert.equal(login.configError, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("篡改签名配置时报错，不提供手填地址兜底", async () => {
  const { root, machine, cache } = await fixture();
  try {
    const envelope = signed();
    envelope.payload.schoolName = "被篡改学校";
    await writeFile(machine, JSON.stringify(envelope));
    const login = loadDesktopLoginConfig(false, { web: "", endpoint: "", development: false }, { paths: { machine, cache } });
    assert.match(login.configError || "", /学校配置/);
    assert.equal(login.web, "");
    assert.equal(login.endpoint, "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("用户级缓存仅接受同校且更高版本的配置", async () => {
  const { root, machine, cache } = await fixture();
  try {
    await writeFile(machine, JSON.stringify(signed({ configVersion: 2 })));
    await mkdir(join(root, "local-app-data"), { recursive: true });
    await writeFile(cache, JSON.stringify(signed({ configVersion: 3, schoolName: "青松实验学校（新）" })));
    const higher = loadSchoolConfig({ development: true, paths: { machine, cache } });
    assert.ok(higher && !("error" in higher));
    assert.equal(higher.source, "cache");
    assert.equal(higher.payload.schoolName, "青松实验学校（新）");
    await writeFile(cache, JSON.stringify(signed({ configVersion: 1 })));
    const lower = loadSchoolConfig({ development: true, paths: { machine, cache } });
    assert.ok(lower && !("error" in lower));
    assert.equal(lower.source, "machine");
    assert.equal(lower.payload.configVersion, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("在线刷新只接受更高版本签名配置并写入用户缓存", async () => {
  const { root, machine, cache } = await fixture();
  let index = 0;
  let states: SignedSchoolConfig[] = [];
  const server = createServer((request, response) => {
    if (request.url !== "/api/v1/desktop-auth/config") { response.writeHead(404).end(); return; }
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(states[index++]));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    const base = `http://127.0.0.1:${address.port}`;
    const baseConfig = { serviceBaseUrl: base, updateUrl: `${base}/steplume/updates` };
    const current = signed({ configVersion: 1, ...baseConfig }).payload;
    const next = signed({ configVersion: 2, schoolName: "青松实验学校（刷新）", ...baseConfig });
    states = [next, signed({ configVersion: 1, schoolName: "低版本", ...baseConfig }), signed({ configVersion: 3, tenantCode: "tenant-other", ...baseConfig })];
    await writeFile(machine, JSON.stringify(signed({ configVersion: 1, ...baseConfig })));
    const refreshed = await refreshSchoolConfig(current, { paths: { machine, cache } });
    assert.equal(refreshed?.payload.configVersion, 2);
    const cached = await import("node:fs/promises").then((fs) => fs.readFile(cache, "utf8"));
    assert.equal(verifySignedSchoolConfig(JSON.parse(cached)).payload.configVersion, 2);
    const low = await refreshSchoolConfig(current, { paths: { machine, cache } });
    assert.equal(low, null);
    const otherTenant = await refreshSchoolConfig(current, { paths: { machine, cache } });
    assert.equal(otherTenant, null);
    const offline = await refreshSchoolConfig(current, { paths: { machine, cache }, timeoutMs: 10 });
    assert.equal(offline, null);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("未配置验签公钥时拒绝加载学校配置", async () => {
  const { root, machine, cache } = await fixture();
  const savedKey = process.env.STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY;
  try {
    await writeFile(machine, JSON.stringify(signed()));
    delete process.env.STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY;
    const loaded = loadSchoolConfig({ development: false, paths: { machine, cache } });
    assert.ok(loaded && "error" in loaded);
    assert.match(loaded.error, /验签公钥/);
    assert.throws(() => verifySignedSchoolConfig(signed()), /验签公钥/);
    const login = loadDesktopLoginConfig(false, { web: "", endpoint: "", development: false }, { paths: { machine, cache } });
    assert.match(login.configError || "", /学校配置/);
    const server = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(signed({ configVersion: 2 })));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    try {
      const base = `http://127.0.0.1:${address.port}`;
      const current = signed({ serviceBaseUrl: base, updateUrl: `${base}/steplume/updates` }).payload;
      const refreshed = await refreshSchoolConfig(current, { paths: { machine, cache }, development: false });
      assert.equal(refreshed, null);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    if (savedKey === undefined) delete process.env.STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY;
    else process.env.STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY = savedKey;
    await rm(root, { recursive: true, force: true });
  }
});

test("开发环境无学校配置时沿用本地开发登录兜底", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-school-legacy-"));
  try {
    const login = loadDesktopLoginConfig(true, {
      web: "http://127.0.0.1:4000/desktop/login",
      endpoint: "http://127.0.0.1:8000/api/v1",
      development: true,
    }, { paths: { machine: join(root, "none.json"), cache: join(root, "none.cache.json") } });
    assert.equal(login.web, "http://127.0.0.1:4000/desktop/login");
    assert.equal(login.endpoint, "http://127.0.0.1:8000/api/v1");
    assert.equal(login.schoolName, "Steplume");
    assert.equal(login.configSource, "legacy");
    const packaged = loadDesktopLoginConfig(false, { web: "", endpoint: "", development: false }, { paths: { machine: join(root, "none.json"), cache: join(root, "none.cache.json") } });
    assert.ok(packaged.configError);
    assert.equal(packaged.web, "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
