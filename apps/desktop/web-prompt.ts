import type { WebPromptResult } from "./web-prompt-preload";

declare global {
  interface Window {
    webPrompt: {
      result: (payload: WebPromptResult) => Promise<{ error?: string } | undefined>;
    };
  }
}

const query = new URLSearchParams(location.search),
  text = (name: string, max = 300) =>
    (query.get(name) ?? "").trim().slice(0, max),
  mode = text("mode", 20) === "takeover" ? "takeover" : "credentials",
  origin = text("origin", 300),
  pageOrigin = text("pageOrigin", 300),
  siteTitle = text("title", 300),
  reason = text("reason", 300);
const byId = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
byId("title").textContent =
  mode === "takeover" ? "等待人工验证" : "填写登录凭据";
byId("origin").textContent = origin || "未知地址";
byId("pageOrigin").textContent =
  pageOrigin && pageOrigin !== origin
    ? `当前页面：${pageOrigin}${siteTitle ? " · " + siteTitle : ""}`
    : siteTitle;
if (mode === "takeover") {
  byId("credentials").hidden = true;
  byId("takeover").hidden = false;
  byId("reason").textContent = reason || "请在浏览器中完成验证。";
  byId("continue").focus();
} else {
  byId("takeover").hidden = true;
  byId("credentials").hidden = false;
  byId("username").focus();
}
function showError(message: string) {
  const error = byId(mode === "takeover" ? "takeoverError" : "error");
  error.textContent = message;
  error.hidden = false;
}
async function send(payload: WebPromptResult) {
  const response = await window.webPrompt
    .result(payload)
    .catch(() => ({ error: "提交失败，请重试" }));
  if (response?.error) showError(response.error);
  else if (payload.action === "login") byId<HTMLInputElement>("password").value = "";
}
byId<HTMLButtonElement>("cancel").addEventListener("click", () =>
  void send({ action: "cancel" }),
);
byId<HTMLButtonElement>("takeoverCancel").addEventListener("click", () =>
  void send({ action: "cancel" }),
);
byId<HTMLButtonElement>("continue").addEventListener("click", () =>
  void send({ action: "continue" }),
);
byId<HTMLFormElement>("credentials").addEventListener("submit", (event) => {
  event.preventDefault();
  const username = byId<HTMLInputElement>("username").value.trim(),
    password = byId<HTMLInputElement>("password").value;
  if (!username || !password) {
    showError("请填写账号和密码。");
    return;
  }
  void send({ action: "login", username, password });
});
