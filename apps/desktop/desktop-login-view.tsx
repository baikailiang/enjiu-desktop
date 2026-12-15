import { useEffect, useState, type ReactNode } from "react";
import type { Api, ConnectorAccount, DesktopAuthState } from "../../packages/contracts";
import { InlineMessage, friendlyError } from "./feedback";

type LoginAPI = Pick<Api, "desktopAuthState" | "onDesktopAuthChanged" | "desktopAuthStart" | "desktopAuthCancel" | "desktopAuthRestore">;

export function DesktopLoginGate(props: { api: LoginAPI; app: (account: ConnectorAccount) => ReactNode }) {
  const { api } = props;
  const [state, setState] = useState<DesktopAuthState>({ status: "checking" });
  const [error, setError] = useState("");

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
  const waiting = state.status === "waiting";
  const busy = state.status === "checking" || state.status === "exchanging";
  const status = state.status === "checking" ? "正在检查登录状态…" : state.status === "exchanging" ? "正在确认网页登录结果…"
    : waiting ? "请在浏览器完成登录，然后点击「打开 Steplume」。" : "登录后进入工作台。";
  function run(action: () => Promise<void>) {
    setError("");
    void action().catch(cause => setError(friendlyError(cause, "登录操作失败，请重试。")));
  }

  return <main className="desktop-login">
    <section aria-labelledby="desktop-login-title" className="desktop-login-card">
      <img className="desktop-login-brand" src="./brand.png" alt="" />
      <h1 id="desktop-login-title">登录 Steplume</h1>
      <p role="status">{status}</p>
      {(error || state.message) && <InlineMessage tone="error">{error || state.message}</InlineMessage>}
      {waiting ? <div className="desktop-login-actions">
        <button className="primary" onClick={() => run(api.desktopAuthStart)}>重新打开登录页面</button>
        <button onClick={() => run(api.desktopAuthCancel)}>取消</button>
      </div> : !busy && <div className="desktop-login-actions">
        <button className="primary" onClick={() => run(api.desktopAuthStart)}>在浏览器登录</button>
        {state.message && <button onClick={() => run(api.desktopAuthRestore)}>检查登录状态</button>}
      </div>}
    </section>
  </main>;
}
