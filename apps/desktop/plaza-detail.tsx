import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PlazaFile, PlazaFolder, PlazaItem, PlazaPreview, PlazaPublication, PlazaReference } from "../../packages/contracts/plaza";

const api = window.desk.plaza;
export const typeName = { general: "知识分享", course: "课程知识", experience: "工作经验" };
export function plazaError(error: unknown) {
  return error instanceof Error ? error.message.replace(/^.*?Error: /, "") : String(error);
}

export function PlazaDialog(props: { children: ReactNode; label: string; close: () => void; variant?: string; busy?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { const item = dialog.current; if (item && !item.open) item.showModal(); }, []);
  return <dialog ref={dialog} className={"plaza-dialog " + (props.variant ?? "")} aria-label={props.label}
    onCancel={(event) => { event.preventDefault(); if (!props.busy) props.close(); }}
    onClick={(event) => { if (event.target === event.currentTarget && !props.busy) props.close(); }}>
    {props.children}
  </dialog>;
}

type FileSet = { files: PlazaFile[]; folders: PlazaFolder[]; more: boolean };

const statusNames: Record<string, string> = { success: "预览", pending: "待处理", processing: "处理中", failed: "处理失败" };

function FileTree(props: { values: FileSet; selected?: string; read: (value: PlazaFile) => void }) {
  const ids = new Set(props.values.folders.map((folder) => folder.id));
  const disk = new Map<number | null, PlazaFile[]>();
  for (const file of props.values.files) {
    const parent = file.folderId && ids.has(file.folderId) ? file.folderId : null;
    disk.set(parent, [...disk.get(parent) ?? [], file]);
  }
  const parents = new Map<number | null, PlazaFolder[]>();
  for (const folder of props.values.folders) {
    const key = folder.parentId && ids.has(folder.parentId) ? folder.parentId : null;
    parents.set(key, [...parents.get(key) ?? [], folder]);
  }
  const fileRow = (file: PlazaFile) => <button type="button" className="plaza-file"
    key={file.id} aria-pressed={props.selected === file.id} disabled={file.status !== "success"} onClick={() => props.read(file)}>
      <span aria-hidden="true">▤</span><span title={file.name}>{file.name}</span>
      <small>{statusNames[file.status] ?? "暂不可预览"}</small></button>;
  const visit = (id: number | null, path: ReadonlySet<number>): ReactNode => <>
    {(parents.get(id) ?? []).filter((folder) => !path.has(folder.id) && path.size < 16).map((folder) =>
      <details open key={folder.id}><summary>{folder.name} <small>{disk.get(folder.id)?.length ?? 0} 项</small></summary>
        {visit(folder.id, new Set([...path, folder.id]))}</details>)}
    {(disk.get(id) ?? []).map(fileRow)}
  </>;
  return <div className="plaza-file-tree">{visit(null, new Set())}</div>;
}

interface PreviewState extends PlazaPreview { url?: string; filename: string }

function PreviewBody({ value }: { value: PreviewState }) {
  if (value.url && value.media?.startsWith("video/"))
    return <video className="plaza-preview-video" src={value.url} controls preload="metadata" />;
  if (value.url && value.media?.startsWith("image/"))
    return <img className="plaza-preview-image" src={value.url} alt={value.filename} />;
  return value.text ? <><pre>{value.text}</pre>{value.truncated && <p>仅展示前部内容，可下载原文件查看完整资料。</p>}</>
    : <p className="plaza-muted">暂无可预览内容，可下载原文件查看。</p>;
}

export function PlazaPublicationEditor(props: {
  item?: PlazaItem; candidate?: { id: number; title: string; description: string };
  close: () => void; saved: () => void;
}) {
  const target = props.item ?? props.candidate!;
  const [value, setValue] = useState<PlazaPublication>({
    type: props.item?.type === "experience" ? "experience" : "course",
    course: props.item?.course ?? "", summary: target.description, about: props.item?.about ?? "",
    tags: props.item?.tags ?? [],
  });
  const [tags, setTags] = useState(value.tags.join("、"));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    if (busy) return;
    setError(""); setBusy(true);
    try {
      await api.publish(target.id, { ...value, tags: [...new Set(tags.split(/[、，,]/).map((part) => part.trim()).filter(Boolean))] });
      props.saved();
    } catch (cause) { setError(plazaError(cause)); }
    finally { setBusy(false); }
  }
  return <PlazaDialog label={props.item ? "编辑分享" : "分享知识"} close={props.close} variant="plaza-small" busy={busy}>
    <div className="plaza-modal-head"><h2>{props.item ? "编辑分享" : "分享知识"}</h2>
      <button type="button" className="plaza-close" aria-label="关闭" disabled={busy} onClick={props.close}>×</button></div>
    <form className="plaza-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="plaza-publish-title"><b>{target.title}</b><small>发布后，组织内有权访问的成员可在广场查看此知识库中的可见资料。</small></div>
      <div className="plaza-fields">
        <label>知识类型<select value={value.type} onChange={(event) => setValue({ ...value, type: event.target.value as PlazaPublication["type"] })}>
          <option value="course">课程知识</option><option value="experience">工作经验</option></select></label>
        <label>课程或业务领域<input value={value.course} maxLength={128} onChange={(event) => setValue({ ...value, course: event.target.value })} /></label></div>
      <label>知识简介<textarea value={value.summary} maxLength={1000} onChange={(event) => setValue({ ...value, summary: event.target.value })} /></label>
      <label>关于分享人<textarea value={value.about} maxLength={600} onChange={(event) => setValue({ ...value, about: event.target.value })} /></label>
      <label>标签<input value={tags} maxLength={320} placeholder="用顿号分隔" onChange={(event) => setTags(event.target.value)} /></label>
      {error && <p className="plaza-error" role="alert">{error}</p>}
      <div className="plaza-actions"><button type="button" disabled={busy} onClick={props.close}>取消</button>
        <button type="submit" className="plaza-primary" disabled={busy}>{props.item ? "保存修改" : "确认分享"}</button></div>
    </form>
  </PlazaDialog>;
}

export function PlazaPublishPicker(props: {
  close: () => void; select: (item: { id: number; title: string; description: string }) => void;
}) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.candidates>>>();
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      setBusy(true); setError("");
      void api.candidates(query, page).then((value) => {
        if (alive) setRows(value);
      }).catch((cause) => { if (alive) setError(plazaError(cause)); })
        .finally(() => { if (alive) setBusy(false); });
    }, 180);
    return () => { alive = false; clearTimeout(timer); };
  }, [query, page]);
  return <PlazaDialog label="选择要分享的知识库" close={props.close} variant="plaza-small">
    <div className="plaza-modal-head"><h2>选择要分享的知识库</h2><button type="button" className="plaza-close" aria-label="关闭" onClick={props.close}>×</button></div>
    <div className="plaza-candidates">
      <input aria-label="搜索我的知识库" placeholder="搜索我的知识库" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} />
      {error && <p className="plaza-error" role="alert">{error}</p>}
      {busy && <p>正在加载…</p>}
      {!busy && rows && !rows.items.length && <p className="plaza-muted">没有待分享的知识库。可先在恩久知识库准备资料。</p>}
      {!busy && rows?.items.map((item) => <button className="plaza-candidate" type="button" key={item.id} disabled={!item.eligible}
        onClick={() => props.select(item)}><b>{item.title}</b><small>{item.eligible ? item.description || "可分享" : "需要组织内公开权限"}</small></button>)}
      <div className="plaza-actions">{page > 1 && <button type="button" onClick={() => setPage(page - 1)}>上一页</button>}
        {rows?.more && <button type="button" onClick={() => setPage(page + 1)}>下一页</button>}</div>
    </div>
  </PlazaDialog>;
}

export function PlazaDetail(props: {
  item: PlazaItem; close: () => void;
  changed: (item: PlazaItem) => void; removed: () => void;
  openAuthor: (item: PlazaItem) => void; quote: (reference: PlazaReference) => void;
}) {
  const [item, setItem] = useState(props.item);
  const [files, setFiles] = useState<FileSet>();
  const [filePage, setFilePage] = useState(1);
  const [selected, setSelected] = useState<PlazaFile>();
  const [preview, setPreview] = useState<PreviewState>();
  const [full, setFull] = useState(false);
  const [edit, setEdit] = useState(false);
  const [remove, setRemove] = useState(false);
  const [replacement, setReplacement] = useState("");
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const seq = useRef(0), url = useRef<string | undefined>(undefined);
  const version = useRef(0);

  async function loadFiles(page = filePage) {
    const generation = version.current;
    const batches = await Promise.all(Array.from({ length: page }, (_, index) => api.files(item.id, index + 1)));
    if (generation !== version.current) return;
    setFiles({ files: [...new Map(batches.flatMap((batch) => batch.files).map((row) => [row.id, row])).values()],
      folders: [...new Map(batches.flatMap((batch) => batch.folders).map((row) => [row.id, row])).values()],
      more: batches.at(-1)?.more ?? false });
  }
  function apply(value: PlazaItem) {
    setItem(value);
    props.changed(value);
  }

  useEffect(() => {
    let alive = true;
    const report = (cause: unknown) => { if (alive) setError(plazaError(cause)); };
    void api.detail(item.id).then((value) => { if (alive) apply(value); }).catch(report);
    void loadFiles(1).catch(report);
    return () => { alive = false; seq.current++; version.current++; if (url.current) URL.revokeObjectURL(url.current); };
  }, [item.id]);

  useEffect(() => {
    if (!item.mine || !files?.files.some((file) => ["pending", "processing"].includes(file.status))) return;
    const timer = setInterval(() => void loadFiles().catch(() => {}), 3200);
    return () => clearInterval(timer);
  }, [item.mine, files, filePage]);

  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try { await action(); } catch (cause) { setError(plazaError(cause)); } finally { setBusy(false); }
  }

  function stopPreview() {
    seq.current++;
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = undefined;
    setSelected(undefined); setFull(false); setPreview(undefined); setLoadingPreview(false);
  }
  function read(file: PlazaFile) {
    stopPreview();
    const request = ++seq.current;
    setSelected(file); setLoadingPreview(true); setError("");
    void (async () => {
      const details = await api.preview(item.id, file.id);
      if (request !== seq.current) return;
      setPreview({ ...details, filename: file.name });
      if (details.media && /^(?:video\/(?:mp4|webm)|image\/(?:png|jpeg|webp))$/.test(details.media)) {
        const media = await api.media(item.id, file.id);
        if (request !== seq.current || media.type !== details.media) return;
        url.current = URL.createObjectURL(new Blob([new Uint8Array(media.bytes).buffer], { type: media.type }));
        setPreview({ ...details, filename: file.name, url: url.current });
      }
    })().catch((cause) => { if (request === seq.current) setError(plazaError(cause)); })
      .finally(() => { if (request === seq.current) setLoadingPreview(false); });
  }

  function upload() {
    void act(async () => {
      if (await api.upload(item.id)) {
        await loadFiles();
        setNotice("文件已提交，处理完成后可预览。");
      }
    });
  }

  return <>
    <PlazaDialog label="知识详情" close={props.close} variant="plaza-detail" busy={busy}>
      <div className="plaza-modal-head">
        <div><small>知识广场 / {item.mine ? "我的分享" : typeName[item.type]}</small>
          <h2>{item.title} <span className="plaza-tag">{typeName[item.type]}</span></h2>
          <p className="plaza-muted">{[item.course, item.updatedAt?.slice(0, 10)].filter(Boolean).join(" · ")}</p></div>
        <button type="button" className="plaza-close" aria-label="关闭" disabled={busy} onClick={props.close}>×</button>
      </div>
      <div className={"plaza-detail-grid" + (selected ? " previewing" : "")}>
        <aside className="plaza-profile">
          <div className="plaza-profile-head"><span aria-hidden="true" className="plaza-avatar">{item.author.slice(0, 1)}</span>
            <b>{item.author}{item.mine ? "（我）" : ""}</b>
            {!item.mine && item.authorId && <div>
              <button type="button" disabled={busy} onClick={() => void act(async () => {
                await api.follow(item.authorId!, !item.following);
                apply(await api.detail(item.id));
              })}>{item.following ? "已关注" : "＋ 关注"}</button>
              <button type="button" className="plaza-link" onClick={() => props.openAuthor(item)}>查看主页</button></div>}
          </div>
          <div className="plaza-metrics">{[[item.followers, "关注者"], [item.views, "次浏览"], [item.quotes, "次引用"], [item.favorites, "次收藏"]].map(([value, label]) =>
            <div key={label}><b>{value}</b><small>{label}</small></div>)}</div>
          {item.about && <div className="plaza-profile-card"><h3>{item.mine ? "关于我" : "关于分享人"}</h3><p>{item.about}</p></div>}
          <div className="plaza-profile-card"><h3>知识简介</h3><p>{item.description || "分享人尚未填写简介。"}</p></div>
          {!!item.tags.length && <div className="plaza-tags">{item.tags.map((tag) => <span className="plaza-tag" key={tag}>{tag}</span>)}</div>}
        </aside>
        <section className="plaza-file-panel">
          <div className="plaza-section-head"><h3>知识文件夹 / 文件</h3>
            <small>{files && !files.more ? files.files.filter((file) => file.status === "success").length : item.documents} 份可读资料</small></div>
          {files ? files.files.length ? <FileTree values={files} selected={selected?.id} read={read} /> : <p className="plaza-muted">暂无可浏览的文件。</p>
            : <p className="plaza-muted">正在加载文件…</p>}
          {files?.more && <button type="button" className="plaza-link" disabled={busy} onClick={() => void act(async () => {
            await loadFiles(filePage + 1); setFilePage((page) => page + 1);
          })}>加载更多文件</button>}
          {item.mine && <button type="button" className="plaza-add-file" disabled={busy} onClick={upload}>＋ 添加文件</button>}
        </section>
        {selected && <section className="plaza-preview">
          <div className="plaza-section-head"><h3 title={selected.name}>{selected.name}</h3>
            <button className="plaza-close" type="button" aria-label="关闭预览" onClick={stopPreview}>×</button></div>
          <div className="plaza-preview-body">
            {loadingPreview && !preview && <p>正在读取预览…</p>}
            {preview && <PreviewBody value={preview} />}
            {loadingPreview && preview && <p>正在加载原始媒体…</p>}
          </div>
          <div className="plaza-actions">
            {preview && <button type="button" onClick={() => setFull(true)}>全屏预览</button>}
            <button type="button" disabled={busy} onClick={() => void act(async () => {
              if (await api.download(item.id, selected.id, selected.name)) setNotice("已保存文件");
            })}>下载原文件</button>
            {item.mine && <button type="button" disabled={busy} onClick={() => { setReplacement(""); setReplaceOpen(true); }}>替换文件</button>}
          </div>
        </section>}
      </div>
      {error && <p role="alert" className="plaza-error">{error}</p>}
      {notice && <p role="status" className="plaza-notice">{notice}</p>}
      <div className="plaza-detail-actions">
        <button type="button" className="plaza-primary" disabled={busy} onClick={() => void act(async () =>
          props.quote(await api.reference(item.id, selected?.id)))}>{selected ? "引用所选文件到工作" : "引用知识简介到工作"}</button>
        {!item.mine && <button type="button" disabled={busy} onClick={() => void act(async () => {
          await api.favorite(item.id);
          apply(await api.detail(item.id));
          setNotice(item.favorited ? "已取消收藏" : "已收藏");
        })}>{item.favorited ? "★ 已收藏" : "☆ 收藏"}</button>}
        <button type="button" disabled={busy} onClick={() => void act(async () => { await api.copyLink(item.id); setNotice("链接已复制"); })}>复制链接</button>
        {item.mine && <>
          <button type="button" onClick={() => setEdit(true)}>编辑分享</button>
          <button type="button" className="plaza-danger" onClick={() => setRemove(true)}>取消分享</button></>}
      </div>
    </PlazaDialog>

    {full && preview && <PlazaDialog label="全屏预览" close={() => setFull(false)} variant="plaza-full">
      <div className="plaza-modal-head"><h2>{preview.filename}</h2>
        <button type="button" className="plaza-close" aria-label="退出全屏预览" onClick={() => setFull(false)}>×</button></div>
      <div className="plaza-preview-body"><PreviewBody value={preview} /></div>
    </PlazaDialog>}
    {edit && <PlazaPublicationEditor item={item} close={() => setEdit(false)} saved={() => {
      setEdit(false); void act(async () => { apply(await api.detail(item.id)); setNotice("分享已更新"); });
    }} />}
    {remove && <PlazaDialog label="取消分享" close={() => setRemove(false)} variant="plaza-small" busy={busy}>
      <div className="plaza-modal-head"><h2>取消分享《{item.title}》？</h2></div>
      <div className="plaza-dialog-body"><p>取消后将从知识广场移除。原知识库和文件保留，历史任务仍显示原有引用记录。</p>
        {error && <p className="plaza-error" role="alert">{error}</p>}
        <div className="plaza-actions"><button type="button" disabled={busy} onClick={() => setRemove(false)}>返回</button>
          <button type="button" className="plaza-danger" disabled={busy} onClick={() => void act(async () => {
            await api.unpublish(item.id); props.removed();
          })}>确认取消分享</button></div></div>
    </PlazaDialog>}
    {replaceOpen && selected && <PlazaDialog label="替换文件" close={() => setReplaceOpen(false)} variant="plaza-small" busy={busy}>
      <div className="plaza-modal-head"><h2>替换文件</h2><button type="button" disabled={busy} className="plaza-close" aria-label="关闭" onClick={() => setReplaceOpen(false)}>×</button></div>
      <div className="plaza-dialog-body"><p>请选择已处理完成的新版文件。确认后，原文件《{selected.name}》将从知识库移除。</p>
        <button type="button" disabled={busy} onClick={upload}>上传新版</button>
        <label>新版文件<select value={replacement} onChange={(event) => setReplacement(event.target.value)}>
          <option value="">请选择文件</option>{files?.files.filter((file) => file.id !== selected.id && file.status === "success")
            .map((file) => <option key={file.id} value={file.id}>{file.name}</option>)}</select></label>
        {notice && <p className="plaza-notice" role="status">{notice}</p>}
        {error && <p className="plaza-error" role="alert">{error}</p>}
        <div className="plaza-actions"><button type="button" disabled={busy} onClick={() => setReplaceOpen(false)}>取消</button>
          <button type="button" className="plaza-danger" disabled={busy || !replacement} onClick={() => void act(async () => {
            await api.replace(item.id, selected.id, replacement);
            stopPreview(); setReplaceOpen(false); await loadFiles(); setNotice("已替换文件");
          })}>确认替换</button></div>
      </div>
    </PlazaDialog>}
  </>;
}
