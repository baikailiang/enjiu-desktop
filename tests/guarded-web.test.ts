import assert from "node:assert/strict";
import { createServer, request, type Server } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { startWebProxy } from "../packages/agent-engine/web-proxy";
import { WebSession } from "../packages/agent-engine/web";
import { startMockSite } from "../scripts/mock-site";

async function listen(server: Server) {
  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return "http://127.0.0.1:" + address.port;
}

async function close(server: Server) {
  await new Promise<void>(ok => server.close(() => ok()));
}

test("浏览器代理只转发已授权的连接，任务取消时关闭代理", async () => {
  let hits = 0;
  const destination = createServer((_req, res) => { hits++; res.end("private demo"); });
  const origin = await listen(destination);
  const allowed = new Set<string>();
  const controller = new AbortController();
  const proxy = await startWebProxy(allowed, controller.signal);
  const through = (method: "GET" | "CONNECT") => new Promise<number>((ok, reject) => {
    const req = request(proxy.url, {
      method,
      path: method === "GET" ? origin + "/demo" : new URL(origin).host,
    }, res => { res.resume(); res.once("end", () => ok(res.statusCode ?? 0)); });
    req.once("connect", (res, socket) => { socket.destroy(); ok(res.statusCode ?? 0); });
    req.once("error", reject);
    req.end();
  });
  try {
    assert.equal(await through("GET"), 403);
    assert.equal(await through("CONNECT"), 403);
    assert.equal(hits, 0);
    assert.ok(proxy.blockedOrigins().includes(origin));
    allowed.add(origin);
    assert.equal(await through("GET"), 200);
    assert.equal(hits, 1);
    controller.abort();
    await assert.rejects(through("GET"));
  } finally {
    proxy.close();
    await close(destination);
  }
});

const edge = process.platform === "win32" && [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].some(existsSync);

test("受限档的真实 Edge 支持审批导航、读取与点击，跨站流量到授权前为零", { skip: !edge, timeout: 95000 }, async () => {
  let externalHits = 0;
  let indexHits = 0;
  let clicks = 0;
  let approveOrigin = false;
  let approveClick = false;
  const external = createServer((_req, res) => {
    externalHits++;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<h1>另一个受控站点</h1>");
  });
  const other = await listen(external);
  const site = createServer((req, res) => {
    if (req.url === "/jump") { res.writeHead(302, { location: other + "/target" }).end(); return; }
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (req.url === "/details") { clicks++; res.end("<h1>详情页面已打开，可继续浏览</h1>"); return; }
    if (req.url === "/") indexHits++;
    res.end('<title>审批测试</title><main><h1>测试站点首页</h1>' +
      '<a href="/details">查看详情</a><img src="' + other + '/tracker"></main>');
  });
  const home = await listen(site);
  const data = await mkdtemp(join(tmpdir(), "steplume-guarded-browser-"));
  const controller = new AbortController();
  const asked: string[] = [];
  const browser = new WebSession({
    cli: resolve("node_modules/@playwright/mcp/cli.js"),
    taskDir: data,
    headless: true,
    signal: controller.signal,
    accessMode: "always",
    status: () => {},
    confirmOrigin: async origin => { asked.push(origin); return approveOrigin; },
    confirmClick: async () => approveClick,
    credentials: async () => undefined,
    takeover: async () => false,
  });
  try {
    await assert.rejects(browser.handle("web_open", { url: home + "/" }), /未确认/);
    assert.equal(indexHits, 0);
    approveOrigin = true;
    assert.match(await browser.handle("web_open", { url: home + "/" }), /审批测试/);
    assert.match(await browser.handle("web_read", {}), /测试站点首页/);
    assert.equal(externalHits, 0, "浏览器第三方子资源不能绕过代理");
    await assert.rejects(browser.handle("web_click", { element: "查看详情" }), /未批准/);
    assert.equal(clicks, 0);
    approveClick = true;
    assert.match(await browser.handle("web_click", { element: "查看详情" }), /已点击/);
    assert.match(await browser.handle("web_read", {}), /详情页面已打开/);
    await assert.rejects(browser.handle("web_open", { url: home + "/jump" }));
    assert.equal(externalHits, 0, "跨站重定向不能在获准前发出请求");
    assert.match(await browser.handle("web_open", { url: other + "/target" }), /已打开/);
    assert.ok(externalHits > 0);
    assert.ok(asked.includes(other));
  } finally {
    await browser.close();
    controller.abort();
    await Promise.all([close(site), close(external)]);
    await rm(data, { recursive: true, force: true });
  }
});

test("自动审批档的交互浏览器仍可通过独立凭据入口登录并读取网页", { skip: !edge, timeout: 95000 }, async () => {
  const password = "fixture-login-8862";
  const site = await startMockSite({ password });
  const data = await mkdtemp(join(tmpdir(), "steplume-guarded-login-"));
  const controller = new AbortController();
  let credentialsRequested = false;
  const browser = new WebSession({
    cli: resolve("node_modules/@playwright/mcp/cli.js"),
    taskDir: data,
    headless: true,
    signal: controller.signal,
    accessMode: "auto",
    status: () => {},
    confirmOrigin: async origin => origin === new URL(site.url).origin,
    credentials: async request => {
      credentialsRequested = true;
      assert.equal(request.origin, new URL(site.url).origin);
      return { username: "demo", password };
    },
    takeover: async () => false,
  });
  try {
    assert.match(await browser.handle("web_open", { url: site.url }), /登录/);
    assert.match(await browser.handle("web_login", {}), /登录成功/);
    assert.equal(credentialsRequested, true);
    const page = await browser.handle("web_read", {});
    assert.match(page, /待审核报价/);
    assert.ok(!page.includes(password));
  } finally {
    await browser.close();
    controller.abort();
    await site.close();
    await rm(data, { recursive: true, force: true });
  }
});
