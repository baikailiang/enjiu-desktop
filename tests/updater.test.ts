import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checksumMatches,
  createSseParser,
  createUpdateState,
  describeUpdateError,
  isAllowedUpdateUrl,
  nextCheckDelay,
  normalizeNotes,
  parseReleaseNotice,
  parseSignatureJson,
  progressPercent,
  publisherMatches,
  reduce,
  sha512Base64,
} from "../packages/updater";
import { readSelection, writeSelection } from "../apps/desktop/ui-state";

test("更新状态随事件推进并保留当前版本", () => {
  let state = createUpdateState("0.2.0");
  state = reduce(state, { type: "checking" });
  assert.equal(state.phase, "checking");
  state = reduce(state, {
    type: "available",
    version: "0.3.0",
    notes: "修复",
  });
  assert.equal(state.version, "0.3.0");
  state = reduce(state, {
    type: "downloading",
    percent: 42,
    transferred: 42,
    total: 100,
    bytesPerSecond: 2048,
  });
  assert.equal(state.phase, "downloading");
  assert.equal(state.progress, 42);
  state = reduce(state, { type: "verifying" });
  assert.equal(state.phase, "verifying");
  state = reduce(state, {
    type: "downloaded",
    version: "0.3.0",
    notes: "修复",
    at: 1,
    signature: "unsigned",
  });
  assert.equal(state.phase, "ready");
  assert.equal(state.signature, "unsigned");
  assert.equal(state.currentVersion, "0.2.0");
  state = reduce(state, { type: "scheduled" });
  assert.equal(state.phase, "scheduled");
  state = reduce(state, { type: "unscheduled" });
  assert.equal(state.phase, "ready");
  state = reduce(state, { type: "error", message: "网络不可用", at: 2 });
  assert.equal(state.phase, "error");
  assert.equal(state.version, "0.3.0");
  state = reduce(state, { type: "checking" });
  assert.equal(state.error, undefined);
});

test("只有就绪后才能安排或开始安装", () => {
  const idle = createUpdateState("0.2.0");
  assert.equal(reduce(idle, { type: "scheduled" }).phase, "idle");
  assert.equal(reduce(idle, { type: "installing" }).phase, "idle");
  const ready = reduce(idle, {
    type: "downloaded",
    version: "0.3.0",
    at: 1,
    signature: "verified",
  });
  assert.equal(reduce(ready, { type: "installing" }).phase, "installing");
});

test("更新错误给出可执行的中文提示", () => {
  const network = Object.assign(new Error("net::ERR_INTERNET_DISCONNECTED"), {
    code: "ENOTFOUND",
  });
  assert.match(describeUpdateError(network), /网络/);
  assert.match(
    describeUpdateError(new Error("ERR_UPDATER_INVALID_SIGNATURE")),
    /签名/,
  );
  assert.match(describeUpdateError(new Error("安装包签名无法校验")), /签名/);
  assert.match(describeUpdateError(new Error("sha512 checksum mismatch")), /校验/);
  assert.match(
    describeUpdateError(Object.assign(new Error("write failed"), { code: "ENOSPC" })),
    /磁盘空间/,
  );
  assert.match(
    describeUpdateError(new Error("Cannot find channel \"latest.yml\" update info: 404")),
    /更新清单/,
  );
  assert.doesNotMatch(
    describeUpdateError(new Error("secret server stack trace")),
    /secret/,
  );
});

test("清单校验、签名发布者与来源地址", async () => {
  const dir = await mkdtemp(join(tmpdir(), "updater-"));
  const file = join(dir, "payload.bin");
  await writeFile(file, "hello");
  const expectedHex =
    "9b71d224bd62f3785d96d46ad3ea3d73319bfbc2890caadae2dff72519673ca7" +
    "2323c3d99ba5c11d7c7acc6e14b8c5da0c4663475c2e5c3adef46f73bcdec043";
  const expectedBase64 = Buffer.from(expectedHex, "hex").toString("base64");
  assert.equal(await sha512Base64(file), expectedBase64);
  assert.equal(checksumMatches(expectedBase64, expectedHex), true);
  assert.equal(checksumMatches(expectedBase64, "AAAA"), false);

  assert.deepEqual(parseSignatureJson('{"Status":"Valid","Subject":"CN=Enjiu"}'), {
    status: "Valid",
    subject: "CN=Enjiu",
  });
  assert.deepEqual(parseSignatureJson("not json"), {});
  assert.equal(
    publisherMatches(["Enjiu"], "Valid", "CN=Enjiu Technology Co., Ltd.")
      .ok,
    true,
  );
  assert.equal(
    publisherMatches(["Other"], "Valid", "CN=Enjiu Technology Co., Ltd.").ok,
    false,
  );
  assert.equal(publisherMatches(["Enjiu"], "NotSigned", "").ok, false);
  assert.equal(publisherMatches([], "NotSigned", "").ok, true);

  assert.equal(isAllowedUpdateUrl("https://updates.enjiu.cn/win/"), true);
  assert.equal(isAllowedUpdateUrl("http://127.0.0.1:8080/updates"), true);
  assert.equal(isAllowedUpdateUrl("http://updates.enjiu.cn/win/"), false);
  assert.equal(isAllowedUpdateUrl("https://user:pass@updates.enjiu.cn/"), false);
  assert.equal(isAllowedUpdateUrl("https://updates.enjiu.cn/?v=1"), false);
  assert.equal(isAllowedUpdateUrl("file:///C:/updates"), false);
});

test("发布通知只接受版本与渠道，不执行任何指令", () => {
  assert.deepEqual(
    parseReleaseNotice('{"version":"0.3.0","channel":"latest"}', "latest"),
    { version: "0.3.0", channel: "latest" },
  );
  assert.deepEqual(parseReleaseNotice('{"version":"0.3.1"}', "latest"), {
    version: "0.3.1",
    channel: "latest",
  });
  assert.equal(
    parseReleaseNotice('{"version":"0.3.0","channel":"beta"}', "latest"),
    undefined,
  );
  assert.equal(
    parseReleaseNotice('{"version":"0.3.0","command":"rm -rf"}', "latest")
      ?.version,
    "0.3.0",
  );
  assert.equal(parseReleaseNotice('{"version":"next"}', "latest"), undefined);
  assert.equal(parseReleaseNotice("not json", "latest"), undefined);
});

test("SSE 解析支持分块、注释与多行数据", () => {
  const events: [string, string][] = [];
  const parse = createSseParser((event, data) => events.push([event, data]));
  parse(": keepalive\n\nevent: release\nda");
  parse('ta: {"version":"0.3.0"}\n\n');
  parse("event: release\r\ndata: {\"version\":\"0.3.1\"}\r\n\r\n");
  parse("data: line1\ndata: line2\n\n");
  assert.deepEqual(events, [
    ["release", '{"version":"0.3.0"}'],
    ["release", '{"version":"0.3.1"}'],
    ["message", "line1\nline2"],
  ]);
});

test("进度、检查间隔和更新说明", () => {
  assert.equal(progressPercent(50, 100), 50);
  assert.equal(progressPercent(0, 0), 0);
  assert.equal(progressPercent(3, 2), 100);
  assert.equal(nextCheckDelay(3_600_000, () => 0), 3_240_000);
  assert.equal(nextCheckDelay(3_600_000, () => 0.999999), 3_959_999);
  assert.equal(
    normalizeNotes("<p>修复</p><p>优化<br/>启动</p>"),
    "修复\n\n优化\n启动",
  );
  assert.equal(normalizeNotes([{ version: "0.3.0", note: "说明" }]), "说明");
  assert.equal(normalizeNotes("   "), undefined);
  assert.equal(normalizeNotes("x".repeat(9000))?.length, 8000);
});

test("界面选择持久化校验", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ui-state-"));
  const file = join(dir, "ui.json");
  assert.deepEqual(readSelection(file), { workspace: "", session: "", sidebarCollapsed: false, sidebarWidth: 280 });
  assert.deepEqual(
    writeSelection(file, { workspace: "w1", session: "s1", extra: 1 }),
    { workspace: "w1", session: "s1", sidebarCollapsed: false, sidebarWidth: 280 },
  );
  assert.deepEqual(readSelection(file), {
    workspace: "w1",
    session: "s1",
    sidebarCollapsed: false,
    sidebarWidth: 280,
  });
  writeSelection(file, { workspace: "w1", session: "s1", sidebarCollapsed: true });
  assert.deepEqual(readSelection(file), {
    workspace: "w1",
    session: "s1",
    sidebarCollapsed: true,
    sidebarWidth: 280,
  });
  await writeFile(file, "{broken");
  assert.deepEqual(readSelection(file), { workspace: "", session: "", sidebarCollapsed: false, sidebarWidth: 280 });
  await writeFile(file, JSON.stringify({ sidebarWidth: 256 }));
  assert.equal(readSelection(file).sidebarWidth, 280);
  writeSelection(file, { workspace: 3, session: "x".repeat(300) });
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.workspace, "");
  assert.equal(saved.session.length, 200);
});