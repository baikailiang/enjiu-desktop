import { useEffect, useRef, useState } from "react";
import type { MaterialPick } from "../../packages/contracts";
import type { CollabApi } from "../../packages/contracts/collab";
import type { LocalTeamRun } from "../../packages/contracts/team";
import { sharedTeamResult, sharedTeamResultLimit } from "../../packages/contracts/team";
import { ReplyMarkdown } from "./reply-markdown";
import { InlineMessage, friendlyError } from "./feedback";
import { CollabFilePicker } from "./collab-files";

const live = new Set(["queued", "preparing", "running", "waiting", "cancelling"]);
const labels: Record<string, string> = {
  queued: "排队中", preparing: "准备中", running: "执行中", waiting: "等待中", cancelling: "正在停止",
  completed: "已完成", interrupted: "已中断", failed: "失败", cancelled: "已停止",
};

export function CollabTeam({ api, thread, project, openLink, openLibraryPicker }: {
  api: CollabApi; thread: string; project: string; openLink(url: string): void;
  openLibraryPicker(onPick: (files: MaterialPick[]) => void): void;
}) {
  const [open, setOpen] = useState(false);
  const [runs, setRuns] = useState<LocalTeamRun[]>([]);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<MaterialPick[]>([]);
  const [projectFiles, setProjectFiles] = useState<MaterialPick[]>([]);
  const [previous, setPrevious] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function reload() {
      try {
        const next = await api.localTeamRuns(thread);
        if (!disposed) setRuns(next);
      } catch {
        // Keep the last readable local state while an account change settles.
      } finally {
        if (!disposed) timer = setTimeout(() => void reload(), 1200);
      }
    }
    void reload();
    return () => { disposed = true; clearTimeout(timer); };
  }, [api, open, thread]);

  async function act(operation: () => Promise<unknown>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
      setRuns(await api.localTeamRuns(thread));
    } catch (cause) {
      setError(friendlyError(cause));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <details className="collab-local-team" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>本地团队执行</summary>
    {open && <>
      <p>成员在这台电脑上协作。可选取本轮可读的文件，结果经你确认后发布到共享会话。</p>
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
      <form className="collab-form" onSubmit={event => {
        event.preventDefault();
        if (!draft.trim()) return;
        void act(async () => {
          await api.startLocalTeam(thread, draft.trim(), crypto.randomUUID(), files.map(file => file.id), previous,
            projectFiles.map(file => file.id));
          setDraft("");
          setFiles([]);
          setProjectFiles([]);
          setPrevious(undefined);
        });
      }}>
        <textarea aria-label="本地团队任务" placeholder={previous ? "说明从哪里继续，或直接提交原任务" : "输入需要团队分工完成的任务"}
          rows={2} maxLength={8000} value={draft} onChange={event => setDraft(event.target.value)} />
        {files.length > 0 && <ul>{files.map(file => <li key={file.id}>{file.name} <button type="button" disabled={busy}
          aria-label={"移除 " + file.name} onClick={() => setFiles(current => current.filter(item => item.id !== file.id))}>移除</button></li>)}</ul>}
        <CollabFilePicker api={api} project={project} selected={projectFiles} onChange={setProjectFiles} disabled={busy} />
        <div className="collab-inline">
          <button type="button" disabled={busy} onClick={() => void act(async () => {
            const picked = await api.pickLocalTeamFiles();
            setFiles(current => [...current, ...picked].slice(0, 20));
          })}>授权本地文件</button>
          <button type="button" disabled={busy}
            onClick={() => openLibraryPicker((picked) => setFiles(current => [...current, ...picked].slice(0, 20)))}>
            从资料库选择
          </button>
          <button type="submit" className="collab-primary" disabled={busy || !draft.trim()}>{previous ? "继续团队任务" : "启动团队"}</button>
          {previous && <button type="button" disabled={busy} onClick={() => { setPrevious(undefined); setDraft(""); }}>改为新任务</button>}
        </div>
      </form>
      {runs.map(run => {
        const preview = run.status === "completed" ? sharedTeamResult(run.result) : { text: run.result, truncated: false };
        return <article key={run.id} className="collab-turn">
        <header className="collab-section-header"><strong>{run.prompt}</strong><span>{labels[run.status] ?? run.status}</span></header>
        {run.progress.length > 0 && <ul className="collab-progress">{run.progress.map(item => <li key={item.key}>{item.text}</li>)}</ul>}
        {preview.text && <ReplyMarkdown text={preview.text} openLink={openLink} />}
        {preview.truncated && <details><summary>预览展示前 {sharedTeamResultLimit.toLocaleString("zh-CN")} 个字符，查看完整本地结果</summary>
          <ReplyMarkdown text={run.result} openLink={openLink} /></details>}
        <div className="collab-inline">
          {live.has(run.status) && <button type="button" disabled={busy || run.status === "cancelling"}
            onClick={() => void act(() => api.stopLocalTeam(thread, run.id))}>停止</button>}
          {["interrupted", "failed", "cancelled"].includes(run.status) && <button type="button" disabled={busy}
            onClick={() => { setDraft(run.prompt); setPrevious(run.id); }}>继续</button>}
          {run.status === "completed" && run.result.trim() && (run.publishedId !== null ? <span>已发布到共享会话</span>
            : <button type="button" className="collab-primary" disabled={busy}
              onClick={() => void act(() => api.publishLocalTeam(thread, run.id))}>发布预览结果到共享会话</button>)}
        </div>
        </article>;
      })}
    </>}
  </details>;
}
