import { useEffect, useId, useRef, useState } from "react";
import type { ConnectorAccount, ConnectorDocument, ConnectorInfo } from "../../packages/contracts";

export function connectorStatus(connector: ConnectorInfo) {
  if (connector.status === "unavailable") return "不可用";
  if (connector.status === "reauthorize") return "需重新授权";
  if (connector.status === "revoking") return "解绑中";
  if (connector.status === "revoke_failed") return "解绑失败";
  if (!connector.available) return "不可用";
  return connector.bound ? "已连接" : "未连接";
}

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
      setError(cause instanceof Error ? cause.message.replace(/^.*?Error: /, "") : String(cause));
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  return (
    <section className="settings-card">
      <h3>恩久账号</h3>
      {props.account && <p className="muted">当前账号 {props.account.username} · {props.account.endpoint}</p>}
      <form className="settings-form" onSubmit={(event) => {
        event.preventDefault();
        void update(() => props.login(endpoint, username, password));
      }}>
        <label>恩久服务地址<input type="url" required disabled={busy} value={endpoint} onChange={(event) => change(setEndpoint, event.target.value)} placeholder="https://服务域名/api/v1" /></label>
        <label>用户名<input required disabled={busy} autoComplete="username" value={username} onChange={(event) => change(setUsername, event.target.value)} /></label>
        <label>密码<input type="password" required disabled={busy} autoComplete="current-password" value={password} onChange={(event) => change(setPassword, event.target.value)} /></label>
        {error && <p role="alert">{error}</p>}
        <div className="settings-form-actions">
          {props.account && <button type="button" disabled={busy} onClick={() => void update(props.logout)}>退出账号</button>}
          <button type="submit" className="primary" disabled={busy}>{busy ? "正在处理…" : props.account ? "重新登录或切换账号" : "登录"}</button>
        </div>
      </form>
    </section>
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
        {error && <p role="alert">{error}</p>}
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

export function ConnectorDocumentPicker(props: {
  bindingId: string;
  close: () => void;
  add: (document: ConnectorDocument) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [repositories, setRepositories] = useState<string[] | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
    let alive = true;
    void window.desk.connectorRepositories(props.bindingId).then((values) => {
      if (alive) setRepositories(values);
    }).catch((cause: Error) => {
      if (alive) setError(cause.message.replace(/^.*?Error: /, ""));
    });
    return () => { alive = false; };
  }, [props.bindingId]);
  const rows = (repositories ?? []).filter((item) => item.toLowerCase().includes(query.trim().toLowerCase()));
  async function add() {
    if (!selected || busy) return;
    setError("");
    setBusy(true);
    try {
      props.add(await window.desk.connectorDocument(props.bindingId, selected));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message.replace(/^.*?Error: /, "") : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="connector-document-dialog" aria-labelledby="connector-document-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) props.close(); }}>
      <h2 id="connector-document-title">从 GitHub 中选择</h2>
      <p className="muted">选择一个仓库，将当前 README 版本引用到本轮任务。</p>
      <input type="search" aria-label="搜索 GitHub 仓库" placeholder="搜索仓库" value={query}
        onChange={(event) => setQuery(event.target.value)} />
      <div className="connector-document-list">
        {error && <p role="alert">{error}</p>}
        {!repositories && !error && <p>正在读取仓库…</p>}
        {repositories && !rows.length && <p>{query ? "没有匹配的仓库" : "GitHub App 当前没有可访问的仓库"}</p>}
        {rows.map((repository) => (
          <label key={repository}><input type="radio" name="external-document" value={repository}
            checked={selected === repository} disabled={busy} onChange={() => setSelected(repository)} /> {repository}</label>
        ))}
      </div>
      <div className="settings-form-actions">
        <button type="button" disabled={busy} onClick={props.close}>取消</button>
        <button type="button" disabled={!selected || busy} className="primary" onClick={() => void add()}>
          {busy ? "正在读取…" : "引用 README"}
        </button>
      </div>
    </dialog>
  );
}
