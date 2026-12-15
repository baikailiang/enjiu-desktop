import { useEffect, useId, useRef, useState } from "react";
import { InlineMessage } from "./feedback";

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
