import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { ApprovalMode, Start } from "../packages/contracts";
import { createAgentEngine } from "../packages/agent-engine";
import { approvedPublicPage, taskCommand, taskFile } from "../packages/agent-engine/task-access";

const spec = { id: "", name: "测试任务", prompt: "", tools: [], limits: { timeoutSeconds: 30, maxToolCalls: 20 } };
const settings = { model: "fixture", apiKey: "fixture", enterprise: "", token: "" };
const expert = { spec, kind: "builtin" as const, version: "" };

async function port(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const value = server.address();
  assert.ok(value && typeof value === "object");
  return value.port;
}

test("受控命令和外部文件操作先等待批准，拒绝或目标变化时保持原文件", async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-access-test-"));
  try {
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    const target = join(root, "outside.txt");
    await writeFile(target, "原文件");
    const messages: string[] = [];
    const access = {
      mode: "always" as ApprovalMode,
      root: workspace,
      protectedRoots: [],
      signal: new AbortController().signal,
      confirm: async (message: string) => { messages.push(message); throw Error("拒绝"); },
    };
    await assert.rejects(taskCommand("Get-Location", access), /拒绝/);
    assert.match(messages[0], /Get-Location/);
    await assert.rejects(taskFile({ action: "write", path: target, content: "覆盖" }, access), /拒绝/);
    assert.match(messages[1], /outside\.txt/);
    assert.equal(await readFile(target, "utf8"), "原文件");

    const changed = { ...access, confirm: async () => { await writeFile(target, "用户更新后的文件"); } };
    await assert.rejects(taskFile({ action: "write", path: target, content: "覆盖" }, changed), /目标已变化/);
    assert.equal(await readFile(target, "utf8"), "用户更新后的文件");
    await taskFile({ action: "write", path: target, content: "批准更新" }, { ...access, confirm: async () => {} });
    assert.equal(await readFile(target, "utf8"), "批准更新");

    const auto = { ...access, mode: "auto" as const };
    assert.equal(await taskCommand("Get-Location", auto), workspace);
    await taskFile({ action: "write", path: "产物.txt", content: "新文件" }, auto);
    await assert.rejects(taskFile({ action: "write", path: "产物.txt", content: "覆盖" }, auto), /拒绝/);
    await assert.rejects(taskCommand("Remove-Item -LiteralPath '产物.txt'", auto), /拒绝/);
    assert.match(messages.at(-1) ?? "", /Remove-Item/);
    if (process.platform === "win32")
      await assert.rejects(taskCommand("Get-Date; Write-Output 42", auto), /拒绝/);
    assert.equal(await taskCommand("Get-Content -LiteralPath '产物.txt'", auto), "新文件");
    assert.equal(await readFile(join(workspace, "产物.txt"), "utf8"), "新文件");
    assert.equal(await approvedPublicPage(new URL("https://127.0.0.1/"), access.signal), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("两种受限档可审批通用 PowerShell，Windows 隔离拦截宿主外部写入和联网", { skip: process.platform !== "win32", timeout: 35000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-restricted-command-"));
  let requests = 0;
  const server = createServer((_, response) => { requests++; response.end("local"); });
  try {
    const workspace = join(root, "work");
    await mkdir(workspace);
    const privateFile = join(root, "outside.txt");
    await writeFile(privateFile, "原内容");
    await writeFile(join(workspace, "input.txt"), "输入");
    const url = "http://127.0.0.1:" + await port(server) + "/outside";
    const source = "$value = (Get-Content -Encoding UTF8 input.txt) + ':' + (6 * 7); " +
      "Set-Content -LiteralPath out.txt -Value $value -Encoding UTF8; " +
      "try { Set-Content -LiteralPath '" + privateFile.replaceAll("'", "''") + "' -Value '非法写入'; 'FILE_OPEN' } catch { 'FILE_BLOCKED' }; " +
      "try { $r = [Net.HttpWebRequest]::Create('" + url + "'); $r.Proxy = $null; $r.Timeout = 3000; " +
      "$r.GetResponse().Dispose(); 'NET_OPEN' } catch { 'NET_BLOCKED' }";
    const ask: string[] = [];
    for (const mode of ["always", "auto"] as const) {
      const access = {
        mode, root: workspace, protectedRoots: [], signal: new AbortController().signal,
        confirm: async (message: string) => { ask.push(message); },
      };
      const files = { inputs: '["input.txt"]', outputs: '["out.txt"]' };
      await assert.rejects(taskCommand(source, {...access, confirm: async () => { throw Error("拒绝"); }}, files), /拒绝/);
      if (mode === "always") await assert.rejects(readFile(join(workspace, "out.txt")), { code: "ENOENT" });
      const result = JSON.parse(await taskCommand(source, access, files));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.match(result.stdout, /FILE_BLOCKED/);
      assert.match(result.stdout, /NET_BLOCKED/);
      assert.deepEqual(result.saved, ["out.txt"]);
      assert.equal((await readFile(join(workspace, "out.txt"), "utf8")).trim(), "输入:42");
      assert.equal(await readFile(privateFile, "utf8"), "原内容");
      assert.equal(requests, 0);
    }
    assert.ok(ask.every(message => message.includes("input.txt") && message.includes("out.txt")));
    assert.match(ask[1], /覆盖/);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("受限 PowerShell 启动子进程后仍限制外部文件和网络", { skip: process.platform !== "win32", timeout: 45_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-sandbox-child-"));
  const workspace = join(root, "workspace");
  const target = join(root, "outside.txt");
  let requests = 0;
  const server = createServer((_req, res) => { requests++; res.end("fixture"); });
  try {
    await mkdir(workspace);
    await writeFile(target, "原内容");
    const local = `http://127.0.0.1:${await port(server)}/`;
    const script = "$file = try { Set-Content -LiteralPath '" + target.replaceAll("'", "''") +
      "' -Value 'child' -ErrorAction Stop; 'FILE_OPEN' } catch { 'FILE_BLOCKED' }; " +
      "$net = try { $r = [Net.HttpWebRequest]::Create('" + local + "'); $r.Proxy = $null; $r.Timeout = 2000; " +
      "$r.GetResponse().Dispose(); 'NET_OPEN' } catch { 'NET_BLOCKED' }; " +
      "Set-Content -LiteralPath (Join-Path ([Environment]::CurrentDirectory) 'child.txt') -Value ($file + ' ' + $net)";
    const command = "$child = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe')" +
      " -WorkingDirectory ([Environment]::CurrentDirectory) -Wait -PassThru -NoNewWindow" +
      " -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','" +
      Buffer.from(script, "utf16le").toString("base64") + "'; exit $child.ExitCode";
    const result = JSON.parse(await taskCommand(command, { mode: "always", root: workspace,
      protectedRoots: [], signal: new AbortController().signal, confirm: async () => {} }, { outputs: '["child.txt"]' }));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(await readFile(join(workspace, "child.txt"), "utf8"), /FILE_BLOCKED NET_BLOCKED/);
    assert.equal(requests, 0);
    assert.equal(await readFile(target, "utf8"), "原内容");
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});

test("完全访问使用独立 PowerShell 运行命令并可在取消时终止", { skip: process.platform !== "win32" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-access-shell-"));
  try {
    const controller = new AbortController();
    const full = {
      mode: "full" as const,
      root,
      protectedRoots: [],
      signal: controller.signal,
      confirm: async () => { assert.fail("完全访问逐次请求了审批"); },
    };
    const reply = JSON.parse(await taskCommand("Set-Content -LiteralPath ./from-shell.txt -Value 42; Write-Output ('结果-42')", full));
    assert.equal(reply.exitCode, 0, reply.stderr);
    assert.match(reply.stdout, /结果-42/);
    assert.equal((await readFile(join(root, "from-shell.txt"), "utf8")).trim(), "42");
    const server = createServer((_, response) =>
      response.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end("in-process network"));
    try {
      const localPort = await port(server);
      const response = JSON.parse(await taskCommand(
        "$r = [Net.HttpWebRequest]::Create('http://127.0.0.1:" + localPort + "/'); " +
        "$r.Proxy = $null; $r.Timeout = 8000; " +
        "$s = $r.GetResponse(); try { [int] $s.StatusCode } finally { $s.Dispose() }", full));
      assert.equal(response.exitCode, 0, response.stderr);
      assert.equal(response.stdout.trim(), "200");
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }

    const delayed = taskCommand("Start-Sleep -Seconds 4; Set-Content -LiteralPath ./after.txt -Value 1", full);
    controller.abort(Error("取消测试"));
    await assert.rejects(delayed, /取消测试/);
    await assert.rejects(readFile(join(root, "after.txt")), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("审批档位按提交保留，完全访问必须取得独立授权，拒绝网络请求后目标端无流量", { timeout: 20000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "steplume-approval-engine-"));
  const data = join(root, "data");
  const work = join(root, "work");
  await mkdir(data);
  await mkdir(work);
  const engine = createAgentEngine({ data, settings: () => settings, plugin: "", concurrency: () => 1 });
  let requests = 0;
  const destination = createServer((_, res) => {
    requests++;
    res.writeHead(200, { "content-type": "text/plain" }).end("审批测试网页");
  });
  try {
    const destinationPort = await port(destination);
    const workspace = await engine.workspace(work);
    const url = `http://127.0.0.1:${destinationPort}/page`;
    const input = (approvalMode: ApprovalMode): Start => ({
      requestId: randomUUID(), mode: "do", approvalMode, workspace, prompt: url, bases: [],
    });
    const hold = (_run: string, signal: AbortSignal) =>
      new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    assert.throws(() => engine.start(input("full"), expert, { prepare: hold }), /请先授权/);
    const first = input("always");
    const id = engine.start(first, expert, { prepare: hold });
    const waiting = engine.start(input("auto"), expert, { prepare: hold });
    assert.equal(engine.store.snapshot(false).runs.find(run => run.id === waiting)?.status, "queued");
    assert.equal(engine.store.snapshot(false).runs.find(run => run.id === waiting)?.approvalMode, "auto");
    const active = engine.active!;
    const webCall = (callId: string) => engine["tool"](active, first, settings, callId, "web_fetch", { url });
    const approve = async (callId: string, value: string) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const event = engine.store.snapshot().events.find(event => event.type === "interaction.approval" && event.callId === callId);
        if (event) {
          assert.equal(event.run, id);
          assert.match(event.text, /\/page/);
          engine.answer(id, event.ref, value);
          return;
        }
        await delay(5);
      }
      assert.fail("未创建网络审批");
    };
    const denied = assert.rejects(webCall("denied"), /操作未获批准/);
    await approve("denied", "deny");
    await denied;
    assert.equal(requests, 0);

    const allowed = webCall("allowed");
    await approve("allowed", "allow");
    assert.match(await allowed, /审批测试网页/);
    assert.equal(requests, 1);

    await engine.cancel(id);
    await engine.cancel(waiting);
    const full = engine.start(input("full"), expert, { prepare: hold, fullAccessConfirmed: true });
    assert.equal(engine.store.snapshot(false).runs.find(run => run.id === full)?.approvalMode, "full");
    const reply = await engine["tool"](engine.active!, input("full"), settings, "full-web", "web_fetch", { url });
    assert.match(reply, /审批测试网页/);
    assert.equal(requests, 2);
    assert.equal(engine.store.snapshot().events.some(event => event.run === full && event.type === "interaction.approval"), false);
  } finally {
    await engine.shutdown();
    await new Promise<void>((resolve, reject) => destination.close(error => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
