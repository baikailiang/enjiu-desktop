import { useEffect, useRef, useState } from "react";
import type { ConnectorAccount } from "../../packages/contracts";
import type { PlazaItem, PlazaMode, PlazaReference } from "../../packages/contracts/plaza";
import { PlazaDetail, PlazaPublicationEditor, PlazaPublishPicker, plazaError, typeName } from "./plaza-detail";
import "./plaza.css";

const tabs: [PlazaMode, string][] = [
  ["all", "全部"], ["course", "课程知识"], ["experience", "工作经验"],
  ["following", "我关注的"], ["favorites", "我的收藏"], ["mine", "我的分享"],
];

const api = window.desk.plaza;

export function PlazaPage(props: {
  account: ConnectorAccount | null;
  onLogin: () => void;
  onQuote: (reference: PlazaReference) => void;
}) {
  const [tab, setTab] = useState<PlazaMode>("all");
  const [author, setAuthor] = useState<{ id: number; name: string }>();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<PlazaItem[]>([]);
  const [featured, setFeatured] = useState<PlazaItem[]>([]);
  const [total, setTotal] = useState(0);
  const [detail, setDetail] = useState<PlazaItem>();
  const [picker, setPicker] = useState(false);
  const [publication, setPublication] = useState<{ id: number; title: string; description: string }>();
  const [pending, setPending] = useState<number>();
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const fetching = useRef(0);

  function refresh() { setPage(1); setReload((value) => value + 1); }
  function submitSearch() { setQuery(search.trim()); setPage(1); }
  function setMode(value: PlazaMode) {
    setTab(value); setAuthor(undefined); setSearch(""); setQuery(""); setPage(1); setError(""); setNotice("");
  }
  useEffect(() => {
    if (search.trim() === query) return;
    const timer = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 240);
    return () => clearTimeout(timer);
  }, [search, query]);
  useEffect(() => {
    if (!props.account) { setLoading(false); return; }
    const request = ++fetching.current;
    setLoading(true); setError("");
    void api.list(tab, query, page, author?.id).then((data) => {
      if (request !== fetching.current) return;
      setItems((rows) => page === 1 ? data.items : [...new Map([...rows, ...data.items].map((item) => [item.id, item])).values()]);
      setTotal(data.total);
      if (page === 1) setFeatured(data.featured);
    }).catch((cause) => { if (request === fetching.current) setError(plazaError(cause)); })
      .finally(() => { if (request === fetching.current) setLoading(false); });
    return () => { fetching.current++; };
  }, [props.account?.endpoint, props.account?.username, tab, query, page, author?.id, reload]);

  function patch(value: PlazaItem) {
    const update = (item: PlazaItem) => item.id === value.id ? value :
      item.authorId && item.authorId === value.authorId ? { ...item, following: value.following, followers: value.followers } : item;
    setItems((rows) => rows.map(update));
    setFeatured((rows) => rows.map(update));
    if ((tab === "following" && !value.following) || (tab === "favorites" && !value.favorited))
      refresh();
  }
  async function follow(item: PlazaItem) {
    if (!item.authorId || pending !== undefined) return;
    setPending(item.authorId); setNotice(""); setError("");
    try {
      const following = !item.following;
      await api.follow(item.authorId, following);
      patch({ ...item, following, followers: Math.max(0, item.followers + (following ? 1 : -1)) });
      setNotice(following ? "已关注，可在「我关注的」查看" : "已取消关注");
    } catch (cause) { setError(plazaError(cause)); }
    finally { setPending(undefined); }
  }

  function row(item: PlazaItem, recommended = false) {
    return <article key={item.id} className={recommended ? "plaza-recommendation" : "plaza-row"}>
      <button type="button" className="plaza-open" onClick={() => setDetail(item)}>
        {!recommended && <span className="plaza-row-icon" aria-hidden="true">{item.title.slice(0, 1)}</span>}
        <span className="plaza-open-content">
          {recommended && <span className="plaza-tag">{typeName[item.type]}</span>}
          <strong>{item.title}</strong>
          {item.description && <small className="plaza-description">{item.description}</small>}
          <span className="plaza-row-meta">
            {!recommended && <span className="plaza-tag">{item.tags[0] || typeName[item.type]}</span>}
            <small>{[item.course, item.author, recommended ? item.followers + " 人关注" :
              item.quotes ? "引用 " + item.quotes + " 次" : "", item.mine ? "分享中" : ""].filter(Boolean).join(" · ")}</small>
          </span>
        </span>
      </button>
      {!item.mine && item.authorId && <button type="button" className={recommended ? "plaza-follow-text" : "plaza-follow-icon"}
        aria-label={(item.following ? "取消关注 " : "关注 ") + item.author} aria-pressed={item.following}
        disabled={pending !== undefined} title={(item.following ? "取消关注 " : "关注 ") + item.author}
        onClick={() => void follow(item)}>{recommended ? item.following ? "已关注" : "＋ 关注" : item.following ? "✓" : "＋"}</button>}
    </article>;
  }

  return <section className="plaza-page" aria-label="知识广场">
    <header className="plaza-head">
      <div><h1>知识广场</h1><p>浏览教师分享的课程资料和工作经验，并引用到任务中。</p></div>
      {props.account && <div className="plaza-head-actions">
        <form className="plaza-search" onSubmit={(event) => { event.preventDefault(); submitSearch(); }}>
          <span aria-hidden="true">⌕</span><input type="search" aria-label="搜索知识标题、课程或分享人"
            placeholder="搜索知识标题、课程或分享人" value={search} maxLength={100} onChange={(event) => setSearch(event.target.value)} />
          <button type="submit">搜索</button>
        </form>
        {tab === "mine" && <button type="button" className="plaza-primary" onClick={() => setPicker(true)}>＋ 分享知识</button>}
      </div>}
    </header>
    {!props.account ? <div className="plaza-empty"><b>登录后查看知识广场</b>
      <p>使用恩久账号访问所在组织的知识分享。</p>
      <button type="button" className="plaza-primary" onClick={props.onLogin}>登录恩久账号</button></div> : <>
      {tab === "all" && !author && !query && !!featured.length && <section className="plaza-featured">
        <header><h2>常分享的教师</h2><p>关注后，可在「我关注的」查看分享人的资料。</p></header>
        <div className="plaza-featured-grid">{featured.map((item) => row(item, true))}</div>
      </section>}
      <div className="plaza-tabs" role="group" aria-label="知识分类">
        {tabs.map(([value, label]) => <button type="button" key={value} aria-pressed={tab === value && !author}
          onClick={() => setMode(value)}>{label}</button>)}
      </div>
      {author && <div className="plaza-section-head plaza-filter">
        <b>{author.name}的分享</b><button className="plaza-link" type="button" onClick={() => setMode("all")}>返回全部</button></div>}
      {notice && <p className="plaza-notice" role="status">{notice}</p>}
      {error && <div className="plaza-error" role="alert">{error} <button type="button" onClick={refresh}>重试</button></div>}
      {loading && page === 1 ? <div className="plaza-empty">正在读取知识广场…</div> :
        items.length ? <>
          {tab === "mine" && <div className="plaza-section-head plaza-filter"><b>共 {total} 条分享</b><small>按发布顺序</small></div>}
          <div className={"plaza-items" + (tab === "mine" ? " mine" : "")}>{items.map((item) => row(item))}</div>
          {total > items.length && <div className="plaza-more"><button type="button" disabled={loading}
            onClick={() => setPage((number) => number + 1)}>{loading ? "加载中…" : "加载更多 · 还有 " + (total - items.length) + " 条"}</button></div>}
        </> : !error && <div className="plaza-empty">
          <b>{tab === "mine" && !query ? "还没有分享知识" : tab === "following" && !query ? "还没有关注的分享" :
            tab === "favorites" && !query ? "还没有收藏" : "没有找到匹配的知识"}</b>
          {tab === "mine" && <button type="button" className="plaza-primary" onClick={() => setPicker(true)}>分享知识</button>}
        </div>}
    </>}
    {detail && <PlazaDetail key={detail.id} item={detail} close={() => setDetail(undefined)} changed={patch}
      removed={() => { setDetail(undefined); setNotice("已取消分享，原知识库保留"); refresh(); }}
      openAuthor={(item) => {
        if (!item.authorId) return;
        setMode("all"); setAuthor({ id: item.authorId, name: item.author }); setDetail(undefined);
      }}
      quote={(reference) => { props.onQuote(reference); setDetail(undefined); }} />}
    {picker && <PlazaPublishPicker close={() => setPicker(false)} select={(item) => { setPicker(false); setPublication(item); }} />}
    {publication && <PlazaPublicationEditor candidate={publication} close={() => setPublication(undefined)} saved={() => {
      setPublication(undefined); setMode("mine"); refresh(); setNotice("知识已分享到广场");
    }} />}
  </section>;
}
