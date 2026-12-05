import { useEffect, useRef, useState } from "react";
import type { CollabApi, CollabRepository, CollabRepoJob, CollabRepoJobInput, CollabRole } from "../../packages/contracts/collab";
import { EmptyState, InlineMessage, friendlyError } from "./feedback";

const statuses: Record<CollabRepoJob["status"], string> = {
  queued: "排队中", running: "隔离执行中", ready: "diff 可审阅", no_changes: "没有改动", failed: "失败",
  cancelled: "已取消", publishing: "正在创建草稿 PR", published: "已创建草稿 PR",
};
const testLabels = { passed: "通过", failed: "失败", timeout: "超时", skipped: "未运行" };

export function CollabRepo({ api, project, thread, role, openLink }: {
  api: CollabApi; project: string; thread: string; role: CollabRole; openLink(url: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [binding, setBinding] = useState<CollabRepository>();
  const [repository, setRepository] = useState(""), [branch, setBranch] = useState("");
  const [instruction, setInstruction] = useState(""), [paths, setPaths] = useState("");
  const [profile, setProfile] = useState<CollabRepoJobInput["test_profile"]>("none");
  const [jobs, setJobs] = useState<CollabRepoJob[]>([]);
  const [selected, setSelected] = useState<CollabRepoJob>();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState(""), [pollError, setPollError] = useState(""), [busy, setBusy] = useState(false);
  const active = useRef(false), submission = useRef<{ key: string; id: string } | undefined>(undefined);
  const writable = role === "admin" || role === "editor";

  useEffect(() => {
    if (!open) { setSelected(undefined); setConfirm(false); return; }
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      const [config, list] = await Promise.allSettled([api.getRepository(project), api.listRepoJobs(thread)]);
      if (!live) return;
      setBinding(config.status === "fulfilled" ? config.value : undefined);
      const rows = list.status === "fulfilled" ? list.value.items : [];
      setJobs(rows);
      setSelected(current => current && rows.some(item => item.id === current.id) ? current : undefined);
      const error = config.status === "rejected" ? config.reason : list.status === "rejected" ? list.reason : undefined;
      setPollError(error ? friendlyError(error) : "");
      timer = setTimeout(() => void load(), 5000);
    }
    void load();
    return () => { live = false; clearTimeout(timer); };
  }, [api, open, project, thread]);

  async function act(operation: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    try { await operation(); }
    catch (cause) { setError(friendlyError(cause)); }
    finally { active.current = false; setBusy(false); }
  }

  function update(job: CollabRepoJob) {
    setJobs(current => [job, ...current.filter(item => item.id !== job.id)]);
  }

  return <details className="collab-local-team" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>仓库任务</summary>
    {open && <>
      {pollError && <InlineMessage tone="error">{pollError}</InlineMessage>}
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
      {binding && (binding.repository ? <p>项目仓库 {binding.repository} · {binding.branch}</p>
        : <EmptyState>此项目尚未绑定 GitHub 仓库。</EmptyState>)}
      {role === "admin" && <details>
        <summary>绑定或更换项目仓库</summary>
        <form className="collab-form" onSubmit={event => {
          event.preventDefault();
          void act(async () => {
            setBinding(await api.bindRepository(project, repository, branch));
            setPollError("");
          });
        }}>
          <label>GitHub 仓库<input placeholder={binding?.repository || "owner/repo"} value={repository}
            onChange={event => setRepository(event.target.value)} maxLength={180} required /></label>
          <label>目标分支<input placeholder={binding?.branch || "留空使用仓库默认分支"} value={branch}
            onChange={event => setBranch(event.target.value)} maxLength={150} /></label>
          <button type="submit" disabled={busy || !repository.trim()}>保存仓库</button>
        </form>
      </details>}
      {writable && binding?.repository && (binding.enabled ? <form className="collab-form" onSubmit={event => {
        event.preventDefault();
        const selectedPaths = paths.split(/\r?\n/).map(path => path.trim()).filter(Boolean);
        const key = JSON.stringify([binding.repository, binding.branch, instruction, selectedPaths, profile]);
        if (submission.current?.key !== key) submission.current = { key, id: crypto.randomUUID() };
        const requestId = submission.current.id;
        void act(async () => {
          update(await api.startRepoJob(thread, { client_request_id: requestId, instruction: instruction.trim(), paths: selectedPaths, test_profile: profile }));
          submission.current = undefined;
          setInstruction("");
        });
      }}>
        <label>改动要求<textarea value={instruction} rows={2} maxLength={4000} onChange={event => setInstruction(event.target.value)} required /></label>
        <label>允许改动的路径，每行一个，最多八个<textarea value={paths} rows={3} maxLength={1928}
          onChange={event => setPaths(event.target.value)} placeholder="src/module.py" required /></label>
        <label>测试方式<select value={profile} onChange={event => setProfile(event.target.value as CollabRepoJobInput["test_profile"])}>
          <option value="none">仅生成 diff</option><option value="python-unittest">Python unittest</option>
        </select></label>
        <button type="submit" className="collab-primary" disabled={busy || !instruction.trim() || !paths.trim()}>启动隔离任务</button>
      </form> : <p>管理员尚未配置仓库执行器和模型。</p>)}
      {jobs.map(job => <article className="collab-turn" key={job.id}>
        <header><strong>{job.instruction}</strong><span>{statuses[job.status]}</span></header>
        {job.error && <InlineMessage tone="error">{job.error}</InlineMessage>}
        <div className="collab-inline">
          <button type="button" disabled={busy || !job.patch_digest} onClick={() => void act(async () => {
            setConfirm(false); setSelected(await api.getRepoJob(thread, job.id));
          })}>查看交付</button>
          {job.can_cancel && <button type="button" disabled={busy} onClick={() => void act(async () => {
            await api.cancelRepoJob(thread, job.id);
            update(await api.getRepoJob(thread, job.id));
          })}>取消仓库任务</button>}
          {job.pr_url && <button type="button" onClick={() => openLink(job.pr_url!)}>打开草稿 PR</button>}
        </div>
      </article>)}
      {selected && <section className="collab-file-preview" aria-label="仓库交付">
        <header className="collab-section-header"><strong>{selected.repository} · {selected.branch}</strong>
          <button type="button" onClick={() => { setSelected(undefined); setConfirm(false); }}>关闭交付</button></header>
        <p>基准提交 {selected.base_sha}</p>
        {!!selected.changed_paths?.length && <details>
          <summary>变更文件（{selected.changed_paths.length}）</summary>
          <ul>{selected.changed_paths.map(path => <li key={path}>{path}</li>)}</ul>
        </details>}
        {selected.test_status && <p>测试 {testLabels[selected.test_status]}</p>}
        {selected.test_output && <details><summary>测试输出</summary><pre>{selected.test_output}</pre></details>}
        {selected.patch && <pre>{selected.patch}</pre>}
        <div className="collab-inline">
          {selected.patch && <button type="button" disabled={busy} onClick={() => void act(async () => {
            await api.downloadRepoPatch(thread, selected.id);
          })}>下载 patch</button>}
          {selected.can_publish && !confirm && <button type="button" disabled={busy} onClick={() => setConfirm(true)}>创建草稿 PR</button>}
          {selected.pr_url && <button type="button" onClick={() => openLink(selected.pr_url!)}>打开草稿 PR</button>}
        </div>
        {confirm && selected.patch_digest && <InlineMessage tone="warning">
          将这份 diff 发布到 {selected.repository} 的独立分支，目标分支为 {selected.branch}。
          <div className="collab-inline">
            <button type="button" disabled={busy} onClick={() => void act(async () => {
              const result = await api.publishRepoJob(thread, selected.id, selected.patch_digest!);
              update(result); setSelected(result); setConfirm(false);
            })}>确认创建草稿 PR</button>
            <button type="button" disabled={busy} onClick={() => setConfirm(false)}>取消</button>
          </div>
        </InlineMessage>}
      </section>}
    </>}
  </details>;
}
