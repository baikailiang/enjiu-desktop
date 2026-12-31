import { useEffect, useState } from "react";
import type { LearnedMemoryState } from "../../packages/contracts";
import type { Project } from "../../packages/contracts/projects";
import { ConfirmDialog, SettingsRow } from "./settings-ui";
import { SecuritySelect } from "./security-select";
import { ReplyMarkdown } from "./reply-markdown";

const statusLabels: Record<LearnedMemoryState["status"], string> = {
  off: "自动记忆已关闭",
  starting: "记忆服务正在启动",
  ready: "记忆服务已就绪",
  unavailable: "自动记忆暂不可用",
  model: "自动记忆需要配置兼容 OpenAI Chat Completions 的模型",
};
const PAGE_SIZE = 10;

// 与主菜单「分组」标题同款的下拉图标（workspace-navigation.tsx 的 Chevron）。
function Chevron() {
  return <svg className="workspace-chevron" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <path d="m6 4 4 4-4 4" />
  </svg>;
}

export function LearnedMemoryView({ projects, enabled, switching, onToggle, account }: {
  projects: Project[];
  enabled: boolean;
  switching: boolean;
  onToggle: (enabled: boolean) => void;
  account: string;
}) {
  const api = window.desk;
  const [projectId, setProjectId] = useState("");
  const [page, setPage] = useState(0);
  const [state, setState] = useState<LearnedMemoryState>();
  const [edit, setEdit] = useState<{ id: string; value: string }>();
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [clearConfirmation, setClearConfirmation] = useState(false);
  const scope = projects.some(project => project.id === projectId) ? projectId : undefined;
  const total = state?.total ?? state?.items.length ?? 0;
  const pageSize = state?.pageSize ?? PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(page, totalPages - 1);

  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout>;
    setError("");
    const load = () => {
      void api.learnedMemory(scope, page).then(next => {
        if (cancelled) return;
        if (next.status === "ready" && next.total !== undefined) {
          const size = next.pageSize || PAGE_SIZE;
          const lastPage = Math.max(0, Math.ceil(next.total / size) - 1);
          if (page > lastPage) {
            setState(next);
            setPage(lastPage);
            return;
          }
        }
        setState(next);
        if (next.status === "starting") retry = setTimeout(load, 3000);
      }).catch(() => {
        if (!cancelled) setError("暂时无法读取自动记忆，可以刷新重试。");
      });
    };
    load();
    return () => { cancelled = true; clearTimeout(retry); };
  }, [api, scope, account, enabled, refresh, page]);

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
      <div className="memory-settings-card">
        <SettingsRow
          title="启用自动记忆"
          description="关闭后暂停自动记录和召回，已保存的记忆会保留。"
          control={<label className="settings-switch">
            <input type="checkbox" checked={enabled} disabled={switching}
              onChange={event => { setPage(0); setEdit(undefined); onToggle(event.target.checked); }} />
            <span>{enabled ? "已启用" : "未启用"}</span>
          </label>}
        />
        <SettingsRow
          title="查看范围"
          description="按个人或项目查看自动整理的记忆。"
          control={<SecuritySelect
            className="memory-scope-select"
            label="记忆范围"
            value={scope ?? ""}
            disabled={busy}
            options={[
              { value: "", label: "个人记忆" },
              ...projects.map(project => ({ value: project.id, label: project.name })),
            ]}
            onChange={(next) => { setProjectId(next); setPage(0); setEdit(undefined); setState(undefined); }}
          />}
        />
        <SettingsRow
          title="运行状态"
          description={state ? statusLabels[state.status] : "正在读取"}
        />
      </div>
      {state?.status === "ready" && (
        <>
          <div className="memory-subhead">
            <span>已整理的记忆</span>
            <em>{total} 条</em>
          </div>
          {state.items.length ? <div className="memory-list">
            {state.items.map(item => (
              <div className={"memory-row" + (edit?.id === item.id ? " editing" : "")} key={item.id}>
                <div>
                  {edit?.id === item.id
                    ? <textarea aria-label="记忆内容" value={edit.value} maxLength={8192}
                        onChange={event => setEdit({ id: item.id, value: event.target.value })} />
                    : <b>{item.text}</b>}
                  <small>
                    <span className="memory-date">{item.createdAt}</span>
                    <span className="memory-tag">{item.source}</span>
                  </small>
                </div>
                <div className="memory-row-actions">
                  {edit?.id === item.id ? (
                    <>
                      <button type="button" className="quiet" disabled={busy || !edit.value.trim()}
                        onClick={() => void change(() => api.editLearnedMemory(scope, item.id, edit.value))}>保存</button>
                      <button type="button" className="quiet" disabled={busy} onClick={() => setEdit(undefined)}>取消</button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="quiet" disabled={busy} onClick={() => setEdit({ id: item.id, value: item.text })}>编辑</button>
                      <button type="button" className="quiet" disabled={busy}
                        onClick={() => void change(() => api.removeLearnedMemory(scope, item.id))}>停用</button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div> : <div className="memory-empty-card">这个范围还没有整理出的记忆。完成几轮对话后，这里会自动出现可复用的偏好和经验。</div>}
          {totalPages > 1 && (
            <div className="memory-pagination" aria-label="已整理的记忆分页">
              <span className="memory-page-info">第 {currentPage + 1} / {totalPages} 页</span>
              <button type="button" className="settings-action-btn" disabled={busy || currentPage === 0}
                onClick={() => { setEdit(undefined); setPage(Math.max(0, currentPage - 1)); }}>上一页</button>
              <button type="button" className="settings-action-btn" disabled={busy || currentPage + 1 >= totalPages}
                onClick={() => { setEdit(undefined); setPage(currentPage + 1); }}>下一页</button>
            </div>
          )}
          {state.persona && (
            <details className="memory-details">
              <summary>长期画像<Chevron /></summary>
              <div className="memory-markdown">
                <ReplyMarkdown text={state.persona} openLink={url => { void api.openReplyLink(url).catch(() => undefined); }} />
              </div>
            </details>
          )}
          {!!state.scenes?.length && (
            <details className="memory-details memory-scenes">
              <summary>已整理的场景<Chevron /></summary>
              <ul>{state.scenes.map(scene => <li key={scene.path}>{scene.summary || scene.path}</li>)}</ul>
            </details>
          )}
        </>
      )}
      {error && <p role="alert" className="settings-note">{error}</p>}
      <div className="memory-actions">
        <span />
        <button type="button" className="quiet" disabled={busy}
          onClick={() => setClearConfirmation(true)}>清空自动记忆</button>
      </div>
      {clearConfirmation && <ConfirmDialog
        title="清空自动记忆？"
        description="将清空当前账号自动整理的记忆，手动偏好和任务历史会保留。"
        busy={busy}
        onCancel={() => setClearConfirmation(false)}
        onConfirm={() => void change(() => api.clearLearnedMemory())}
      />}
    </div>
  );
}
