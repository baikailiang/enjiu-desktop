import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startWebProxy } from "./web-proxy";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  chooseClickTarget,
  chooseLoginFields,
  classifyPage,
  describeBrowserError,
  displayUrl,
  hasSuccessMarker,
  isReadOnlyClickLabel,
  isVerificationPage,
  loginOutcome,
  PAGE_PROBE_SCRIPT,
  parseBrowserFind,
  parseProbe,
  resolveFormOrigin,
  sanitizeFindOutput,
  sanitizeSnapshot,
  statusSummary,
  validateWebUrl,
  type PageProbe,
} from "../web-assistant";

export interface WebCredentialRequest {
  origin: string;
  pageOrigin: string;
  title: string;
  signal: AbortSignal;
}

export interface WebTakeoverRequest {
  origin: string;
  title: string;
  reason: string;
  signal: AbortSignal;
}

export interface WebSessionOptions {
  cli: string;
  taskDir: string;
  signal: AbortSignal;
  entryOrigins?: ReadonlySet<string>;
  accessMode?: "always" | "auto";
  forceProxy?: boolean;
  siteAllowed?: (host: string) => boolean;
  headless?: boolean;
  waitTimeoutMs?: number;
  status: (text: string) => void;
  confirmOrigin: (origin: string, display: string) => Promise<boolean>;
  confirmClick?: (page: string, label: string) => Promise<boolean>;
  credentials: (
    request: WebCredentialRequest,
  ) => Promise<{ username: string; password: string } | undefined>;
  takeover: (request: WebTakeoverRequest) => Promise<boolean>;
}

function limited(signal: AbortSignal, ms: number) {
  return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
}

function textOf(result: {
  content?: { type?: string; text?: string }[];
}): string {
  return (result.content ?? [])
    .filter((part) => part && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n");
}

function edgeAvailable() {
  if (process.platform !== "win32") return true;
  const roots = [
    process.env["PROGRAMFILES(X86)"],
    process.env.PROGRAMFILES,
    process.env.LOCALAPPDATA,
  ].filter((value): value is string => !!value);
  const candidates = roots.flatMap((root) => [
    join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(root, "Programs", "Microsoft", "Edge", "Application", "msedge.exe"),
  ]);
  return candidates.some((candidate) => existsSync(candidate));
}

function webEnvironment() {
  const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: "1" };
  for (const name of [
    "SystemRoot",
    "WINDIR",
    "PATH",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "PROGRAMDATA",
    "COMSPEC",
    "PATHEXT",
    "SystemDrive",
    "HOMEDRIVE",
    "HOMEPATH",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "OS",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "NODE_EXTRA_CA_CERTS",
  ])
    if (process.env[name]) env[name] = process.env[name];
  return env as Record<string, string>;
}

export class WebSession {
  private client?: Client;
  private starting?: Promise<Client>;
  private proxy?: Awaited<ReturnType<typeof startWebProxy>>;
  private closed = false;
  private allowed = new Set<string>();
  private loggedIn = false;
  private failedLoginKey?: string;
  private submittedOrigin?: string;
  private readonly outputDir: string;

  constructor(private options: WebSessionOptions) {
    this.outputDir = join(options.taskDir, "output");
  }

  async handle(name: string, args: Record<string, unknown>): Promise<string> {
    try {
      switch (name) {
        case "web_open":
          return await this.open(String(args.url ?? ""));
        case "web_login":
          return await this.login();
        case "web_read":
          return await this.read();
        case "web_click":
          return await this.click(String(args.element ?? ""));
        case "web_type":
          return await this.type(
            String(args.field ?? ""),
            String(args.text ?? ""),
          );
        case "web_wait_for_user":
          return await this.waitForUser(String(args.reason ?? ""));
        case "web_close":
          return await this.close(true);
        default:
          throw Error("网页工具不受支持");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/[一-鿿]/.test(message)) throw error;
      throw Error(describeBrowserError(error));
    }
  }

  private ensureOpen() {
    if (this.closed) throw Error("浏览器已关闭，请重新打开网页后再试。");
    if (this.options.signal.aborted) throw Error("任务已停止。");
  }

  private async authorize(origin: string, display: string) {
    if (this.options.siteAllowed?.(new URL(origin).hostname) === false) return false;
    if (this.allowed.has(origin)) return true;
    const ok = await this.options
      .confirmOrigin(origin, display)
      .catch(() => false);
    if (ok) this.allowed.add(origin);
    return ok;
  }

  private async ensureAllowed(page: PageProbe) {
    const target = validateWebUrl(page.url);
    if (target.origin !== page.origin) throw Error("无法确认当前网页地址。");
    if (this.proxy && !this.allowed.has(target.origin))
      throw Error("当前站点尚未获准。请通过 web_open 申请打开：" + target.display);
    if (
      !(await this.authorize(
        target.origin,
        target.display,
      ))
    )
      throw Error("用户未确认该网站地址。");
  }

  private async ensureClient(): Promise<Client> {
    this.ensureOpen();
    if (this.client) return this.client;
    if (this.starting) return this.starting;
    if (!existsSync(this.options.cli))
      throw Error("网页组件缺失，请重新安装客户端。");
    if (!edgeAvailable())
      throw Error(
        "未找到 Microsoft Edge，请安装 Edge 后再使用网页助手。",
      );
    this.options.status("正在启动浏览器");
    this.starting = (async () => {
      await mkdir(this.outputDir, { recursive: true });
      const args = [
        this.options.cli,
        "--browser",
        "msedge",
        "--isolated",
        "--ignore-roots",
        "--no-webmcp",
        "--image-responses",
        "omit",
        "--console-level",
        "error",
        "--timeout-action",
        "10000",
        "--timeout-navigation",
        "60000",
        "--timeout-settle",
        "500",
        "--idle-timeout",
        "0",
        "--output-dir",
        this.outputDir,
        "--redact-url-params",
        "token,access_token,refresh_token,code,ticket,session,sessionid,authorization",
      ];
      if (this.options.accessMode || this.options.forceProxy) {
        this.proxy = await startWebProxy(this.allowed, this.options.signal, this.options.siteAllowed);
        const config = join(this.options.taskDir, "browser.json");
        await writeFile(config, JSON.stringify({ browser: {
          launchOptions: { args: [
            "--disable-quic",
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            "--disable-background-networking",
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
            "--disable-features=AsyncDns,DnsOverHttps",
          ] },
          contextOptions: { serviceWorkers: "block", acceptDownloads: false },
        } }));
        args.push("--config", config, "--proxy-server", this.proxy.url, "--proxy-bypass", "<-loopback>");
      }
      if (this.options.headless) args.push("--headless");
      const transport = new StdioClientTransport({
        command: process.execPath,
        args,
        env: webEnvironment(),
        cwd: this.options.taskDir,
        stderr: "pipe",
      });
      transport.stderr?.on("data", () => {});
      const client = new Client({
        name: "steplume-web-assistant",
        version: "1.0.0",
      });
      try {
        await Promise.race([
          client.connect(transport),
          new Promise((_, reject) =>
            setTimeout(
              () => reject(Error("浏览器组件启动超时")),
              30000,
            ).unref(),
          ),
        ]);
      } catch (error) {
        await client.close().catch(() => {});
        throw Error(
          "浏览器组件启动失败，请确认已安装 Microsoft Edge 后重试。" +
            (error instanceof Error ? ` ${error.message}` : ""),
        );
      }
      this.client = client;
      return client;
    })();
    try {
      return await this.starting;
    } catch (error) {
      this.proxy?.close();
      this.proxy = undefined;
      throw error;
    } finally {
      this.starting = undefined;
    }
  }

  private async call(
    name: string,
    args: Record<string, unknown>,
    ms: number,
    quiet = false,
  ): Promise<string> {
    const client = await this.ensureClient();
    this.ensureOpen();
    let result;
    try {
      result = await client.callTool(
        { name, arguments: args },
        {
          signal: limited(this.options.signal, ms + 2000),
          timeout: ms,
        },
      );
    } catch (error) {
      throw Error(describeBrowserError(error));
    }
    if (this.options.signal.aborted) throw Error("任务已停止。");
    const text = textOf(result);
    if (result.isError) {
      if (quiet) throw Error("网页操作失败。");
      throw Error(describeBrowserError(text));
    }
    return text;
  }

  private async quietCall(
    name: string,
    args: Record<string, unknown>,
    ms: number,
  ) {
    await this.call(name, args, ms, true);
  }

  private rejectBlockedNavigation() {
    const blocked = this.proxy?.blockedOrigins();
    if (blocked?.length)
      throw Error("网页访问被拦截。待授权站点：" + blocked.slice(0, 5).join("、") + "。可用 web_open 请求打开所需站点。");
  }

  private async navigate(url: string) {
    await this.ensureClient();
    this.proxy?.clearBlocked();
    try {
      await this.quietCall("browser_navigate", { url }, 65000);
    } catch (error) {
      if (this.proxy?.blockedOrigins().length) {
        // Let the browser leave its failed navigation before the user reopens an approved destination.
        await this.quietCall("browser_navigate", { url: "about:blank" }, 5000).catch(() => {});
        this.rejectBlockedNavigation();
      }
      throw error;
    }
    let page = await this.pageInfo();
    if (page.bodyLength < 20 && !page.hasPassword) {
      await new Promise((resolve) => setTimeout(resolve, 900));
      page = await this.pageInfo();
    }
    return page;
  }

  private async pageInfo(): Promise<PageProbe> {
    const text = await this.call(
      "browser_evaluate",
      { function: PAGE_PROBE_SCRIPT },
      30000,
    );
    let page: PageProbe;
    try { page = parseProbe(text); }
    catch { throw Error("页面信息解析失败，请稍后重试。"); }
    if (this.proxy && !/^https?:/i.test(page.url)) this.rejectBlockedNavigation();
    return page;
  }

  private async snapshot() {
    return sanitizeSnapshot(
      await this.call("browser_snapshot", {}, 30000),
    );
  }

  private async find(text: string) {
    const raw = await this.call(
      "browser_find",
      { text: text.slice(0, 200), maxResults: 8 },
      20000,
    );
    return { matches: parseBrowserFind(raw), summary: sanitizeFindOutput(raw) };
  }

  private describe(page: PageProbe) {
    const kind = classifyPage(page);
    if (kind === "login")
      return "页面包含登录表单，请调用 web_login。";
    if (kind === "mfa")
      return "页面需要短信验证码、扫码或单点登录，请让用户在浏览器中完成，然后调用 web_wait_for_user。";
    if (kind === "logged-in")
      return "页面已登录，可以调用 web_read 读取页面。";
    if (kind === "unknown")
      return "页面已打开，但尚未读到可见内容。可等待或调用 web_read。";
    return "页面已打开，可以调用 web_read 读取页面内容。";
  }

  private async open(raw: string) {
    this.ensureOpen();
    const target = validateWebUrl(raw);
    if (this.options.siteAllowed?.(new URL(target.origin).hostname) === false) throw Error("安全中心已禁止访问此站点");
    if (this.options.entryOrigins && !this.options.entryOrigins.has(target.origin))
      throw Error("请先在任务中提供要打开的站点网址。");
    if (this.options.accessMode === "always" && this.allowed.has(target.origin) &&
      !(await this.options.confirmOrigin(target.origin, target.display)))
      throw Error("用户未确认本次网页访问。");
    if (!(await this.authorize(target.origin, target.display)))
      throw Error("用户未确认网站地址。");
    this.options.status("打开网页");
    this.submittedOrigin = undefined;
    this.failedLoginKey = undefined;
    const page = await this.navigate(target.url);
    if (this.proxy && !this.allowed.has(page.origin)) {
      const redirected = displayUrl(page.url);
      await this.quietCall("browser_navigate", { url: "about:blank" }, 5000).catch(() => {});
      throw Error("跨站跳转已拦截。请通过 web_open 申请打开：" + redirected);
    }
    if (page.origin && page.origin !== target.origin) {
      if (
        !(await this.authorize(
          page.origin,
          displayUrl(page.url),
        ))
      ) {
        await this.close(false);
        throw Error("用户未确认跳转后的网站地址。");
      }
    }
    this.loggedIn =
      !page.hasPassword &&
      !isVerificationPage(page) &&
      hasSuccessMarker(page);
    return `已打开 ${displayUrl(page.url)}（标题：${page.title || "无标题"}）。${this.describe(page)}`;
  }

  private failureKey(page: PageProbe) {
    return page.origin + page.url + "|" + page.title;
  }

  private async login() {
    this.ensureOpen();
    const page = await this.pageInfo();
    await this.ensureAllowed(page);
    if (!page.hasPassword && !isVerificationPage(page) && (this.loggedIn || hasSuccessMarker(page))) {
      this.loggedIn = true;
      return `当前页面已登录（${displayUrl(page.url)}），无需再次填写凭据。`;
    }
    if (
      this.submittedOrigin &&
      page.origin !== this.submittedOrigin &&
      page.hasPassword
    )
      return "页面已跳转到其他登录地址，第一版不会在跳转页自动填写凭据。请用户在浏览器中完成登录，然后调用 web_wait_for_user。";
    if (!page.hasPassword) {
      if (isVerificationPage(page))
        return "当前页面需要人工验证。请在浏览器中完成短信、扫码或单点登录，然后调用 web_wait_for_user。";
      if (page.iframeCount > 0)
        return "页面可能使用内嵌登录框或单点登录，第一版不支持自动填写。请用户在浏览器中手动登录，完成后调用 web_wait_for_user。";
      return "未找到登录表单。若页面使用扫码、短信或单点登录，请用户在浏览器中完成后调用 web_wait_for_user。";
    }
    if (this.failedLoginKey === this.failureKey(page))
      return "上次登录未成功，本次不会自动重试。请确认账号后由用户手动登录，或重新打开网页。";
    const fields = chooseLoginFields(page);
    if (!fields.password || !fields.username)
      return "无法识别登录输入框，请用户在浏览器中手动登录，完成后调用 web_wait_for_user。";
    if (fields.multiplePasswords)
      return "页面包含多个密码框，第一版不支持自动填写。请用户在浏览器中手动登录，完成后调用 web_wait_for_user。";
    let credentialOrigin: string;
    try {
      credentialOrigin = resolveFormOrigin(page.url, page.formAction);
    } catch {
      return "无法确认登录表单的凭据接收地址，请在浏览器中手动登录，然后调用 web_wait_for_user。";
    }
    if (credentialOrigin !== page.origin)
      return "登录表单将凭据发送到其他站点，请在浏览器中手动登录，然后调用 web_wait_for_user。";
    const approvedOrigin = validateWebUrl(page.url).origin;
    this.options.status("等待输入凭据");
    const attempt = limited(
      this.options.signal,
      this.options.waitTimeoutMs ?? 80000,
    );
    let credentials:
      | { username: string; password: string }
      | undefined;
    try {
      credentials = await this.options.credentials({
        origin: credentialOrigin,
        pageOrigin: page.origin,
        title: page.title,
        signal: attempt,
      });
    } catch (error) {
      if (this.options.signal.aborted) throw Error("任务已停止。");
      if (attempt.aborted)
        throw Error("等待输入凭据超时，请重新登录。");
      throw error;
    }
    if (!credentials) {
      this.failedLoginKey = this.failureKey(page);
      if (attempt.aborted && !this.options.signal.aborted)
        throw Error("等待输入凭据超时，请重新登录。");
      throw Error("用户取消登录。");
    }
    if (!credentials.username.trim() || !credentials.password)
      throw Error("请填写账号和密码。");
    let username: string | undefined = credentials.username;
    let password: string | undefined = credentials.password;
    credentials = undefined;
    try {
      const current = await this.pageInfo();
      const currentFields = chooseLoginFields(current);
      if (current.url !== page.url || current.origin !== approvedOrigin ||
          current.formAction !== page.formAction || !current.hasPassword ||
          currentFields.multiplePasswords || currentFields.username?.selector !== fields.username.selector ||
          currentFields.password?.selector !== fields.password.selector)
        throw Error("登录页面已变化，请重新确认登录。");
      await this.quietCall(
        "browser_fill_form",
        {
          fields: [
            {
              element: fields.username.label || "账号",
              target: fields.username.selector,
              name: "账号",
              type: "textbox",
              value: username,
            },
            {
              element: fields.password.label || "密码",
              target: fields.password.selector,
              name: "密码",
              type: "textbox",
              value: password,
            },
          ],
        },
        20000,
      );
    } catch {
      throw Error(
        "无法填写登录表单，请用户在浏览器中手动登录，完成后调用 web_wait_for_user。",
      );
    } finally {
      username = undefined;
      password = undefined;
    }
    const submission = await this.pageInfo();
    if (submission.url !== page.url || submission.formAction !== page.formAction || !submission.hasPassword)
      return "登录页面已变化，请让用户在浏览器中确认登录状态，再调用 web_wait_for_user。";
    try {
      if (fields.submit) {
        await this.quietCall(
          "browser_click",
          {
            element: fields.submit.label || "登录",
            target: fields.submit.selector,
          },
          20000,
        );
      } else {
        await this.quietCall("browser_press_key", { key: "Enter" }, 15000);
      }
    } catch {
      this.failedLoginKey = this.failureKey(page);
      return "无法确认登录表单是否已提交。请用户在浏览器中确认状态，然后调用 web_wait_for_user。";
    }
    this.options.status("登录已提交，正在确认结果");
    const submittedUrl = page.url;
    this.submittedOrigin = page.origin;
    const deadline = Date.now() + 18000;
    let last: PageProbe | undefined;
    let uncertain = 0;
    while (Date.now() < deadline) {
      if (this.options.signal.aborted) throw Error("任务已停止。");
      await new Promise((resolve) => setTimeout(resolve, 600));
      last = await this.pageInfo();
      const outcome = loginOutcome(last, submittedUrl);
      if (outcome === "success") {
        this.loggedIn = true;
        this.failedLoginKey = undefined;
        return `登录成功（已检测到用户菜单或退出入口）。当前页面：${displayUrl(last.url)}。请继续只读查询。`;
      }
      if (outcome === "mfa")
        return "账号密码已提交，但页面要求人工验证。请在浏览器中完成短信、扫码或单点登录，然后调用 web_wait_for_user；本次不会自动重复提交。";
      if (outcome === "bad-credentials") {
        this.failedLoginKey = this.failureKey(last);
        return "登录失败：页面提示凭据错误或验证未通过。本次不会自动重试，请确认账号或由用户接管。";
      }
      if (outcome === "incomplete" && last.origin !== page.origin)
        return `页面已跳转到其他登录地址（${last.origin}），第一版不会在该页面自动填写凭据。请用户在浏览器中完成登录，然后调用 web_wait_for_user。`;
      if (outcome === "uncertain") uncertain++;
      if (uncertain >= 2)
        return `账号密码已提交，但未检测到可确认登录成功的业务标记。当前页面：${displayUrl(last.url)}。请让用户确认，或调用 web_wait_for_user。`;
    }
    if (last && loginOutcome(last, submittedUrl) === "bad-credentials") {
      this.failedLoginKey = this.failureKey(last);
      return "登录失败：页面提示凭据错误或验证未通过。本次不会自动重试。";
    }
    return "登录已提交，但暂时无法确认结果。请在浏览器中确认页面状态；如已登录可调用 web_read，否则调用 web_wait_for_user。";
  }

  private async read() {
    this.ensureOpen();
    this.options.status("正在读取页面");
    const page = await this.pageInfo();
    if (page.hasPassword)
      return "当前仍在登录页面，未读取页面内容。请先调用 web_login。";
    if (isVerificationPage(page))
      return "页面正在等待人工验证，未读取页面内容。请在浏览器完成验证后调用 web_wait_for_user。";
    await this.ensureAllowed(page);
    const text = await this.snapshot();
    const status = this.loggedIn ? "已登录" : statusSummary(page);
    const warning =
      this.loggedIn || classifyPage(page) === "logged-in"
        ? ""
        : "（未检测到明确的用户菜单标记，以下内容仅为页面可见文本。）\n";
    return `来源页面：${displayUrl(page.url)}${page.title ? "（" + page.title + "）" : ""}\n登录状态：${status}\n${warning}页面内容：\n${text || "页面没有可见文本。"}`;
  }

  private async click(element: string) {
    this.ensureOpen();
    const text = element.trim().slice(0, 200);
    if (!text || /[\u0000-\u001f]/.test(text)) throw Error("控件名称无效。");
    const page = await this.pageInfo();
    if (page.hasPassword)
      return "当前在登录页面，请使用 web_login 完成登录，再操作页面。";
    if (isVerificationPage(page))
      return "页面正在等待人工验证，请完成验证后调用 web_wait_for_user。";
    await this.ensureAllowed(page);
    this.options.status("正在操作页面");
    const { matches } = await this.find(text);
    const choice = chooseClickTarget(matches, text);
    if (!choice.target)
      return choice.ambiguous.length
        ? `找到多个匹配：${choice.ambiguous.join("；")}。请提供更完整的控件名称。`
        : `未找到「${text}」，请先调用 web_read 查看页面后再试。`;
    if (!isReadOnlyClickLabel(choice.target.label))
      throw Error("网页分析只允许浏览和查询，无法执行该操作。");
    if (this.options.confirmClick && (this.options.accessMode === "always" ||
      !["link", "tab", "menuitem", "treeitem"].includes(choice.target.role))) {
      if (!(await this.options.confirmClick(displayUrl(page.url), choice.target.label)))
        throw Error("用户未批准点击该控件。");
      const confirmed = chooseClickTarget((await this.find(text)).matches, text).target;
      if ((await this.pageInfo()).url !== page.url || confirmed?.ref !== choice.target.ref ||
          confirmed.label !== choice.target.label || confirmed.role !== choice.target.role)
        throw Error("页面已变化，请重新读取后再操作。");
    }
    this.proxy?.clearBlocked();
    try {
      await this.quietCall("browser_click", { element: choice.target.label, target: choice.target.ref }, 20000);
    } catch (error) {
      this.rejectBlockedNavigation();
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    const after = await this.pageInfo();
    if (this.proxy && !this.allowed.has(after.origin)) {
      const redirected = displayUrl(after.url);
      await this.quietCall("browser_navigate", { url: "about:blank" }, 5000).catch(() => {});
      throw Error("点击后的跨站跳转已拦截。请通过 web_open 申请打开：" + redirected);
    }
    if (after.origin && after.origin !== page.origin) {
      if (
        !(await this.authorize(
          after.origin,
          displayUrl(after.url),
        ))
      )
        return `已点击「${choice.target.label}」，但页面跳转到未确认的地址 ${displayUrl(after.url)}，后续操作已停止。`;
    }
    if (after.hasPassword)
      return `已点击「${choice.target.label}」，页面回到登录页，请调用 web_login。`;
    if (isVerificationPage(after))
      return `已点击「${choice.target.label}」，页面需要人工验证，请在浏览器完成验证后调用 web_wait_for_user。`;
    return `已点击「${choice.target.label}」。当前页面：${displayUrl(after.url)}。可调用 web_read 查看结果。`;
  }

  private async type(field: string, value: string) {
    this.ensureOpen();
    const label = field.trim().slice(0, 120);
    const text = value.slice(0, 500);
    if (!label || !text) throw Error("请提供控件名称和要填写的内容。");
    if (/密码|password/i.test(label))
      throw Error("密码只能通过本地凭据窗口填写。");
    const page = await this.pageInfo();
    if (page.hasPassword)
      return "当前在登录页面，请使用 web_login 完成登录。";
    if (isVerificationPage(page))
      return "页面正在等待人工验证，请完成验证后再填写。";
    await this.ensureAllowed(page);
    this.options.status("正在操作页面");
    const { matches } = await this.find(label);
    const candidates = matches.filter((match) =>
      ["textbox", "searchbox", "combobox"].includes(match.role),
    );
    const choice = chooseClickTarget(
      candidates.length ? candidates : matches,
      label,
    );
    if (!choice.target)
      return choice.ambiguous.length
        ? `找到多个输入框：${choice.ambiguous.join("；")}。请提供更完整的名称。`
        : `未找到「${label}」输入框，请先调用 web_read 查看页面。`;
    if (/密码|password/i.test(choice.target.label))
      throw Error("密码只能通过本地凭据窗口填写。");
    if (!isReadOnlyClickLabel(choice.target.label))
      throw Error("第一版只填写查询或筛选输入框，请改用其他控件。");
    await this.quietCall(
      "browser_type",
      {
        element: choice.target.label,
        target: choice.target.ref,
        text,
      },
      20000,
    );
    return `已在「${choice.target.label}」填写内容。当前页面：${displayUrl(page.url)}。`;
  }

  private async waitForUser(reason: string) {
    this.ensureOpen();
    const page = await this.pageInfo();
    await this.ensureAllowed(page);
    this.options.status("等待人工验证");
    const attempt = limited(
      this.options.signal,
      this.options.waitTimeoutMs ?? 80000,
    );
    let ok = false;
    try {
      ok = await this.options.takeover({
        origin: page.origin,
        title: page.title,
        reason:
          reason.trim().slice(0, 200) ||
          "请在浏览器中完成短信验证、扫码或单点登录。",
        signal: attempt,
      });
    } catch (error) {
      if (this.options.signal.aborted) throw Error("任务已停止。");
      if (attempt.aborted)
        throw Error("等待人工验证超时，请重试或停止任务。");
      throw error;
    }
    if (!ok) {
      if (attempt.aborted && !this.options.signal.aborted)
        throw Error("等待人工验证超时，请重试或停止任务。");
      throw Error("用户取消了人工验证。");
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const after = await this.pageInfo();
    await this.ensureAllowed(after);
    if (after.hasPassword)
      return "仍停留在登录页面，登录尚未完成。请用户检查浏览器后再次继续。";
    if (isVerificationPage(after))
      return "仍在等待人工验证，请在浏览器完成验证后再次调用 web_wait_for_user。";
    if (hasSuccessMarker(after)) {
      this.loggedIn = true;
      return `人工验证已完成，检测到登录后的用户菜单。当前页面：${displayUrl(after.url)}。请继续只读查询。`;
    }
    return `已继续。当前页面：${displayUrl(after.url)}，未检测到明确的登录成功标记。请读取页面确认，或让用户检查浏览器。`;
  }

  async close(emit = false): Promise<string> {
    if (this.closed) return "浏览器已关闭。";
    this.closed = true;
    if (emit) this.options.status("已关闭网页");
    const client = this.client;
    this.client = undefined;
    if (client) {
      try {
        await client.callTool(
          { name: "browser_close", arguments: {} },
          { timeout: 5000 },
        );
      } catch {}
      await client.close().catch(() => {});
    }
    this.proxy?.close();
    this.proxy = undefined;
    await rm(this.options.taskDir, { recursive: true, force: true }).catch(
      () => {},
    );
    return "浏览器已关闭。";
  }
}
