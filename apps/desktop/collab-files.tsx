import { useEffect, useMemo, useRef, useState } from "react";
import FileViewer, { setDefaultFullAssetBaseUrl } from "@file-viewer/react-full";
import type { MaterialPick } from "../../packages/contracts";
import type { CollabApi, CollabProjectDetails, CollabProjectFile, CollabProjectFiles } from "../../packages/contracts/collab";
import type { LibraryFileBytes } from "../../packages/contracts/library";
import { EmptyState, InlineMessage, friendlyError } from "./feedback";

setDefaultFullAssetBaseUrl("./file-viewer/");

function sizeLabel(size: number) {
  if (size < 1024) return size + " B";
  if (size < 1024 * 1024) return Math.ceil(size / 1024) + " KB";
  return (size / (1024 * 1024)).toFixed(1) + " MB";
}

export function CollabFilePicker({ api, project, selected, onChange, disabled }: {
  api: CollabApi; project: string; selected: MaterialPick[]; onChange(files: MaterialPick[]): void; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState("");
  const [items, setItems] = useState<CollabProjectFiles>();
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setItems(undefined);
    setError("");
    const timer = setTimeout(() => void api.listProjectFiles(project, query, offset).then(result => {
      if (active) setItems(result);
    }).catch(cause => { if (active) setError(friendlyError(cause)); }), 160);
    return () => { active = false; clearTimeout(timer); };
  }, [api, open, project, query, offset]);
  const readable = items?.items.filter(file => file.size <= 8 * 1024 * 1024 && /\.(txt|md|csv|docx|xlsx|pdf)$/i.test(file.name));
  return <details className="collab-file-picker" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>添加项目文件{selected.length ? `（${selected.length}）` : ""}</summary>
    {selected.length > 0 && <div className="collab-inline">{selected.map(file => <button key={file.id} type="button"
      aria-label={"移除项目文件 " + file.name} disabled={disabled} onClick={() => onChange(selected.filter(item => item.id !== file.id))}>{file.name} ×</button>)}</div>}
    {open && <>
      <input aria-label="搜索可引用的项目文件" type="search" value={query} maxLength={180}
        onChange={event => { setQuery(event.target.value); setOffset(0); }}
        onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
      {!items && !error && <span role="status">正在加载项目文件…</span>}
      {readable?.length === 0 && <EmptyState>没有可引用的文件。支持 8 MB 以内的文本、Word、Excel 和 PDF。</EmptyState>}
      <div className="collab-file-options">{readable?.map(file => {
        const checked = selected.some(item => item.id === file.id);
        return <label key={file.id}><input type="checkbox" checked={checked} disabled={disabled || !checked && selected.length >= 8}
          onChange={() => onChange(checked ? selected.filter(item => item.id !== file.id) : [...selected, file])} />{file.name}</label>;
      })}</div>
      {(offset > 0 || items?.next_offset != null) && <div className="collab-inline">
        <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>上一页</button>
        <button type="button" disabled={items?.next_offset == null} onClick={() => setOffset(items!.next_offset!)}>下一页</button>
      </div>}
    </>}
  </details>;
}

function FilePreview({ preview }: { preview: LibraryFileBytes }) {
  const buffer = useMemo(() => {
    const view = preview.buffer instanceof Uint8Array ? preview.buffer : new Uint8Array(preview.buffer);
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
  }, [preview]);
  return <div className="collab-file-viewer">
    <FileViewer
      buffer={buffer}
      filename={preview.name}
      options={{ theme: "light", locale: "zh-CN", toolbar: { position: "bottom-right" } }}
      style={{ width: "100%", height: "100%" }}
    />
  </div>;
}

export function CollabFiles({ api, project, onRevoked, onOpenThread }: {
  api: CollabApi; project: CollabProjectDetails; onRevoked(): void; onOpenThread(id: string): void;
}) {
  const [list, setList] = useState<CollabProjectFiles>();
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [actionError, setActionError] = useState("");
  const [pick, setPick] = useState<MaterialPick>();
  const [sent, setSent] = useState(0);
  const [busy, setBusy] = useState<"choose" | "upload" | "preview" | "download" | "remove">();
  const [selected, setSelected] = useState<{ file: CollabProjectFile; preview: LibraryFileBytes }>();
  const [removing, setRemoving] = useState<CollabProjectFile>();
  const active = useRef(false), revoked = useRef(onRevoked), uploadId = useRef("");
  revoked.current = onRevoked;

  useEffect(() => api.onProjectFileProgress(update => {
    if (update.id === uploadId.current) setSent(update.sent);
  }), [api]);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    setLoading(true);
    setListError("");
    async function refresh() {
      try {
        const value = await api.listProjectFiles(project.id, query.trim(), offset);
        if (disposed) return;
        if (offset > 0 && !value.items.length) setOffset(Math.max(0, offset - 50));
        setList(value);
        setListError("");
      } catch (error) {
        if (disposed) return;
        const message = friendlyError(error);
        setList(undefined);
        setSelected(undefined);
        setListError(message);
        if (message.includes("协作项目不存在或无权访问")) revoked.current();
      } finally {
        if (!disposed) {
          setLoading(false);
          timer = setTimeout(() => void refresh(), 5000);
        }
      }
    }
    timer = setTimeout(() => void refresh(), query ? 180 : 0);
    return () => { disposed = true; clearTimeout(timer); };
  }, [api, offset, project.id, query, revision]);

  async function act(kind: NonNullable<typeof busy>, operation: () => Promise<unknown>) {
    if (active.current) return;
    active.current = true;
    setBusy(kind);
    setActionError("");
    try {
      await operation();
    } catch (error) {
      const message = friendlyError(error);
      if (message.includes("协作项目不存在或无权访问")) revoked.current();
      setActionError(message);
    } finally {
      active.current = false;
      setBusy(undefined);
    }
  }

  const role = list?.role ?? project.role;
  const writable = role === "editor" || role === "admin";
  const date = (value: string) => new Date(value).toLocaleString("zh-CN");

  return <section className="collab-files" aria-label="项目文件">
    <div className="collab-files-tools">
      <input aria-label="搜索项目文件" placeholder="按文件名搜索" type="search" maxLength={180} value={query}
        onChange={event => { setOffset(0); setQuery(event.target.value); }} />
      <button type="button" onClick={() => setRevision(value => value + 1)}>刷新文件</button>
      {writable && <button type="button" disabled={Boolean(busy)} onClick={() => void act("choose", async () => {
        const chosen = await api.pickProjectFile(project.id);
        if (chosen) { setPick(chosen); setSent(0); }
      })}>选择上传文件</button>}
    </div>
    {writable && pick && <div className="collab-file-upload">
      <span><strong>{pick.name}</strong> · {sizeLabel(pick.size)}</span>
      {busy === "upload" ? <>
        <progress aria-label="文件上传进度" max={Math.max(1, pick.size)} value={sent} />
        <span role="status">{sent >= pick.size ? "正在保存到项目…" : "正在上传…"}</span>
      </> : <div className="collab-inline">
        <button type="button" className="collab-primary" disabled={Boolean(busy)} onClick={() => void act("upload", async () => {
          uploadId.current = pick.id;
          setSent(0);
          try {
            await api.uploadProjectFile(project.id, pick.id);
            setPick(undefined);
            setQuery("");
            setOffset(0);
            setRevision(value => value + 1);
          } finally { uploadId.current = ""; }
        })}>{actionError ? "重试上传" : "上传到项目"}</button>
        <button type="button" disabled={Boolean(busy)} onClick={() => { setPick(undefined); setActionError(""); }}>取消</button>
      </div>}
    </div>}
    {listError && <InlineMessage tone="error">{listError}</InlineMessage>}
    {actionError && <InlineMessage tone="error">{actionError}</InlineMessage>}
    {loading && !list ? <EmptyState>正在加载项目文件…</EmptyState> : !list?.items.length && !listError
      ? <EmptyState>{query.trim() ? "找不到匹配的文件。" : "暂无项目文件。"}</EmptyState> : null}
    {!!list?.items.length && <ul className="collab-file-list">
      {list.items.map(item => <li key={item.id}>
        <div className="collab-file-description">
          <strong>{item.name}</strong>
          <span>{sizeLabel(item.size)} · {project.members.find(member => member.id === item.uploader_id)?.username ?? "项目成员"}
            {" · "}{date(item.created_at)}{item.source_artifact_id !== null && " · 任务归档"}</span>
        </div>
        <div className="collab-inline">
          {item.source_thread_id && <button type="button" onClick={() => onOpenThread(item.source_thread_id!)}>查看源任务</button>}
          <button type="button" disabled={Boolean(busy)} aria-label={"预览 " + item.name} onClick={() => void act("preview", async () => {
            setSelected(undefined);
            const preview = await api.previewProjectFile(project.id, item.id, item.name);
            setSelected({ file: item, preview });
          })}>预览</button>
          <button type="button" disabled={Boolean(busy)} aria-label={"下载 " + item.name}
            onClick={() => void act("download", () => api.downloadProjectFile(project.id, item.id, item.name))}>下载</button>
          {item.can_remove && <button type="button" disabled={Boolean(busy)} aria-label={"移除 " + item.name}
            onClick={() => setRemoving(item)}>移除</button>}
        </div>
      </li>)}
    </ul>}
    {(offset > 0 || list?.next_offset != null) && <nav className="collab-inline" aria-label="项目文件分页">
      <button type="button" disabled={loading || offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>上一页</button>
      <button type="button" disabled={loading || list?.next_offset == null} onClick={() => setOffset(list!.next_offset!)}>下一页</button>
    </nav>}
    {selected && <section className="collab-file-preview" aria-label="文件预览">
      <header className="collab-section-header"><h3>{selected.file.name}</h3>
        <button type="button" onClick={() => setSelected(undefined)}>关闭预览</button></header>
      <FilePreview preview={selected.preview} />
    </section>}
    {removing && <section className="collab-file-upload" aria-label="确认移除文件">
      <p>从共享项目移除「{removing.name}」后，成员将无法从项目文件页访问它。</p>
      <div className="collab-inline">
        <button type="button" disabled={Boolean(busy)} onClick={() => void act("remove", async () => {
          await api.removeProjectFile(project.id, removing.id);
          if (selected?.file.id === removing.id) setSelected(undefined);
          setRemoving(undefined);
          setRevision(value => value + 1);
        })}>确认移除</button>
        <button type="button" disabled={Boolean(busy)} onClick={() => setRemoving(undefined)}>取消</button>
      </div>
    </section>}
  </section>;
}
