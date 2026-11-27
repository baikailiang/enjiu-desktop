import { createServer, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const page = (body: string, extra = "") => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>演示供应商门户</title>
<style>
body{margin:0;font:14px "Segoe UI","Microsoft YaHei",sans-serif;background:#f7f8f4;color:#23362c}
header{display:flex;justify-content:space-between;align-items:center;padding:14px 26px;background:#edf2e9;border-bottom:1px solid #dce3d9}
main{max-width:720px;margin:40px auto;padding:0 24px}
form{background:#fff;border:1px solid #d5dcd3;border-radius:10px;padding:22px;max-width:420px}
label{display:block;margin:12px 0;font-size:12px;color:#53645a}
input{display:block;width:100%;margin-top:6px;padding:9px;border:1px solid #ccd5cb;border-radius:6px;font:inherit}
button{border:1px solid #d5dcd3;border-radius:7px;background:#fff;padding:8px 13px;font:inherit;cursor:pointer}
.primary{background:#22543d;color:#fff;border-color:#22543d}
.error{color:#922f26;background:#faeae6;padding:9px 11px;border-radius:8px}
table{border-collapse:collapse;width:100%;background:#fff}
th,td{border-bottom:1px solid #e3e9e0;padding:9px 12px;text-align:left}
a{color:#22543d}
</style></head><body>${body}${extra}</body></html>`;

const loginPage = (error = "") => page(`<main><h1>供应商门户登录</h1>
<form method="post" action="/login">
<label for="u">用户名<input id="u" name="username" autocomplete="username"></label>
<label for="p">密码<input id="p" name="password" type="password" autocomplete="current-password"></label>
<button class="primary" type="submit">登录</button>
${error ? `<p role="alert" class="error">${error}</p>` : ""}
</form>
<p><a href="/quotes">待审核报价</a></p>
<p style="color:#6b7a70;font-size:12px">演示账号 demo / demo-pass-123；需要短信验证的账号 mfa / mfa-pass-123。</p>
</main>`);

const header = (user: string) => `<header><span>演示供应商 · ${user}</span>
<form method="post" action="/logout" style="padding:0;border:0;background:none;max-width:none"><button type="submit">退出登录</button></form></header>`;

const dashboard = (user: string) => page(`${header(user)}
<main><h1>工作台</h1><p>欢迎回来，${user}。</p>
<p><a href="/quotes">待审核报价</a></p></main>`);

const quotes = (user: string) => page(`${header(user)}
<main><h1>待审核报价</h1>
<p id="count">共 7 条待审核报价</p>
<table><thead><tr><th>编号</th><th>金额</th><th>提交人</th></tr></thead>
<tbody><tr><td>Q-001</td><td>120000</td><td>张工</td></tr>
<tr><td>Q-002</td><td>88000</td><td>李工</td></tr></tbody></table>
<p><a href="/dashboard">返回工作台</a></p>
<p style="color:#6b7a70;font-size:12px">页面仅展示当前页的前 2 条，总数以页面明确显示为准。</p></main>`);

const mfaPage = (delayMs: number) => page(`<main><h1>身份验证</h1>
<p>请输入短信验证码，或使用手机扫码完成验证。</p>
<form id="mfa" method="post" action="/mfa/verify">
<label for="code">验证码<input id="code" name="code" autocomplete="one-time-code" inputmode="numeric"></label>
<button class="primary" type="submit">验证</button>
</form>
<p style="color:#6b7a70;font-size:12px">演示环境将在 ${Math.round(delayMs / 1000)} 秒后自动完成验证，也可以直接点击验证。</p>
<script>setTimeout(function(){document.getElementById("mfa").submit()},${delayMs})</script>
</main>`);

function parseCookies(header: string | undefined) {
  const cookies = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0)
      cookies.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  return cookies;
}

function redirect(response: ServerResponse, location: string, cookies: string[] = []) {
  response.writeHead(302, {
    location,
    ...(cookies.length ? { "set-cookie": cookies } : {}),
  });
  response.end();
}

function html(response: ServerResponse, body: string, status = 200) {
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(body);
}

export async function startMockSite(
  options: { mfaDelayMs?: number; password?: string } = {},
) {
  const mfaDelayMs = options.mfaDelayMs ?? 2500;
  const demoPassword = options.password ?? "demo-pass-123";
  const counters = { logins: 0, mfaCompletions: 0, logouts: 0 };
  const sessions = new Map<string, { user: string }>();
  let sequence = 0;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const cookies = parseCookies(request.headers.cookie);
    const session = sessions.get(cookies.get("sid") ?? "");
    const user = session?.user;
    if (request.method === "POST") {
      let raw = "";
      request.on("data", (chunk) => (raw += chunk));
      request.on("end", () => {
        const form = new URLSearchParams(raw);
        if (url.pathname === "/login") {
          counters.logins++;
          const name = form.get("username") ?? "";
          const password = form.get("password") ?? "";
          if (name === "demo" && password === demoPassword) {
            const sid = "s" + ++sequence;
            sessions.set(sid, { user: name });
            redirect(response, "/dashboard", [`sid=${sid}; Path=/; HttpOnly`]);
          } else if (name === "mfa" && password === "mfa-pass-123") {
            redirect(response, "/mfa", [
              "pending=mfa; Path=/; HttpOnly",
            ]);
          } else {
            html(response, loginPage("用户名或密码错误"), 200);
          }
          return;
        }
        if (url.pathname === "/mfa/verify") {
          if (cookies.get("pending") === "mfa") {
            counters.mfaCompletions++;
            const sid = "s" + ++sequence;
            sessions.set(sid, { user: "mfa" });
            redirect(response, "/dashboard", [
              `sid=${sid}; Path=/; HttpOnly`,
              "pending=; Path=/; Max-Age=0",
            ]);
          } else redirect(response, "/");
          return;
        }
        if (url.pathname === "/logout") {
          counters.logouts++;
          redirect(response, "/", ["sid=; Path=/; Max-Age=0"]);
          return;
        }
        response.writeHead(404).end();
      });
      return;
    }
    if (url.pathname === "/login" || url.pathname === "/") {
      if (user) return redirect(response, "/dashboard");
      return html(response, loginPage());
    }
    if (url.pathname === "/mfa") {
      if (cookies.get("pending") !== "mfa") return redirect(response, "/");
      return html(response, mfaPage(mfaDelayMs));
    }
    if (url.pathname === "/dashboard") {
      if (!user) return redirect(response, "/");
      return html(response, dashboard(user));
    }
    if (url.pathname === "/quotes") {
      if (!user) return redirect(response, "/");
      return html(response, quotes(user));
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: "http://127.0.0.1:" + port,
    counters,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const site = await startMockSite();
  console.log("演示供应商门户: " + site.url);
  console.log("账号 demo / demo-pass-123");
  console.log("需要短信验证的账号 mfa / mfa-pass-123（2.5 秒后自动完成）");
  console.log("Ctrl+C 结束");
}