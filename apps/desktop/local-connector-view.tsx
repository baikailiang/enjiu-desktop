import { useEffect, useId, useRef, useState } from "react";
import type { ConnectorDraftCheck, ConnectorDraftInput } from "../../packages/contracts";
import { friendlyError, InlineMessage } from "./feedback";

export function LocalConnectorDialog(props: {
  seed: ConnectorDraftInput;
  check: (input: ConnectorDraftInput, apiKey?: string) => Promise<ConnectorDraftCheck>;
  save: (checkId: string, allowedTools: string[]) => Promise<void>;
  discard: (checkId: string) => Promise<void>;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [draft, setDraft] = useState(props.seed);
  const [apiKey, setApiKey] = useState("");
  const [checked, setChecked] = useState<ConnectorDraftCheck>();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState<"check" | "save">();
  const [error, setError] = useState("");

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  function clearCheck() {
    if (checked) void props.discard(checked.id).catch(() => undefined);
    setChecked(undefined);
    setSelected([]);
  }

  function update(input: Partial<ConnectorDraftInput>) {
    clearCheck();
    setError("");
    setDraft(previous => ({ ...previous, ...input }));
  }

  async function testConnection() {
    if (busy || !draft.displayName.trim() || !draft.mcpUrl.trim() || (draft.authType === "api-key" && !apiKey.trim())) return;
    clearCheck();
    setBusy("check");
    setError("");
    try {
      setChecked(await props.check(draft, draft.authType === "api-key" ? apiKey : undefined));
    } catch (cause) {
      setError(friendlyError(cause, "连接测试失败，请检查 MCP 地址和认证方式。"));
    } finally {
      setBusy(undefined);
    }
  }

  async function save() {
    if (busy || !checked || !selected.length) return;
    setBusy("save");
    setError("");
    try {
      await props.save(checked.id, selected);
      setApiKey("");
      props.close();
    } catch (cause) {
      setError(friendlyError(cause, "无法保存连接器，请重试。"));
      setBusy(undefined);
    }
  }

  function close() {
    if (busy) return;
    clearCheck();
    props.close();
  }

  return <dialog ref={dialog} className="connector-document-dialog local-connector-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="local-connector-head">
      <h2 id={title}>创建本地连接器</h2>
      <button type="button" className="local-connector-close" aria-label="关闭" disabled={Boolean(busy)} onClick={close}>
        ×
      </button>
    </div>
    <form className="settings-form" onSubmit={event => { event.preventDefault(); void testConnection(); }}>
      <fieldset disabled={Boolean(busy)}>
        <label>连接器名称<input required maxLength={120} value={draft.displayName}
          onChange={event => update({ displayName: event.target.value })} /></label>
        <label>用途（可选）<input maxLength={500} value={draft.description}
          onChange={event => update({ description: event.target.value })} /></label>
        <label>MCP 地址<input required type="url" maxLength={2000} value={draft.mcpUrl}
          placeholder="https://服务域名/mcp" onChange={event => update({ mcpUrl: event.target.value })} /></label>
        <label>认证方式<select value={draft.authType} onChange={event => {
          setApiKey("");
          update({ authType: event.target.value === "api-key" ? "api-key" : "none" });
        }}>
          <option value="none">无认证</option>
          <option value="api-key">API Key</option>
        </select></label>
        {draft.authType === "api-key" && <>
          <label>认证请求头<input required maxLength={72} value={draft.apiKeyHeader}
            onChange={event => update({ apiKeyHeader: event.target.value })} /></label>
          <label>连接器 API Key<input type="password" required autoComplete="off" maxLength={4096}
            value={apiKey} onChange={event => { clearCheck(); setError(""); setApiKey(event.target.value); }} /></label>
        </>}
      </fieldset>
      {checked && <section aria-label="可选工具">
        <p role="status">连接成功，发现 {checked.tools.length} 项工具。请选择允许任务使用的工具。</p>
        <div className="connector-document-list">
          {checked.tools.map(tool => <label key={tool.name}>
            <input type="checkbox" checked={selected.includes(tool.name)}
              disabled={Boolean(busy) || selected.length >= 50 && !selected.includes(tool.name)}
              onChange={event => setSelected(items => event.target.checked ? [...items, tool.name] : items.filter(name => name !== tool.name))} />
            <span><b>{tool.title || tool.name}</b>{tool.title && <small>{tool.name}</small>}
              {tool.description && <small>{tool.description}</small>}</span>
          </label>)}
        </div>
      </section>}
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
      <div className="settings-form-actions">
        <button type="button" disabled={Boolean(busy)} onClick={close}>取消</button>
        <button type="submit" disabled={Boolean(busy) || !draft.displayName.trim() || !draft.mcpUrl.trim() ||
          (draft.authType === "api-key" && !apiKey.trim())}>{busy === "check" ? "正在测试…" : "测试连接"}</button>
        <button type="button" className="primary" disabled={Boolean(busy) || !selected.length}
          onClick={() => void save()}>{busy === "save" ? "正在保存…" : "确认保存"}</button>
      </div>
    </form>
  </dialog>;
}
