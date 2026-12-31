import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import FileViewer from "./file-viewer";
import { plazaCategories, type PlazaFile, type PlazaFolder, type PlazaItem, type PlazaPublication, type PlazaReference } from "../../packages/contracts/plaza";
import { InlineMessage, friendlyError, useFeedback } from "./feedback";
import { MaskIcon } from "./mask-icon";
import { SecuritySelect } from "./security-select";

const api = window.desk.plaza;
export const typeName = { general: "知识分享", course: "课程知识", experience: "工作经验" };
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

function updatedText(value?: string | null) {
  if (!value) return "";
  const [year, month, day] = value.slice(0, 10).split("-");
  if (!year || !month || !day) return value;
  return year + "年" + Number(month) + "月" + Number(day) + "日";
}

function FileIcon(props: { name?: string; folder?: boolean }) {
  const ext = props.name?.split(".").pop()?.toLowerCase() ?? "";
  const kind = props.folder ? "folder"
    : /^(xlsx|xls|csv)$/.test(ext) ? "sheet"
      : /^(pptx|ppt)$/.test(ext) ? "slides"
        : /^(png|jpe?g|webp|gif)$/.test(ext) ? "image"
          : "doc";
  const paths: Record<string, ReactNode> = {
    folder: <path d="M3 7h6l2 2h10v10H3z" />,
    doc: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M8 13h8M8 17h5" /></>,
    sheet: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M3.5 9.5h17M9 9.5v10" /></>,
    slides: <><rect x="3.5" y="4.5" width="17" height="11" rx="2" /><path d="M12 15.5V20M8 20h8" /></>,
    image: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><circle cx="9.5" cy="10" r="1.5" /><path d="m4.5 17.5 4.5-4 3.5 3 3-2.5 4 3.5" /></>,
  };
  return <svg className="plaza-file-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[kind]}</svg>;
}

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
  const fileRow = (file: PlazaFile, nested: boolean) => <button type="button" className={"plaza-file" + (nested ? " nested" : "")}
    key={file.id} aria-pressed={props.selected === file.id} disabled={file.status !== "success"} onClick={() => props.read(file)}>
      <FileIcon name={file.name} /><span title={file.name}>{file.name}</span>
      <small>{file.status === "success" ? "" : statusNames[file.status] ?? "暂不可预览"}</small></button>;
  const visit = (id: number | null, path: ReadonlySet<number>): ReactNode => <>
    {(parents.get(id) ?? []).filter((folder) => !path.has(folder.id) && path.size < 16).map((folder) =>
      <details open key={folder.id}><summary><FileIcon folder />
        <span className="plaza-folder-name">{folder.name}</span>
        <small>{disk.get(folder.id)?.length ?? 0} 项</small></summary>
        {visit(folder.id, new Set([...path, folder.id]))}</details>)}
    {(disk.get(id) ?? []).map((file) => fileRow(file, id !== null))}
  </>;
  return <div className="plaza-file-tree">{visit(null, new Set())}</div>;
}

interface PreviewFile { name: string; buffer: ArrayBuffer }

function PreviewViewer({ value }: { value: PreviewFile }) {
  return <FileViewer buffer={value.buffer} filename={value.name}
    options={{ theme: "light", locale: "zh-CN",
      toolbar: { position: "bottom-right", search: false, download: false, print: false, exportHtml: false, theme: false } }}
    style={{ width: "100%", height: "100%" }} />;
}

export function PlazaPublicationEditor(props: {
  item?: PlazaItem; candidate?: { id: number; title: string; description: string };
  close: () => void; saved: () => void;
}) {
  const target = props.item ?? props.candidate!;
  const legacyCategory = props.item?.course && !plazaCategories.includes(props.item.course as (typeof plazaCategories)[number])
    ? props.item.course : "";
  const initialCategory = legacyCategory || "人才培养";
  const [value, setValue] = useState<PlazaPublication>({
    type: props.item?.type === "experience" ? "experience" : "course",
    course: initialCategory, summary: target.description, about: props.item?.about ?? "",
    tags: props.item?.tags ?? [],
  });
  const categoryOptions = [
    ...(legacyCategory ? [{ value: legacyCategory, label: legacyCategory }] : []),
    ...plazaCategories.map((name) => ({ value: name, label: name })),
  ];
  const [tags, setTags] = useState(value.tags.join("、"));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const tagList = [...new Set(tags.split(/[、，,]/).map((part) => part.trim()).filter(Boolean))];
  async function save() {
    if (busy) return;
    if (tagList.length > 3) { setError("标签最多添加 3 个"); return; }
    setError(""); setBusy(true);
    try {
      await api.publish(target.id, { ...value, tags: tagList });
      props.saved();
    } catch (cause) { setError(friendlyError(cause)); }
    finally { setBusy(false); }
  }
  return <PlazaDialog label={props.item ? "编辑分享" : "分享知识"} close={props.close} variant="plaza-small" busy={busy}>
    <div className="plaza-modal-head"><h2>{props.item ? "编辑分享" : "分享知识"}</h2>
      <button type="button" className="plaza-close" aria-label="关闭" disabled={busy} onClick={props.close}>×</button></div>
    <form className="plaza-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="plaza-publish-title"><b>{target.title}</b><small>发布后，组织内有权访问的成员可在广场查看此知识库中的可见资料。</small></div>
      <div className="plaza-fields">
        <label>所属分类<SecuritySelect label="所属分类" value={value.course} options={categoryOptions}
          onChange={(next) => setValue({ ...value, course: next })} /></label></div>
      <label>知识简介<textarea value={value.summary} maxLength={1000} placeholder="用一两句话概括这份知识的内容与价值" onChange={(event) => setValue({ ...value, summary: event.target.value })} /></label>
      <label>关于分享人<textarea value={value.about} maxLength={600} placeholder="介绍你的专业背景或分享这份知识的初衷" onChange={(event) => setValue({ ...value, about: event.target.value })} /></label>
      <label>标签（{tagList.length}/3）<input value={tags} maxLength={320} placeholder="用顿号分隔，最多 3 个" onChange={(event) => setTags(event.target.value)} /></label>
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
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
      }).catch((cause) => { if (alive) setError(friendlyError(cause)); })
        .finally(() => { if (alive) setBusy(false); });
    }, 180);
    return () => { alive = false; clearTimeout(timer); };
  }, [query, page]);
  return <PlazaDialog label="选择要分享的知识库" close={props.close} variant="plaza-small">
    <div className="plaza-modal-head"><h2>选择要分享的知识库</h2><button type="button" className="plaza-close" aria-label="关闭" onClick={props.close}>×</button></div>
    <div className="plaza-candidates">
      <input aria-label="搜索我的知识库" placeholder="搜索我的知识库" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} />
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
      {busy && <p>正在加载…</p>}
      {!busy && rows && !rows.items.length && <p className="plaza-muted">没有待分享的知识库。可先在 Steplume 知识库准备资料。</p>}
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
  const { notify } = useFeedback();
  const [item, setItem] = useState(props.item);
  const [files, setFiles] = useState<FileSet>();
  const [filePage, setFilePage] = useState(1);
  const [selected, setSelected] = useState<PlazaFile>();
  const [previewFile, setPreviewFile] = useState<PreviewFile>();
  const [full, setFull] = useState(false);
  const [edit, setEdit] = useState(false);
  const [remove, setRemove] = useState(false);
  const [replacement, setReplacement] = useState("");
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [shares, setShares] = useState<number>();
  const [previewWidth, setPreviewWidth] = useState(0);
  const seq = useRef(0);
  const version = useRef(0);
  const gridRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!item.authorId) { setShares(undefined); return; }
    let alive = true;
    void api.list("all", "", 1, item.authorId)
      .then((value) => { if (alive) setShares(value.total); })
      .catch(() => { if (alive) setShares(undefined); });
    return () => { alive = false; };
  }, [item.authorId]);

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
    const report = (cause: unknown) => { if (alive) setError(friendlyError(cause)); };
    void api.detail(item.id).then((value) => { if (alive) apply(value); }).catch(report);
    void loadFiles(1).catch(report);
    return () => { alive = false; seq.current++; version.current++; };
  }, [item.id]);

  useEffect(() => {
    if (!item.mine || !files?.files.some((file) => ["pending", "processing"].includes(file.status))) return;
    const timer = setInterval(() => void loadFiles().catch(() => {}), 3200);
    return () => clearInterval(timer);
  }, [item.mine, files, filePage]);

  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try { await action(); } catch (cause) { setError(friendlyError(cause)); } finally { setBusy(false); }
  }

  function stopPreview() {
    seq.current++;
    setSelected(undefined); setFull(false); setPreviewFile(undefined); setLoadingPreview(false);
  }
  function read(file: PlazaFile) {
    stopPreview();
    const request = ++seq.current;
    setSelected(file); setLoadingPreview(true); setError("");
    void api.source(item.id, file.id).then(({ bytes }) => {
      if (request !== seq.current) return;
      const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      setPreviewFile({ name: file.name,
        buffer: view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer });
    }).catch((cause) => { if (request === seq.current) setError(friendlyError(cause)); })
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

  function beginPreviewResize(event: ReactPointerEvent<HTMLSpanElement>) {
    event.preventDefault();
    const grid = gridRef.current, panel = previewRef.current;
    if (!grid || !panel) return;
    const startX = event.clientX;
    const startWidth = panel.getBoundingClientRect().width;
    const max = Math.max(280, grid.getBoundingClientRect().width - 504);
    const move = (next: PointerEvent) =>
      setPreviewWidth(Math.min(Math.max(280, startWidth - (next.clientX - startX)), max));
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      document.body.classList.remove("resizing-plaza-preview");
    };
    document.body.classList.add("resizing-plaza-preview");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  }

  const metrics: [number | undefined, string][] = [
    [shares, "篇分享"], [item.followers, "关注者"], [item.quotes, "次引用"], [item.favorites, "次收藏"],
  ];
  const titleTags = item.tags.length ? item.tags : [typeName[item.type]];
  const metaLine = [item.course, item.updatedAt ? "更新于 " + updatedText(item.updatedAt) : ""].filter(Boolean).join(" · ");

  return <>
    <PlazaDialog label="知识详情" close={props.close} variant="plaza-detail" busy={busy}>
      <div className="plaza-modal-head">
        <div>
          <h2 className="plaza-detail-title"><span className="plaza-title-text">{item.title}</span>
            <span className="plaza-title-tags">{titleTags.map((tag) => <span className="plaza-tag plaza-title-tag" key={tag}>{tag}</span>)}</span></h2>
          {metaLine && <p className="plaza-detail-meta">{metaLine}</p>}</div>
        <button type="button" className="plaza-close" aria-label="关闭" disabled={busy} onClick={props.close}>×</button>
      </div>
      <div ref={gridRef} className={"plaza-detail-grid" + (selected ? " previewing" : "")}
        style={selected && previewWidth
          ? { gridTemplateColumns: "minmax(250px,.7fr) minmax(190px,.6fr) " + previewWidth + "px" }
          : undefined}>
        <aside className="plaza-profile">
          <div className="plaza-profile-head"><span aria-hidden="true" className="plaza-avatar">
            <MaskIcon icon="composer/picker-expert" className="plaza-avatar-icon" />
          </span>
            <div className="plaza-profile-who"><b>{item.author}{item.mine ? "（我）" : ""}</b></div>
            {!item.mine && item.authorId && <div className="plaza-profile-actions">
              <button type="button" className="plaza-profile-follow" aria-pressed={item.following} disabled={busy} onClick={() => void act(async () => {
                await api.follow(item.authorId!, !item.following);
                apply(await api.detail(item.id));
              })}>{item.following ? "已关注" : "＋ 关注"}</button>
              <button type="button" className="plaza-link" onClick={() => props.openAuthor(item)}>查看 TA 的分享</button></div>}
          </div>
          <div className="plaza-metrics">{metrics.map(([value, label]) =>
            <div key={label}><b>{value ?? "—"}</b><small>{label}</small></div>)}</div>
          {item.about && <div className="plaza-profile-card"><h3>{item.mine ? "关于我" : "关于分享人"}</h3><p>{item.about}</p></div>}
          <div className="plaza-profile-card"><h3>知识简介</h3><p>{item.description || "分享人尚未填写简介。"}</p></div>
        </aside>
        <section className="plaza-file-panel">
          <div className="plaza-section-head"><h3>知识文件夹 / 文件</h3>
            <small>{(() => {
              const readable = files && !files.more ? files.files.filter((file) => file.status === "success").length : item.documents;
              return readable
                ? <>{readable} 份可读资料<span className="plaza-file-hint"> · 点击文件预览</span></>
                : "暂无文件";
            })()}</small></div>
          <div className="plaza-file-scroll">
            {files ? files.files.length ? <FileTree values={files} selected={selected?.id} read={read} /> : <p className="plaza-muted">暂无可浏览的文件。</p>
              : <p className="plaza-muted">正在加载文件…</p>}
            {files?.more && <button type="button" className="plaza-link" disabled={busy} onClick={() => void act(async () => {
              await loadFiles(filePage + 1); setFilePage((page) => page + 1);
            })}>加载更多文件</button>}
          </div>
          {item.mine && <button type="button" className="plaza-add-file" disabled={busy} onClick={upload}>＋ 添加文件</button>}
        </section>
        {selected && <section className="plaza-preview" ref={previewRef}>
          <span className="plaza-preview-resizer" role="separator" aria-orientation="vertical" tabIndex={0}
            title="拖动调整预览宽度，双击恢复默认" onPointerDown={beginPreviewResize}
            onDoubleClick={() => setPreviewWidth(0)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const step = event.key === "ArrowLeft" ? 40 : -40;
              const base = previewWidth || previewRef.current?.getBoundingClientRect().width || 420;
              const max = Math.max(280, (gridRef.current?.getBoundingClientRect().width ?? 1100) - 504);
              setPreviewWidth(Math.min(Math.max(280, base + step), max));
            }} />
          <div className="plaza-section-head"><h3 title={selected.name}>{selected.name}</h3>
            <button className="plaza-close" type="button" aria-label="关闭预览" onClick={stopPreview}>×</button></div>
          <div className="plaza-preview-body">
            {previewFile ? <PreviewViewer value={previewFile} />
              : <p>{loadingPreview ? "正在读取预览…" : "暂无法预览该文件，可下载原文件查看。"}</p>}
          </div>
          <div className="plaza-actions">
            {previewFile && <button type="button" onClick={() => setFull(true)}>全屏预览</button>}
            <button type="button" disabled={busy} onClick={() => void act(async () => {
              if (await api.download(item.id, selected.id, selected.name)) notify("已保存文件");
            })}>下载原文件</button>
            {item.mine && <button type="button" disabled={busy} onClick={() => { setReplacement(""); setReplaceOpen(true); }}>替换文件</button>}
          </div>
        </section>}
      </div>
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
      {notice && <InlineMessage tone="success">{notice}</InlineMessage>}
      <div className="plaza-detail-actions">
        <button type="button" className="plaza-primary" disabled={busy} onClick={() => void act(async () =>
          props.quote(await api.reference(item.id, selected?.id)))}>{selected ? "引用所选文件到工作" : "引用知识简介到工作"}</button>
        {!item.mine && <button type="button" className={"plaza-favorite-btn" + (item.favorited ? " on" : "")}
          aria-pressed={item.favorited} disabled={busy} onClick={() => void act(async () => {
            await api.favorite(item.id);
            apply(await api.detail(item.id));
            notify(item.favorited ? "已取消收藏" : "已收藏");
          })}>
          <MaskIcon icon={item.favorited ? "library/favorite-on" : "library/favorite-off"} className="plaza-favorite-icon" />
          <span>{item.favorited ? "已收藏" : "收藏"}</span>
        </button>}
        <button type="button" title="复制该知识库的网页链接，可在浏览器中打开或转发给同事"
          disabled={busy} onClick={() => void act(async () => { await api.copyLink(item.id); notify("知识库链接已复制"); })}>复制链接</button>
        {item.mine && <>
          <button type="button" onClick={() => setEdit(true)}>编辑分享</button>
          <button type="button" className="plaza-danger" onClick={() => setRemove(true)}>取消分享</button></>}
      </div>
    </PlazaDialog>

    {full && previewFile && <PlazaDialog label="全屏预览" close={() => setFull(false)} variant="plaza-full">
      <div className="plaza-modal-head"><h2>{previewFile.name}</h2>
        <button type="button" className="plaza-close" aria-label="退出全屏预览" onClick={() => setFull(false)}>×</button></div>
      <div className="plaza-preview-body"><PreviewViewer value={previewFile} /></div>
    </PlazaDialog>}
    {edit && <PlazaPublicationEditor item={item} close={() => setEdit(false)} saved={() => {
      setEdit(false); void act(async () => { apply(await api.detail(item.id)); notify("分享已更新"); });
    }} />}
    {remove && <PlazaDialog label="取消分享" close={() => setRemove(false)} variant="plaza-small plaza-remove" busy={busy}>
      <div className="plaza-modal-head"><h2>取消分享《{item.title}》？</h2>
        <button type="button" className="plaza-close" aria-label="关闭" disabled={busy} onClick={() => setRemove(false)}>×</button></div>
      <div className="plaza-dialog-body">
        <p className="plaza-remove-note">取消后将从知识广场移除。原知识库和文件保留，历史任务仍显示原有引用记录。</p>
        {error && <InlineMessage tone="error">{error}</InlineMessage>}
        <div className="plaza-actions"><button type="button" disabled={busy} onClick={() => setRemove(false)}>保留分享</button>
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
        {notice && <InlineMessage tone="success">{notice}</InlineMessage>}
        {error && <InlineMessage tone="error">{error}</InlineMessage>}
        <div className="plaza-actions"><button type="button" disabled={busy} onClick={() => setReplaceOpen(false)}>取消</button>
          <button type="button" className="plaza-danger" disabled={busy || !replacement} onClick={() => void act(async () => {
            await api.replace(item.id, selected.id, replacement);
            stopPreview(); setReplaceOpen(false); await loadFiles(); notify("已替换文件");
          })}>确认替换</button></div>
      </div>
    </PlazaDialog>}
  </>;
}
