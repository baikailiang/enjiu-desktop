import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  chooseClickTarget,
  chooseLoginFields,
  classifyPage,
  describeBrowserError,
  isReadOnlyClickLabel,
  loginOutcome,
  PAGE_PROBE_SCRIPT,
  parseBrowserFind,
  parseProbe,
  sanitizeFindOutput,
  sanitizeSnapshot,
  validateWebUrl,
  type PageProbe,
} from "../packages/web-assistant";
import { WebSession } from "../packages/agent-engine/web";
import { agent, allowedTools } from "../packages/agent-engine/agents";
import { catalog } from "../packages/dsh-tools/catalog";
import { startMockSite } from "../scripts/mock-site";

function probe(overrides: Partial<PageProbe> = {}): PageProbe {
  return {
    url: "http://127.0.0.1:1/login",
    origin: "http://127.0.0.1:1",
    title: "登录",
    bodyText: "用户名 密码 登录",
    bodyLength: 20,
    formAction: "/login",
    hasPassword: true,
    passwordCount: 1,
    hasCode: false,
    iframeCount: 0,
    fields: [
      {
        selector: "#u",
        kind: "text",
        type: "text",
        name: "username",
        label: "用户名",
        autocomplete: "username",
        placeholder: "",
        index: 0,
      },
      {
        selector: "#p",
        kind: "password",
        type: "password",
        name: "password",
        label: "密码",
        autocomplete: "current-password",
        placeholder: "",
        index: 1,
      },
    ],
    controls: [
      {
        selector: "button[type=submit]",
        label: "登录",
        role: "button",
        submit: true,
      },
    ],
    alerts: "",
    ...overrides,
  };
}

test("只允许 HTTPS 与本机回环地址", () => {
  assert.equal(
    validateWebUrl("https://portal.example.com/quotes?x=1").display,
    "https://portal.example.com/quotes",
  );
  assert.equal(
    validateWebUrl("http://127.0.0.1:8080/").origin,
    "http://127.0.0.1:8080",
  );
  assert.equal(validateWebUrl("http://localhost:3000/").origin, "http://localhost:3000");
  for (const value of [
    "http://portal.example.com/",
    "file:///C:/secret.txt",
    "javascript:alert(1)",
    "https://user:pass@portal.example.com/",
    "ftp://portal.example.com/",
  ])
    assert.throws(() => validateWebUrl(value));
});

test("页面快照过滤输入值、引用和敏感网址", () => {
  const snapshot = [
    "### Page",
    "- Page URL: https://portal.example.com/quotes?token=SECRET",
    "### Snapshot",
    "```yaml",
    '- generic [active] [ref=e1]:',
    '  - heading "待审核报价" [level=1] [ref=e2]',
    '  - paragraph [ref=e3]: 共 7 条待审核报价',
    '  - textbox "搜索" [ref=e4]: 机密筛选词',
    '  - textbox "密码" [ref=e5]: hunter2',
    '  - cell "Q-001" [ref=e6]',
    "```",
    "### Ran Playwright code",
    "```js",
    "await page.fill('#p', 'hunter2');",
    "```",
  ].join("\n");
  const clean = sanitizeSnapshot(snapshot);
  assert.match(clean, /共 7 条待审核报价/);
  assert.match(clean, /待审核报价/);
  assert.match(clean, /Q-001/);
  assert.match(clean, /\[输入框\] 搜索/);
  assert.match(clean, /\[输入框\] 密码/);
  assert.doesNotMatch(clean, /hunter2|机密筛选词|ref=e|token=SECRET|page\.fill/);
});

test("登录字段、登录结果和点击目标判断", () => {
  const fields = chooseLoginFields(probe());
  assert.equal(fields.username?.selector, "#u");
  assert.equal(fields.password?.selector, "#p");
  assert.equal(fields.submit?.selector, "button[type=submit]");
  assert.equal(
    chooseLoginFields(probe({ passwordCount: 2 })).multiplePasswords,
    true,
  );

  assert.equal(
    loginOutcome(
      probe({ hasPassword: false, bodyText: "退出登录 待审核报价", bodyLength: 40 }),
      "http://127.0.0.1:1/login",
    ),
    "success",
  );
  assert.equal(
    loginOutcome(
      probe({ hasPassword: false, hasCode: true, bodyText: "请输入短信验证码" }),
      "http://127.0.0.1:1/login",
    ),
    "mfa",
  );
  assert.equal(
    loginOutcome(
      probe({ bodyText: "用户名或密码错误", alerts: "用户名或密码错误" }),
      "http://127.0.0.1:1/login",
    ),
    "bad-credentials",
  );
  assert.equal(
    loginOutcome(
      probe({ hasPassword: false, bodyText: "普通页面内容", url: "http://127.0.0.1:1/home", bodyLength: 60 }),
      "http://127.0.0.1:1/login",
    ),
    "uncertain",
  );
  assert.equal(classifyPage(probe()), "login");
});

test("浏览器元素查找和模糊匹配", () => {
  const found = [
    "### Result",
    'Found 2 matches for "登录":',
    '- generic [active] [ref=e1]:',
    '  - link "待审核报价" [ref=e2] [cursor=pointer]:',
    '  - button "退出登录" [ref=e3]',
    '  - button "登录" [ref=e4]',
  ].join("\n");
  const matches = parseBrowserFind(found);
  assert.deepEqual(matches.map((x) => x.label), ["待审核报价", "退出登录", "登录"]);
  assert.equal(chooseClickTarget(matches, "登录").target?.ref, "e4");
  assert.equal(chooseClickTarget(matches, "待审核报价").target?.role, "link");
  assert.equal(chooseClickTarget(matches, "退出").target?.label, "退出登录");
  assert.deepEqual(
    chooseClickTarget(
      [
        { role: "button", label: "查看报价", ref: "a" },
        { role: "button", label: "报价明细", ref: "b" },
      ],
      "报价",
    ).ambiguous,
    ["查看报价", "报价明细"],
  );
  assert.match(sanitizeFindOutput(found), /button：登录/);
  for (const label of ["待审核报价", "查询", "刷新", "报价明细"])
    assert.equal(isReadOnlyClickLabel(label), true);
  for (const label of ["提交审批", "删除", "退出登录", "下载", "通过", "Log out"])
    assert.equal(isReadOnlyClickLabel(label), false);
});

test("网页错误提示不暴露原始堆栈", () => {
  assert.match(
    describeBrowserError(
      new Error("Chromium distribution 'msedge' is not found at ..."),
    ),
    /Edge/,
  );
  assert.match(
    describeBrowserError(new Error("Target page, context or browser has been closed")),
    /浏览器已关闭/,
  );
  assert.match(describeBrowserError(new Error("Timeout 30000ms exceeded")), /超时/);
  assert.doesNotMatch(
    describeBrowserError(new Error("secret internal stack")),
    /secret/,
  );
});

test("页面探测结果解析", () => {
  const value = probe();
  const raw =
    "### Result\n" +
    JSON.stringify(JSON.stringify(value)) +
    "\n### Ran Playwright code\n```js\nawait page.evaluate(...)\n```";
  const parsed = parseProbe(raw);
  assert.equal(parsed.url, value.url);
  assert.equal(parsed.hasPassword, true);
  assert.equal(parsed.fields.length, 2);
  assert.ok(PAGE_PROBE_SCRIPT.includes("location.href"));
});

test("网页助手工具只授权给网页助手", () => {
  const webTools: string[] = catalog
    .map((tool) => tool.name)
    .filter((name) => name.startsWith("web_"));
  assert.deepEqual(webTools, [
    "web_open",
    "web_read",
    "web_click",
    "web_type",
    "web_login",
    "web_wait_for_user",
    "web_close",
  ]);
  assert.ok(agent("web").tools.every((name) => webTools.includes(name)));
  assert.ok(!agent("general").tools.some((name) => name.startsWith("web_")));
  assert.ok(allowedTools(agent("web"), false).includes("web_read"));
});

function edgeInstalled() {
  if (process.platform !== "win32") return false;
  return [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  ].some((file) => existsSync(file));
}

const skip = edgeInstalled() ? false : "未安装 Microsoft Edge";
const cli = join(
  process.cwd(),
  "node_modules",
  "@playwright",
  "mcp",
  "cli.js",
);

test(
  "模拟网站登录、点击查询并清理浏览器",
  { skip, timeout: 180000 },
  async () => {
    const password = "Probe-" + randomUUID().slice(0, 8);
    const site = await startMockSite({ password });
    const taskDir = await mkdtemp(join(tmpdir(), "enjiu-web-task-"));
    const statuses: string[] = [];
    const session = new WebSession({
      cli,
      taskDir,
      headless: true,
      signal: new AbortController().signal,
      status: (text) => statuses.push(text),
      confirmOrigin: async () => true,
      credentials: async () => ({ username: "demo", password }),
      takeover: async () => true,
    });
    try {
      const opened = await session.handle("web_open", { url: site.url + "/" });
      assert.match(opened, /登录表单/);
      const login = await session.handle("web_login", {});
      assert.match(login, /登录成功/);
      const clicked = await session.handle("web_click", {
        element: "待审核报价",
      });
      assert.match(clicked, /已点击/);
      const read = await session.handle("web_read", {});
      assert.match(read, /共 7 条待审核报价/);
      assert.match(read, /\/quotes/);
      assert.doesNotMatch(read, new RegExp(password));
      assert.doesNotMatch(
        [opened, login, clicked, read, ...statuses].join("\n"),
        new RegExp(password),
      );
      assert.ok(statuses.includes("等待输入凭据"));
      assert.ok(statuses.includes("打开网页"));
    } finally {
      await session.close();
      await site.close();
    }
    assert.equal(existsSync(taskDir), false);
  },
);

test(
  "密码错误不会重复提交",
  { skip, timeout: 120000 },
  async () => {
    const site = await startMockSite();
    const taskDir = await mkdtemp(join(tmpdir(), "enjiu-web-wrong-"));
    const session = new WebSession({
      cli,
      taskDir,
      headless: true,
      signal: new AbortController().signal,
      status: () => {},
      confirmOrigin: async () => true,
      credentials: async () => ({
        username: "demo",
        password: "wrong-" + randomUUID(),
      }),
      takeover: async () => true,
    });
    try {
      await session.handle("web_open", { url: site.url + "/" });
      const first = await session.handle("web_login", {});
      assert.match(first, /登录失败/);
      assert.equal(site.counters.logins, 1);
      const second = await session.handle("web_login", {});
      assert.match(second, /不会自动重试/);
      assert.equal(site.counters.logins, 1);
    } finally {
      await session.close();
      await site.close();
    }
  },
);

test(
  "人工验证后在原会话继续查询",
  { skip, timeout: 120000 },
  async () => {
    const site = await startMockSite({ mfaDelayMs: 1500 });
    const taskDir = await mkdtemp(join(tmpdir(), "enjiu-web-mfa-"));
    const session = new WebSession({
      cli,
      taskDir,
      headless: true,
      signal: new AbortController().signal,
      status: () => {},
      confirmOrigin: async () => true,
      credentials: async () => ({
        username: "mfa",
        password: "mfa-pass-123",
      }),
      takeover: async () => {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        return true;
      },
    });
    try {
      await session.handle("web_open", { url: site.url + "/" });
      const login = await session.handle("web_login", {});
      assert.match(login, /人工验证/);
      const continued = await session.handle("web_wait_for_user", {
        reason: "演示短信验证",
      });
      assert.match(continued, /检测到登录后的用户菜单|已继续/);
      assert.equal(site.counters.mfaCompletions, 1);
      await session.handle("web_click", { element: "待审核报价" });
      const read = await session.handle("web_read", {});
      assert.match(read, /共 7 条待审核报价/);
    } finally {
      await session.close();
      await site.close();
    }
  },
);

test(
  "等待凭据超时会结束本次登录",
  { skip, timeout: 120000 },
  async () => {
    const site = await startMockSite();
    const taskDir = await mkdtemp(join(tmpdir(), "enjiu-web-timeout-"));
    const session = new WebSession({
      cli,
      taskDir,
      headless: true,
      waitTimeoutMs: 400,
      signal: new AbortController().signal,
      status: () => {},
      confirmOrigin: async () => true,
      credentials: (request) =>
        new Promise((resolve) => {
          request.signal.addEventListener(
            "abort",
            () => resolve(undefined),
            { once: true },
          );
        }),
      takeover: async () => true,
    });
    try {
      await session.handle("web_open", { url: site.url + "/" });
      await assert.rejects(session.handle("web_login", {}), /超时/);
      assert.equal(site.counters.logins, 0);
    } finally {
      await session.close();
      await site.close();
    }
  },
);

test(
  "取消登录和浏览器关闭后能正确结束",
  { skip, timeout: 120000 },
  async () => {
    const site = await startMockSite();
    const taskDir = await mkdtemp(join(tmpdir(), "enjiu-web-cancel-"));
    const controller = new AbortController();
    const session = new WebSession({
      cli,
      taskDir,
      headless: true,
      signal: controller.signal,
      status: () => {},
      confirmOrigin: async () => true,
      credentials: (request) =>
        new Promise((resolve) => {
          request.signal.addEventListener(
            "abort",
            () => resolve(undefined),
            { once: true },
          );
        }),
      takeover: async () => true,
    });
    try {
      await session.handle("web_open", { url: site.url + "/" });
      const pending = session.handle("web_login", {});
      setTimeout(() => controller.abort(), 400);
      await assert.rejects(pending, /取消|停止/);
      assert.equal(site.counters.logins, 0);
      await session.close();
      await assert.rejects(
        session.handle("web_read", {}),
        /浏览器已关闭/,
      );
    } finally {
      await session.close();
      await site.close();
    }
  },
);