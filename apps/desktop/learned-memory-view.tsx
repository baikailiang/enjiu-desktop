import { useEffect, useRef, useState } from "react";
import type { LearnedMemoryState, MemoryEntry } from "../../packages/contracts";
import type { Project } from "../../packages/contracts/projects";
import { SettingsRow } from "./settings-ui";

const statusLabels: Record<LearnedMemoryState["status"], string> = {
  off: "自动记忆已关闭",
  starting: "记忆服务正在启动",
  ready: "记忆服务已就绪",
  unavailable: "自动记忆暂不可用",
  model: "自动记忆需要配置兼容 OpenAI Chat Completions 的模型",
};

export function LearnedMemoryView({ projects, enabled, switching, onToggle, account }: {
  projects: Project[];
  enabled: boolean;
  switching: boolean;
  onToggle: (enabled: boolean) => void;
  account: string;
}) {
  const api = window.desk;
  const [projectId, setProjectId] = useState("");
  const [state, setState] = useState<LearnedMemoryState>();
  const [sources, setSources] = useState<MemoryEntry[]>();
  const [edit, setEdit] = useState<{ id: string; value: string }>();
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [clearConfirmation, setClearConfirmation] = useState(false);
  const scope = projects.some(project => project.id === projectId) ? projectId : undefined;
  const activeScope = useRef("");
  const sourceScope = JSON.stringify([account, scope, enabled]);
  activeScope.current = sourceScope;

  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout>;
    setState(undefined);
    setSources(undefined);
    setEdit(undefined);
    setError("");
    const load = () => {
      void api.learnedMemory(scope).then(next => {
        if (cancelled) return;
        setState(next);
        if (next.status === "starting") retry = setTimeout(load, 3000);
      }).catch(() => {
        if (!cancelled) setError("暂时无法读取自动记忆，可以刷新重试。");
      });
    };
    load();
    return () => { cancelled = true; clearTimeout(retry); };
  }, [api, scope, enabled, account, refresh]);

  async function change(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await operation();
      setRefresh(value => value + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "未能完成记忆操作。");
    } finally {
      setBusy(false);
      setClearConfirmation(false);
    }
  }

  return (
    <div className="memory-part">
      <div className="memory-part-head">
        <span>自动整理</span>
        <button type="button" className="quiet memory-part-action" disabled={busy}
          onClick={() => setRefresh(value => value + 1)}>刷新</button>
      </div>
      <p className="memory-part-desc">从已完成的对话中整理个人偏好和项目经验。原文和记忆保存在本机。</p>
      <SettingsRow
        title="启用自动记忆"
        description="关闭后暂停自动记录和召回，已保存的记忆会保留。"
        control={<label className="settings-switch">
          <input type="checkbox" checked={enabled} disabled={switching}
            onChange={event => onToggle(event.target.checked)} />
          <span>{enabled ? "已启用" : "未启用"}</span>
        </label>}
      />
      <SettingsRow
        title="查看范围"
        description="按个人或项目查看自动整理的记忆。"
        control={<select className="memory-scope-select" aria-label="记忆范围" value={scope ?? ""}
          disabled={busy} onChange={event => setProjectId(event.target.value)}>
          <option value="">个人记忆</option>
          {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>}
      />
      <SettingsRow
        title="运行状态"
        description={state ? statusLabels[state.status] : "正在读取"}
      />
      {state?.status === "ready" && (
        <>
          <div className="memory-subhead">
            <span>已整理的记忆</span>
            <em>{state.items.length} 条</em>
          </div>
          {state.items.length ? <div className="memory-list">
            {state.items.map(item => (
              <div className="memory-row" key={item.id}>
                <div>
                  {edit?.id === item.id
                    ? <textarea aria-label="记忆内容" value={edit.value} maxLength={8192}
                        onChange={event => setEdit({ id: item.id, value: event.target.value })} />
                    : <b>{item.text}</b>}
                  <small>{item.createdAt} · {item.source}</small>
                </div>
                <div className="memory-row-actions">
                  {edit?.id === item.id ? (
                    <button type="button" className="quiet" disabled={busy || !edit.value.trim()}
                      onClick={() => void change(() => api.editLearnedMemory(scope, item.id, edit.value))}>保存</button>
                  ) : (
                    <button type="button" className="quiet" disabled={busy} onClick={() => setEdit({ id: item.id, value: item.text })}>编辑</button>
                  )}
                  <button type="button" className="quiet" disabled={busy}
                    onClick={() => void change(() => api.removeLearnedMemory(scope, item.id))}>停用</button>
                </div>
              </div>
            ))}
          </div> : <p className="memory-empty">这个范围还没有抽取出的记忆。</p>}
          {state.summariesPaused && <p className="settings-note">这个范围的旧场景和画像已暂停使用，避免重新引用你更正过的内容。</p>}
          {state.persona && (
            <details className="memory-details"><summary>长期画像</summary><p>{state.persona}</p></details>
          )}
          {!!state.scenes?.length && (
            <details className="memory-details"><summary>已整理的场景</summary>
              <ul>{state.scenes.map(scene => <li key={scene.path}>{scene.summary || scene.path}</li>)}</ul>
            </details>
          )}
          {sources && (sources.length ? <div className="memory-list">
            {sources.map(source => <div className="memory-row" key={source.id}>
              <div><b>{source.text}</b><small>{source.createdAt} · {source.source}</small></div>
            </div>)}
          </div> : <p className="memory-empty">这个范围没有原始对话。</p>)}
        </>
      )}
      {error && <p role="alert" className="settings-note">{error}</p>}
      <div className="memory-actions">
        {state?.status === "ready" ? <button type="button" className="quiet memory-source" disabled={busy} onClick={() => {
          if (sources) setSources(undefined);
          else void api.learnedMemorySources(scope).then(next => {
            if (activeScope.current === sourceScope) setSources(next);
          }).catch(() => {
            if (activeScope.current === sourceScope) setError("暂时无法读取记忆来源。");
          });
        }}>{sources ? "收起原始对话" : "查看最近原始对话"}</button> : <span />}
        {clearConfirmation ? (
          <div className="memory-confirm">
            <span>清空当前账号的自动记忆？手动偏好和任务历史会保留。</span>
            <button type="button" className="quiet" disabled={busy} onClick={() => setClearConfirmation(false)}>取消</button>
            <button type="button" className="quiet memory-danger" disabled={busy}
              onClick={() => void change(() => api.clearLearnedMemory())}>确认清空</button>
          </div>
        ) : (
          <button type="button" className="quiet" disabled={busy}
            onClick={() => setClearConfirmation(true)}>清空自动记忆</button>
        )}
      </div>
    </div>
  );
}
