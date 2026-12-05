import { useEffect, useId, useRef, useState } from "react";
import type { ConnectorAccount } from "../../packages/contracts";
import { InlineMessage, friendlyError } from "./feedback";
import { SettingsSection } from "./settings-ui";

export function ConnectorAccountSettings(props: {
  account: ConnectorAccount | null;
  login: (endpoint: string, username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}) {
  const [endpoint, setEndpoint] = useState(props.account?.endpoint ?? "");
  const [username, setUsername] = useState(props.account?.username ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function change(setValue: (value: string) => void, value: string) {
    setValue(value);
    setError("");
  }
  async function update(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(friendlyError(cause));
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  return (
    <SettingsSection
      title="Steplume 账号"
      description={
        props.account
          ? "当前账号 " + props.account.username + " · " + props.account.endpoint
          : "登录后可访问市场、协作与资料库。"
      }
    >
      <form className="settings-form" onSubmit={(event) => {
        event.preventDefault();
        void update(() => props.login(endpoint, username, password));
      }}>
        <label>Steplume 服务地址<input type="url" required disabled={busy} value={endpoint} onChange={(event) => change(setEndpoint, event.target.value)} placeholder="https://服务域名/api/v1" /></label>
        <label>用户名<input required disabled={busy} autoComplete="username" value={username} onChange={(event) => change(setUsername, event.target.value)} /></label>
        <label>密码<input type="password" required disabled={busy} autoComplete="current-password" value={password} onChange={(event) => change(setPassword, event.target.value)} /></label>
        {error && <InlineMessage tone="error">{error}</InlineMessage>}
        <div className="settings-form-actions">
          {props.account && <button type="button" disabled={busy} onClick={() => void update(props.logout)}>退出账号</button>}
          <button type="submit" className="primary" disabled={busy}>{busy ? "正在处理…" : props.account ? "重新登录或切换账号" : "登录"}</button>
        </div>
      </form>
    </SettingsSection>
  );
}

export function ConnectorApiKeyDialog(props: {
  name: string;
  save: (key: string) => Promise<void>;
  close: () => void;
  errorText: (error: unknown, fallback?: string) => string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  async function save() {
    if (!key.trim() || busy) return;
    setError("");
    setBusy(true);
    try {
      await props.save(key.trim());
      props.close();
    } catch (cause) {
      setError(props.errorText(cause, "无法保存连接器 API Key，请重试。"));
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="connector-document-dialog" aria-labelledby={title}
      onCancel={(event) => { event.preventDefault(); if (!busy) props.close(); }}>
      <h2 id={title}>连接「{props.name}」</h2>
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label>连接器 API Key
          <input type="password" required autoFocus autoComplete="off" maxLength={4096}
            disabled={busy} value={key} onChange={(event) => { setKey(event.target.value); setError(""); }} />
        </label>
        {error && <InlineMessage tone="error">{error}</InlineMessage>}
        <div className="settings-form-actions">
          <button type="button" disabled={busy} onClick={props.close}>取消</button>
          <button type="submit" className="primary" disabled={busy || !key.trim()}>
            {busy ? "正在保存…" : "连接"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
