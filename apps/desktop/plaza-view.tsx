import { useEffect, useRef, useState } from "react";
import type { ConnectorAccount } from "../../packages/contracts";
import type { PlazaItem, PlazaMode, PlazaReference } from "../../packages/contracts/plaza";
import { PlazaDetail, PlazaPublicationEditor, PlazaPublishPicker, typeName } from "./plaza-detail";
import { EmptyState, InlineMessage, friendlyError, useFeedback } from "./feedback";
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
  const { notify } = useFeedback();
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
  const [loadedKey, setLoadedKey] = useState("");
  const [error, setError] = useState("");
    const fetching = useRef(0);
  const pageTop = useRef<HTMLElement>(null);

  function refresh() { setPage(1); setReload((value) => value + 1); }
  function submitSearch() { setQuery(search.trim()); setPage(1); }
  function setMode(value: PlazaMode) {
    setTab(value); setAuthor(undefined); setSearch(""); setQuery(""); setPage(1); setError(""); notify("");
  }
  useEffect(() => {
    if (search.trim() === query) return;
    const timer = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 240);
    return () => clearTimeout(timer);
  }, [search, query]);
  useEffect(() => {
    if (!props.account) { setLoading(false); return; }
    const request = ++fetching.current;
    const key = [tab, query, author?.id ?? "", reload].join("|");
    setLoading(true); setError("");
    if (page === 1) setItems([]);
    void api.list(tab, query, page, author?.id).then((data) => {
      if (request !== fetching.current) return;
      setItems((rows) => page === 1 ? data.items : [...new Map([...rows, ...data.items].map((item) => [item.id, item])).values()]);
      setTotal(data.total);
      if (page === 1) setFeatured(data.featured);
      setLoadedKey(key);
    }).catch((cause) => {
      if (request !== fetching.current) return;
      setError(friendlyError(cause)); setLoadedKey(key);
    })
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
    setPending(item.authorId); notify(""); setError("");
    try {
      const following = !item.following;
      await api.follow(item.authorId, following);
      patch({ ...item, following, followers: Math.max(0, item.followers + (following ? 1 : -1)) });
      notify(following ? "已关注，可在「我关注的」查看" : "已取消关注");
    } catch (cause) { setError(friendlyError(cause)); }
    finally { setPending(undefined); }
  }

  function row(item: PlazaItem) {
    const meta = [item.course, item.mine ? "" : item.author, item.quotes ? "引用 " + item.quotes + " 次" : ""]
      .filter(Boolean).join(" · ");
    return <article key={item.id} className="plaza-row">
      <button type="button" className="plaza-open" onClick={() => setDetail(item)}>
        <span className="plaza-row-icon" aria-hidden="true">{item.title.slice(0, 1)}</span>
        <span className="plaza-open-content">
          <strong>{item.title}</strong>
          {item.description && <small className="plaza-description">{item.description}</small>}
          <span className="plaza-row-meta">
            <span className="plaza-tags">{(item.tags.length ? item.tags : [typeName[item.type]]).map((tag) =>
              <span className="plaza-tag" key={tag}>{tag}</span>)}</span>
            {meta && <small>{meta}</small>}
            {item.mine && <span className="plaza-sharing">分享中</span>}
          </span>
        </span>
      </button>
      {!item.mine && item.authorId && <button type="button" className="plaza-follow-icon"
        aria-label={(item.following ? "取消关注 " : "关注 ") + item.author} aria-pressed={item.following}
        disabled={pending !== undefined} title={(item.following ? "取消关注 " : "关注 ") + item.author}
        onClick={() => void follow(item)}>{item.following ? "✓" : "＋"}</button>}
    </article>;
  }

  function teacher(item: PlazaItem) {
    const openAuthor = () => {
      if (!item.authorId) return;
      setMode("all"); setAuthor({ id: item.authorId, name: item.author }); setError("");
    };
    return <article key={item.id} className="plaza-recommendation">
      <header className="plaza-rec-head">
        <span className="plaza-rec-avatar" aria-hidden="true">{item.author.slice(0, 1) || "师"}</span>
        <div className="plaza-rec-who">
          {item.authorId ? <button type="button" className="plaza-rec-name" title={"查看 " + item.author + " 的分享"}
            onClick={openAuthor}>{item.author}</button> : <b className="plaza-rec-name">{item.author}</b>}
          <small>{item.followers ? item.followers + " 位关注者" : "暂无关注者"}</small>
        </div>
        {!item.mine && item.authorId && <button type="button" className="plaza-rec-follow" aria-pressed={item.following}
          aria-label={(item.following ? "取消关注 " : "关注 ") + item.author} disabled={pending !== undefined}
          onClick={() => void follow(item)}>{item.following ? "已关注" : "＋ 关注"}</button>}
      </header>
      <button type="button" className="plaza-rec-work" onClick={() => setDetail(item)}>
        <strong className="plaza-rec-work-title">{item.title}</strong>
        {item.description && <small className="plaza-description">{item.description}</small>}
      </button>
    </article>;
  }

  const teachers = featured.filter((item, index) => featured.findIndex((other) =>
    (other.authorId ?? "id:" + other.id) === (item.authorId ?? "id:" + item.id)) === index);
  const requestKey = [tab, query, author?.id ?? "", reload].join("|");
  const busy = loading || (page === 1 && loadedKey !== requestKey);

  return <section className="plaza-page" ref={pageTop} aria-label="知识广场">
    <header className="plaza-head">
      <div><h1>知识广场</h1><p>教师分享的课程知识与工作经验，按知识类型与课程归属整理，可直接引用到教学设计中。</p></div>
      {props.account && <div className="plaza-head-actions">
        <form className="plaza-search" role="search" onSubmit={(event) => { event.preventDefault(); submitSearch(); }}>
          <span aria-hidden="true">⌕</span><input type="search" aria-label="搜索知识标题、课程或分享人"
            placeholder="搜索知识标题、课程或分享人" value={search} maxLength={100} onChange={(event) => setSearch(event.target.value)} />
          {search && <button type="button" aria-label="清除搜索" onClick={() => { setSearch(""); setQuery(""); setPage(1); }}>×</button>}
        </form>
        {tab === "mine" && <button type="button" className="plaza-primary" onClick={() => setPicker(true)}>＋ 分享知识</button>}
      </div>}
    </header>
    {!props.account ? <EmptyState><b>登录后查看知识广场</b>
      <p>使用 Steplume 账号访问所在组织的知识分享。</p>
      <button type="button" className="plaza-primary" onClick={props.onLogin}>登录 Steplume 账号</button></EmptyState> : <>
      {tab === "all" && !author && !query && !!teachers.length && <section className="plaza-featured">
        <header><h2>推荐分享人</h2></header>
        <div className="plaza-featured-grid">{teachers.map((item) => teacher(item))}</div>
      </section>}
      <div className="plaza-tabs" role="group" aria-label="知识分类">
        {tabs.map(([value, label]) => <button type="button" key={value} aria-pressed={tab === value && !author}
          onClick={() => setMode(value)}>{label}</button>)}
      </div>
      {author && <div className="plaza-section-head plaza-filter">
        <b>{author.name}的分享</b><button className="plaza-link" type="button" onClick={() => setMode("all")}>返回全部</button></div>}
      {error && <InlineMessage tone="error" action={{ label: "重试", onClick: refresh }}>{error}</InlineMessage>}
      {busy && page === 1 ? <EmptyState>正在读取知识广场…</EmptyState> :
        items.length ? <>
          {tab === "mine" && <div className="plaza-section-head plaza-filter"><b>共 {total} 条分享</b><small>按发布顺序</small></div>}
          <div className={"plaza-items" + (tab === "mine" ? " mine" : "")}>{items.map((item) => row(item))}</div>
          {total > items.length && <div className="plaza-more"><button type="button" disabled={busy}
            onClick={() => { setLoading(true); setPage((number) => number + 1); }}>{busy ? "加载中…" : "加载更多 · 还有 " + (total - items.length) + " 条"}</button></div>}
        </> : !error && <EmptyState>
          <b>{tab === "mine" && !query ? "还没有分享知识" : tab === "following" && !query ? "还没有关注的分享" :
            tab === "favorites" && !query ? "还没有收藏" : "没有找到匹配的知识"}</b>
          {tab === "mine" && <button type="button" className="plaza-primary" onClick={() => setPicker(true)}>分享知识</button>}
        </EmptyState>}
    </>}
    {detail && <PlazaDetail key={detail.id} item={detail} close={() => setDetail(undefined)} changed={patch}
      removed={() => { setDetail(undefined); notify("已取消分享，原知识库保留"); refresh(); }}
      openAuthor={(item) => {
        if (!item.authorId) return;
        setMode("all"); setAuthor({ id: item.authorId, name: item.author }); setDetail(undefined);
        notify("已筛选「" + item.author + "」的分享");
        pageTop.current?.scrollTo({ top: 0 });
      }}
      quote={(reference) => { props.onQuote(reference); setDetail(undefined); }} />}
    {picker && <PlazaPublishPicker close={() => setPicker(false)} select={(item) => { setPicker(false); setPublication(item); }} />}
    {publication && <PlazaPublicationEditor candidate={publication} close={() => setPublication(undefined)} saved={() => {
      setPublication(undefined); setMode("mine"); refresh(); notify("知识已分享到广场");
    }} />}
  </section>;
}
