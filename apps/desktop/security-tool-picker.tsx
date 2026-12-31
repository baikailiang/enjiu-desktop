import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { securityToolGroups, type SecurityToolOption } from "../../packages/contracts/security";
import { EmptyState, InlineMessage } from "./feedback";
import { MaskIcon } from "./mask-icon";
import "./security-tool-picker.css";

export function SecurityToolDialog({ title, close, children }: {
  title: string; close: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-security-focus]")?.focus();
    return () => { if (dialog.open) dialog.close(); };
  }, []);
  return <dialog ref={ref} className="security-tool-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}>
    <h2 id={titleId}>{title}</h2>
    {children}
  </dialog>;
}

export function SecurityToolInfo({ tool, id }: { tool?: SecurityToolOption; id: string }) {
  return <span className="security-tool-info">
    <strong>{tool?.connectorName ? tool.connectorName + " / " + tool.name : tool?.name ?? "旧工具规则"}</strong>
    <code>{id}</code>
    <small>{tool?.description ?? "当前工具目录中没有此标识"}</small>
  </span>;
}

export function SecurityToolPicker({ options, blocked, seed, locked, close, submit, error }: {
  options: SecurityToolOption[]; blocked: Set<string>; seed?: string; locked: boolean; close: () => void;
  submit: (ids: string[]) => void; error?: string;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(() => new Set(seed ? [seed] : []));
  const byId = new Map(options.map(option => [option.id, option]));
  const picked = [...selected].flatMap(id => {
    const tool = byId.get(id);
    return tool && !blocked.has(id) ? [tool] : [];
  });
  const groups = useMemo(() => {
    const tokens = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return securityToolGroups.map(group => {
      const matches = options.filter(option => option.group === group && tokens.every(token =>
        [option.name, option.id, option.description, option.connectorName, ...(option.aliases ?? [])]
          .some(text => text?.toLowerCase().includes(token))));
      const lists = new Map<string, SecurityToolOption[]>();
      for (const option of matches) {
        const label = option.connector?.connectorSlug ?? "";
        const tools = lists.get(label) ?? [];
        tools.push(option);
        lists.set(label, tools);
      }
      return { group, lists };
    }).filter(item => item.lists.size);
  }, [options, query]);

  return <SecurityToolDialog title={locked ? "浏览工具" : "添加禁止工具"} close={close}>
    <label className="lib-search security-tool-search">
      <MaskIcon icon="composer/picker-search" />
      <input data-security-focus aria-label="搜索工具" placeholder="搜索名称、用途或工具标识"
        value={query} onChange={event => setQuery(event.currentTarget.value)} />
    </label>
    {error && <InlineMessage tone="error">{error}</InlineMessage>}
    <div className="security-tool-options">
      {!groups.length && <EmptyState compact>没有匹配的工具</EmptyState>}
      {groups.map(({ group, lists }) => <section key={group} aria-label={group}>
        <h3>{group}</h3>
        {[...lists].map(([slug, tools]) => <div key={slug}>
          {slug && <h4>{tools[0].connectorName} <code>{slug}</code></h4>}
          {tools.map(tool => <label className="security-tool-choice" key={tool.id}>
            <input type="checkbox" aria-label={tool.connectorName ? tool.connectorName + " / " + tool.name : tool.name}
              checked={blocked.has(tool.id) || selected.has(tool.id)} disabled={locked || blocked.has(tool.id)}
              onChange={event => {
                const checked = event.currentTarget.checked;
                setSelected(previous => {
                  const next = new Set(previous);
                  if (checked) next.add(tool.id); else next.delete(tool.id);
                  return next;
                });
              }} />
            <SecurityToolInfo tool={tool} id={tool.id} />
            {blocked.has(tool.id) && <small className="security-tool-status">已禁止</small>}
          </label>)}
        </div>)}
      </section>)}
    </div>
    {!locked && <section className="security-tool-summary" aria-label="本次添加">
      <strong>本次添加 {picked.length} 项</strong>
      {!!picked.length && <ul>{picked.map(tool => <li key={tool.id}>
        {tool.connectorName ? tool.connectorName + " / " : ""}{tool.name} <code>{tool.id}</code>
      </li>)}</ul>}
    </section>}
    <footer className="security-tool-actions">
      <button type="button" onClick={close}>{locked ? "关闭" : "取消"}</button>
      {!locked && <button type="button" className="primary" disabled={!picked.length}
        onClick={() => submit(picked.map(tool => tool.id))}>确认添加</button>}
    </footer>
  </SecurityToolDialog>;
}

export function AdvancedSecurityTools({ ids, options, close, submit }: {
  ids: string[]; options: SecurityToolOption[]; close: () => void; submit: (ids: string[]) => void;
}) {
  const [raw, setRaw] = useState(() => ids.join("\n"));
  const existing = new Set(ids);
  const known = useMemo(() => new Map(options.map(option => [option.id, option])), [options]);
  const entries = [...new Set(raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean))];
  const unknown = entries.filter(id => !known.has(id) && !existing.has(id));
  return <SecurityToolDialog title="高级编辑禁止工具" close={close}>
    <label className="security-tool-advanced-label">工具标识
      <textarea data-security-focus className="security-rule-field" rows={5}
        placeholder={"read_excel\nconnector:example/list_items"} value={raw} onChange={event => setRaw(event.currentTarget.value)} />
    </label>
    <p>每行一个标识。连接器使用选择器显示的完整标识。</p>
    <section className="security-tool-options" aria-label="标识匹配预览">
      {entries.length ? <ul className="security-tool-validation">{entries.map(id => <li key={id}>
        <code>{id}</code>
        <span>{known.get(id)?.name ?? (existing.has(id) ? "保留旧规则" : "未知标识")}</span>
      </li>)}</ul> : <p>保存后将清空禁止工具规则。</p>}
    </section>
    {!!unknown.length && <InlineMessage tone="error">请修改或删除未知标识后再保存。</InlineMessage>}
    <footer className="security-tool-actions">
      <button type="button" onClick={close}>取消</button>
      <button type="button" className="primary" disabled={!!unknown.length} onClick={() => submit(entries)}>保存工具规则</button>
    </footer>
  </SecurityToolDialog>;
}
