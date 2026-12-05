export interface PageField {
  selector: string;
  kind: string;
  type: string;
  name: string;
  label: string;
  autocomplete: string;
  placeholder: string;
  index: number;
}

export interface PageControl {
  selector: string;
  label: string;
  role: "button" | "link";
  submit: boolean;
}

export interface PageProbe {
  url: string;
  origin: string;
  title: string;
  bodyText: string;
  bodyLength: number;
  formAction: string;
  hasPassword: boolean;
  passwordCount: number;
  hasCode: boolean;
  iframeCount: number;
  fields: PageField[];
  controls: PageControl[];
  alerts: string;
}

export const PAGE_PROBE_SCRIPT = `() => {
  const visible = (el) => {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  };
  const unique = (el) => {
    if (el.id) return "#" + CSS.escape(el.id);
    const tag = el.tagName.toLowerCase();
    if (el.getAttribute("name")) {
      const value = el.getAttribute("name");
      const same = document.querySelectorAll(tag + "[name=\\"" + CSS.escape(value) + "\\"]");
      if (same.length === 1) return tag + "[name=\\"" + CSS.escape(value) + "\\"]";
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      const name = node.tagName.toLowerCase();
      let index = 1;
      let sibling = node;
      while ((sibling = sibling.previousElementSibling)) {
        if (sibling.tagName === node.tagName) index++;
      }
      parts.unshift(name + ":nth-of-type(" + index + ")");
      if (node === document.body) break;
      node = node.parentElement;
    }
    return parts.join(" > ");
  };
  const textOf = (el) => ((el.innerText || el.textContent || el.value || "") + "").replace(/\\s+/g, " ").trim().slice(0, 120);
  const inputs = [...document.querySelectorAll("input,textarea,select")].filter((el) => el.type !== "hidden" && visible(el));
  const passwordInputs = inputs.filter((el) => el.type === "password");
  const password = passwordInputs[0];
  const form = password?.form;
  const fields = (form ? inputs.filter((el) => el.form === form) : inputs).map((el, index) => {
    const label = (el.labels && el.labels[0] ? textOf(el.labels[0]) : "") ||
      (el.getAttribute("aria-label") || "") || (el.getAttribute("placeholder") || "");
    return {
      selector: unique(el),
      kind: el.tagName.toLowerCase() === "select" ? "combobox" : (el.type || "text"),
      type: el.type || "",
      name: el.getAttribute("name") || "",
      label: label.slice(0, 120),
      autocomplete: el.getAttribute("autocomplete") || "",
      placeholder: el.getAttribute("placeholder") || "",
      index
    };
  });
  const buttons = [...document.querySelectorAll("button,input[type=submit],input[type=image],[role=button],a")]
    .filter((el) => visible(el) && (!form || el.form === form));
  const redirectedSubmit = buttons.find((el) => {
    if (!el.hasAttribute("formaction")) return false;
    try { return new URL(el.formAction, document.baseURI).origin !== location.origin; }
    catch { return true; }
  });
  const action = redirectedSubmit?.formAction || form?.action || "";
  const controls = buttons.map((el) => ({
    selector: unique(el),
    label: textOf(el),
    role: el.tagName.toLowerCase() === "a" ? "link" : "button",
    submit: el.type === "submit" || el.type === "image"
  })).filter((c) => c.label);
  const code = inputs.some((el) => (el.getAttribute("autocomplete") || "").toLowerCase() === "one-time-code") ||
    inputs.some((el) => /otp|one.?time|code|verify|captcha/i.test((el.getAttribute("name") || "") + " " + (el.id || "")));
  const alerts = [...document.querySelectorAll("[role=alert],[role=status]")].filter(visible).map(textOf).join(" ").slice(0, 500);
  return JSON.stringify({
    url: location.href,
    origin: location.origin,
    title: document.title,
    bodyText: ((document.body && document.body.innerText) || "").replace(/\\s+/g, " ").slice(0, 8000),
    bodyLength: ((document.body && document.body.innerText) || "").length,
    formAction: action,
    hasPassword: passwordInputs.length > 0,
    passwordCount: passwordInputs.length,
    hasCode: code,
    iframeCount: document.querySelectorAll("iframe").length,
    fields,
    controls,
    alerts
  });
}`;

const mfaPattern =
  /(验证码|动态码|短信验证|扫码|二维码|二次验证|双因素|身份验证|请验证|authenticator|verification code|two-factor|2fa|one-time|otp)/i;
const errorPattern =
  /(密码错误|用户名或密码|账号或密码|登录失败|认证失败|凭证无效|账号已锁定|incorrect|invalid credential|authentication failed|wrong password|access denied)/i;
const successPattern =
  /(退出登录|退出账号|注销|登出|log ?out|sign ?out|个人中心|我的账户|账户设置|用户菜单)/i;
const usernamePattern =
  /(user|account|login|email|phone|mobile|账号|帐号|用户|手机|邮箱|工号)/i;

export function isLoopbackHost(hostname: string) {
  return ["127.0.0.1", "localhost", "[::1]", "::1"].includes(
    hostname.toLowerCase(),
  );
}

export function validateWebUrl(raw: string): {
  url: string;
  origin: string;
  display: string;
} {
  const text = raw.trim();
  if (!text || text.length > 2000) throw Error("网址长度无效");
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw Error("网址格式无效");
  }
  if (parsed.username || parsed.password)
    throw Error("网址不能包含账号或密码");
  if (!["https:", "http:"].includes(parsed.protocol))
    throw Error("只允许打开 HTTPS 网址");
  if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname))
    throw Error("正式网站必须使用 HTTPS；本机演示可使用 127.0.0.1 或 localhost");
  return {
    url: parsed.href,
    origin: parsed.origin,
    display: parsed.origin + parsed.pathname,
  };
}

export function displayUrl(raw: string) {
  try {
    const parsed = new URL(raw);
    return parsed.origin + parsed.pathname;
  } catch {
    return "<无效网址>";
  }
}

export function requestedWebUrls(prompt: string) {
  const urls = new Set<string>();
  for (const match of prompt.matchAll(/https?:\/\/[^\s<>"“”'`，。！？；、）】》]+/gi)) {
    try {
      const url = validateWebUrl(match[0].replace(/[),.;!?]+$/, ""));
      urls.add(url.url);
    } catch {
      // Ordinary task text can contain incomplete or unsupported links.
    }
  }
  return urls;
}

export function requestedWebOrigins(prompt: string) {
  return new Set(Array.from(requestedWebUrls(prompt), url => new URL(url).origin));
}

export function redactTextUrls(text: string) {
  return text.replace(/https?:\/\/[^\s"'<>)]+/gi, (value) => {
    try {
      return displayUrl(value);
    } catch {
      return "<链接>";
    }
  });
}

export function resolveFormOrigin(pageUrl: string, action: string) {
  return validateWebUrl(new URL(action, pageUrl).href).origin;
}

function cleanLabel(line: string) {
  return line
    .replace(/\[ref=[^\]]*\]/g, "")
    .replace(/\[(?:active|cursor=[^\]]+|level=\d+|checked|disabled|expanded|selected|pressed|box=[^\]]+)\]/g, "")
    .replace(/^\s*-\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function quotedLabel(line: string) {
  const match = /^([a-z][a-z0-9_-]*)\s+"([^"]*)"/.exec(line);
  return match ? { role: match[1], label: match[2].trim() } : undefined;
}

const inputRoles = new Set([
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "slider",
  "spinbutton",
]);

const structuralRoles = new Set([
  "generic",
  "group",
  "region",
  "banner",
  "main",
  "navigation",
  "list",
  "listitem",
  "table",
  "rowgroup",
  "row",
  "cell",
  "columnheader",
  "rowheader",
  "heading",
  "paragraph",
  "text",
  "link",
  "button",
  "img",
  "tab",
  "tablist",
  "dialog",
  "form",
  "article",
  "separator",
  "status",
  "alert",
  "note",
  "toolbar",
  "menu",
  "menuitem",
  "option",
]);

export function sanitizeSnapshot(
  snapshot: string,
  limit = 18000,
): string {
  const lines: string[] = [];
  let inCode = false;
  for (const rawLine of snapshot.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "```yaml") continue;
    if (/^```(?:js|javascript|typescript|ts)\s*$/i.test(line)) {
      inCode = true;
      continue;
    }
    if (line === "```") {
      inCode = false;
      continue;
    }
    if (inCode) continue;
    if (
      !line ||
      /^(### Page|### Snapshot|### Events|### Result|### Ran Playwright code)/.test(
        line,
      ) ||
      /^-\s*(Page URL|Page Title|Snapshot|New console entries|Events):/.test(
        line,
      ) ||
      line.startsWith("[Snapshot]")
    )
      continue;
    if (/^-\s*\/url:/.test(line) || /\/url:/.test(line)) continue;
    const cleaned = cleanLabel(line);
    if (!cleaned || cleaned === "-" || cleaned.startsWith("/")) continue;
    const label = quotedLabel(cleaned);
    if (label) {
      if (inputRoles.has(label.role)) {
        lines.push(label.label ? `[输入框] ${label.label}` : "[输入框]");
        continue;
      }
      if (structuralRoles.has(label.role)) {
        if (label.label) lines.push(label.label);
        continue;
      }
    }
    const roleText = /^([a-z][a-z0-9_-]*):\s*(.*)$/.exec(cleaned);
    if (roleText) {
      const [, role, content] = roleText;
      if (inputRoles.has(role)) {
        lines.push(content ? `[输入框] ${content}` : "[输入框]");
        continue;
      }
      if (content) lines.push(content);
      continue;
    }
    lines.push(cleaned);
  }
  let text = redactTextUrls(lines.join("\n"))
    .replace(/[A-Za-z0-9_-]{40,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "<已隐藏>")
    .replace(/\b[a-f0-9]{32,}\b/gi, "<已隐藏>")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (text.length > limit)
    text = text.slice(0, limit) + "\n（页面内容较长，已截断）";
  return text;
}

export function sanitizeFindOutput(text: string, limit = 600): string {
  const rows = text
    .split(/\r?\n/)
    .map((line) => quotedLabel(cleanLabel(line)))
    .filter((row): row is { role: string; label: string } => !!row)
    .map((row) => `${row.role === "link" || row.role === "button" ? row.role : "元素"}：${row.label}`)
    .slice(0, 5);
  return rows.join("；").slice(0, limit);
}

export function parseBrowserFind(text: string) {
  const matches: { role: string; label: string; ref: string }[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const ref = /\[ref=([^\]]+)\]/.exec(line);
    if (!ref) continue;
    const label = quotedLabel(cleanLabel(line));
    if (!label) continue;
    matches.push({ role: label.role, label: label.label, ref: ref[1] });
  }
  return matches;
}

const clickableRoles = new Set([
  "link",
  "button",
  "tab",
  "menuitem",
  "option",
  "checkbox",
  "radio",
  "switch",
]);

export function chooseClickTarget(
  matches: { role: string; label: string; ref: string }[],
  text: string,
) {
  const wanted = text.trim().toLowerCase();
  if (!wanted) return { ambiguous: [] as string[] };
  const exact = matches.filter(
    (match) => match.label.trim().toLowerCase() === wanted,
  );
  const contains = matches.filter(
    (match) => match.label.toLowerCase().includes(wanted),
  );
  const prefer = (rows: typeof matches) => {
    const interactive = rows.filter((row) => clickableRoles.has(row.role));
    return interactive.length ? interactive : rows;
  };
  const candidates = exact.length ? prefer(exact) : prefer(contains);
  const unique = new Map(candidates.map((row) => [row.label + row.ref, row]));
  const rows = [...unique.values()];
  if (!rows.length) return { ambiguous: [] as string[] };
  if (rows.length === 1) return { target: rows[0] };
  return { ambiguous: rows.slice(0, 5).map((row) => row.label) };
}

function fieldScore(field: PageField, passwordIndex: number) {
  const meta = [
    field.name,
    field.label,
    field.autocomplete,
    field.placeholder,
  ]
    .join(" ")
    .toLowerCase();
  let score = 0;
  if (/username|email|account|login/.test(field.autocomplete.toLowerCase()))
    score += 6;
  if (usernamePattern.test(meta)) score += 4;
  if (field.type === "email" || field.type === "tel") score += 2;
  if (field.kind === "searchbox") score -= 3;
  if (passwordIndex >= 0 && field.index === passwordIndex - 1) score += 3;
  if (passwordIndex >= 0 && field.index < passwordIndex) score += 1;
  if (field.index > passwordIndex && passwordIndex >= 0) score -= 2;
  return score;
}

export function chooseLoginFields(probe: PageProbe) {
  const password = probe.fields.find((field) => field.type === "password");
  if (!password) return { password: undefined, username: undefined };
  const candidates = probe.fields.filter(
    (field) =>
      field.type !== "password" &&
      !["hidden", "submit", "button", "checkbox", "radio"].includes(
        field.type,
      ),
  );
  const username = [...candidates].sort(
    (a, b) => fieldScore(b, password.index) - fieldScore(a, password.index),
  )[0];
  const submitPattern = /(登录|登入|登陆|sign in|log in|login|继续|下一步|submit|确定)/i;
  const buttons = probe.controls.filter((control) => control.role === "button");
  const submit =
    buttons.find(
      (control) => control.submit && submitPattern.test(control.label),
    ) ||
    buttons.find((control) => control.submit) ||
    buttons.find((control) => submitPattern.test(control.label)) ||
    probe.controls.find((control) => submitPattern.test(control.label));
  return {
    password,
    username,
    submit,
    multiplePasswords: probe.passwordCount > 1,
  };
}

export function hasSuccessMarker(probe: PageProbe) {
  return (
    successPattern.test(
      probe.bodyText + " " + probe.controls.map((x) => x.label).join(" "),
    )
  );
}

export function isVerificationPage(probe: PageProbe) {
  return probe.hasCode || mfaPattern.test(probe.bodyText + " " + probe.alerts);
}

export function isErrorPage(probe: PageProbe) {
  return errorPattern.test(probe.bodyText + " " + probe.alerts);
}

export function classifyPage(probe: PageProbe) {
  if (probe.hasPassword) return "login" as const;
  if (isVerificationPage(probe)) return "mfa" as const;
  if (hasSuccessMarker(probe)) return "logged-in" as const;
  if (probe.bodyLength < 20) return "unknown" as const;
  return "logged-in-uncertain" as const;
}

export function loginOutcome(probe: PageProbe, submittedUrl: string) {
  if (probe.hasPassword) {
    return isErrorPage(probe)
      ? ("bad-credentials" as const)
      : ("incomplete" as const);
  }
  if (isVerificationPage(probe)) return "mfa" as const;
  if (isErrorPage(probe)) return "bad-credentials" as const;
  if (hasSuccessMarker(probe)) return "success" as const;
  if (probe.url !== submittedUrl && probe.bodyLength >= 20)
    return "uncertain" as const;
  return "incomplete" as const;
}

export function statusSummary(probe: PageProbe) {
  const kind = classifyPage(probe);
  if (kind === "login") return "登录页";
  if (kind === "mfa") return "等待人工验证";
  if (kind === "logged-in") return "已登录";
  if (kind === "logged-in-uncertain") return "登录状态待确认";
  return "页面状态未知";
}

const dangerClick =
  /(提交|删除|移除|下载|导出|支付|付款|下单|保存|修改|编辑|审批通过|已通过|同意|驳回|退出|注销|登出|log ?out|sign ?out|delete|remove|download|export|pay|submit|approve|reject|save|edit)/i;
const dangerExact = new Set(["通过", "确定", "确认", "继续提交", "apply"]);

export function isReadOnlyClickLabel(label: string) {
  const text = label.trim();
  return !dangerExact.has(text.toLowerCase()) && !dangerClick.test(text);
}

export function describeBrowserError(error: unknown): string {
  const raw =
    error instanceof Error
      ? `${(error as Error & { code?: string }).code ?? ""} ${error.message}`
      : String(error ?? "");
  const text = raw.toLowerCase();
  if (
    text.includes("msedge") &&
    (text.includes("not found") ||
      text.includes("doesn't exist") ||
      text.includes("executable"))
  )
    return "未找到 Microsoft Edge，请安装 Edge 后再使用网页助手。";
  if (
    text.includes("abort") ||
    text.includes("取消") ||
    text.includes("stopped")
  )
    return "网页操作已停止。";
  if (
    text.includes("browser has been closed") ||
    text.includes("target page, context or browser has been closed") ||
    text.includes("browser closed") ||
    text.includes("page closed")
  )
    return "浏览器已关闭，请重新打开网页后再试。";
  if (
    text.includes("timeout") ||
    text.includes("timed out") ||
    text.includes("超时")
  )
    return "页面操作超时，请稍后重试或由用户接管。";
  if (text.includes("strict mode violation") || text.includes("multiple"))
    return "页面上存在多个匹配项，请使用更准确的控件名称。";
  if (
    text.includes("not found") ||
    text.includes("no element") ||
    text.includes("unable to locate")
  )
    return "未找到该控件，请先读取页面或换一个更准确的名称。";
  return "浏览器操作失败，请稍后重试或由用户接管。";
}

export function parseProbe(text: string): PageProbe {
  const start = text.indexOf("### Result");
  let body = start >= 0 ? text.slice(start + 10) : text;
  const end = body.indexOf("### Ran Playwright code");
  if (end >= 0) body = body.slice(0, end);
  body = body.trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
    if (typeof parsed === "string") parsed = JSON.parse(parsed);
  } catch {
    throw Error("页面信息解析失败");
  }
  if (!parsed || typeof parsed !== "object")
    throw Error("页面信息解析失败");
  const row = parsed as Record<string, unknown>;
  const string = (value: unknown, max = 8000) =>
    typeof value === "string" ? value.slice(0, max) : "";
  return {
    url: string(row.url, 2000),
    origin: string(row.origin, 500),
    title: string(row.title, 300),
    bodyText: string(row.bodyText, 8000),
    bodyLength: Number(row.bodyLength) || 0,
    formAction: string(row.formAction, 2000),
    hasPassword: row.hasPassword === true,
    passwordCount: Number(row.passwordCount) || 0,
    hasCode: row.hasCode === true,
    iframeCount: Number(row.iframeCount) || 0,
    fields: Array.isArray(row.fields)
      ? (row.fields as PageField[]).slice(0, 40)
      : [],
    controls: Array.isArray(row.controls)
      ? (row.controls as PageControl[]).slice(0, 60)
      : [],
    alerts: string(row.alerts, 500),
  };
}
