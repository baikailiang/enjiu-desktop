import { useEffect, useState, type ReactNode } from "react";
import type { Api, ConnectorAccount, DesktopAuthState } from "../../packages/contracts";
import { InlineMessage, friendlyError } from "./feedback";

type LoginAPI = Pick<Api, "desktopAuthState" | "onDesktopAuthChanged" | "desktopAuthStart" | "desktopAuthCancel" | "desktopAuthRestore" | "desktopAuthReloadConfig">;
type LoginAction = "start" | "cancel" | "restore" | "reload";

const actionLabel: Record<LoginAction, string> = {
  start: "正在打开浏览器…",
  cancel: "正在取消…",
  restore: "正在检查…",
  reload: "正在读取配置…",
};

export function DesktopLoginGate(props: { api: LoginAPI; app: (account: ConnectorAccount) => ReactNode }) {
  const { api } = props;
  const [state, setState] = useState<DesktopAuthState>({ status: "checking" });
  const [error, setError] = useState("");
  const [pending, setPending] = useState<LoginAction | null>(null);

  useEffect(() => {
    let alive = true;
    let changed = false;
    const unsubscribe = api.onDesktopAuthChanged(value => {
      changed = true;
      setError("");
      setState(value);
    });
    void api.desktopAuthState().then(value => {
      if (alive && !changed) setState(value);
    }).catch(cause => {
      if (alive && !changed) setState({ status: "signed-out", message: friendlyError(cause, "暂时无法检查登录状态") });
    });
    return () => { alive = false; unsubscribe(); };
  }, [api]);

  if (state.status === "signed-in" && state.account) return props.app(state.account);
  if (state.status === "checking" && !error && !state.configError) {
    return (
      <main className="startup-screen">
        <img src="brand.png" alt="" />
        <p role="status">
          {pending === "restore" ? "正在检查登录状态…" : "正在启动 Steplume…"}
        </p>
      </main>
    );
  }
  const waiting = state.status === "waiting";
  const configError = Boolean(state.configError);
  const checking = state.status === "checking";
  const opening = state.status === "opening" || pending === "start";
  const exchanging = state.status === "exchanging";
  const working = checking || opening || exchanging || pending !== null;
  const status = configError ? ""
    : checking ? "正在检查登录状态…"
    : opening ? "正在创建登录请求并打开浏览器…"
    : exchanging ? "正在确认登录结果…"
    : waiting ? "请在浏览器完成登录"
    : "";
  const errorText = error || state.configError || state.message;

  function run(action: LoginAction, invoke: () => Promise<unknown>) {
    setError("");
    setPending(action);
    void invoke()
      .catch(cause => setError(friendlyError(cause, "登录操作失败，请重试。")))
      .finally(() => setPending(current => current === action ? null : current));
  }

  return <div className="desktop-login-shell">
    <div className="desktop-login-aurora" aria-hidden="true">
      <span className="aurora-warm" />
      <span className="aurora-violet" />
      <span className="aurora-blue" />
    </div>
    <header className="app-titlebar desktop-login-titlebar" aria-label="Steplume" />
    <main className="desktop-login">
      <section aria-labelledby="desktop-login-title" aria-busy={working} className="desktop-login-stage" data-waiting={waiting ? "true" : undefined}>
        <h1 id="desktop-login-title" className="desktop-login-sr-title">
          {configError ? "登录配置不可用" : `登录 ${state.schoolName || "Steplume"}`}
        </h1>

        {/* 品牌区：Logo + 字标（设计稿 00-1：居中渐变 Logo + 黑字标） */}
        <div className="desktop-login-brand">
          <img src="./brand.png" alt="" draggable={false} />
          <span>Steplume</span>
        </div>
        <p className="desktop-login-tagline">育才 · 招聘 · 就业，一站式工作学习AI能力中台</p>

        <p className={`desktop-login-status${status ? "" : " is-empty"}`} role="status" aria-live="polite">
          {working ? <span className="desktop-login-spinner" aria-hidden="true" /> : status ? <span className="desktop-login-status-dot" aria-hidden="true" /> : null}
          {status && <span>{status}</span>}
        </p>
        {errorText && <InlineMessage tone="error">{errorText}</InlineMessage>}

        {configError ? (
          <div className="desktop-login-actions">
            <button type="button" className="primary" disabled={pending === "reload"} onClick={() => run("reload", api.desktopAuthReloadConfig)}>
              <span>{pending === "reload" ? actionLabel.reload : "重新读取配置"}</span>
            </button>
          </div>
        ) : waiting ? (
          <>
            <ol className="desktop-login-steps">
              <li>在浏览器完成学校账号登录</li>
              <li>点击「打开 Steplume」返回应用</li>
            </ol>
            <p className="desktop-login-note">登录请求 5 分钟内有效</p>
            <div className="desktop-login-actions">
              <button type="button" className="primary" disabled={working} onClick={() => run("start", api.desktopAuthStart)}>
                <span>{pending === "start" ? actionLabel.start : "重新打开登录页面"}</span>
              </button>
              <button type="button" disabled={working} onClick={() => run("cancel", api.desktopAuthCancel)}>
                {pending === "cancel" ? actionLabel.cancel : "取消"}
              </button>
            </div>
          </>
        ) : checking || opening || exchanging ? (
          <div className="desktop-login-actions">
            <button type="button" className="primary" disabled>
              {checking ? "正在检查登录状态…" : exchanging ? "正在确认登录结果…" : actionLabel.start}
            </button>
          </div>
        ) : (
          <div className="desktop-login-actions">
            <div className="desktop-login-cta">
              <button type="button" className="primary" disabled={working} onClick={() => run("start", api.desktopAuthStart)}>
                <span>登录</span>
              </button>
              <img className="desktop-login-mascot" src="./login-mascot.png" alt="" draggable={false} />
            </div>
            {state.canRecheck && state.message && (
              <button type="button" disabled={working} onClick={() => run("restore", api.desktopAuthRestore)}>
                {pending === "restore" ? actionLabel.restore : "检查登录状态"}
              </button>
            )}
          </div>
        )}
      </section>
    </main>
  </div>;
}
