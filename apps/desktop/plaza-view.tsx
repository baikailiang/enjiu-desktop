import { useEffect, useRef, useState } from "react";
import type { ConnectorAccount } from "../../packages/contracts";
import { plazaCategories, type PlazaCategory, type PlazaItem, type PlazaMode, type PlazaReference, type PlazaSort } from "../../packages/contracts/plaza";
import { PlazaDetail, PlazaPublicationEditor, PlazaPublishPicker } from "./plaza-detail";
import { EmptyState, InlineMessage, friendlyError, useFeedback } from "./feedback";
import { MaskIcon } from "./mask-icon";
import { SecuritySelect } from "./security-select";
import "./plaza.css";

type TopTab = "all" | "following" | "mine" | "favorites";
const topTabs: [TopTab, string][] = [
  ["all", "知识广场"], ["following", "我关注的"], ["mine", "我的投稿"], ["favorites", "我的收藏"],
];
const categories: Array<[PlazaCategory | "", string]> = [
  ["", "全部"], ...plazaCategories.map((name): [PlazaCategory, string] => [name, name]),
];

const api = window.desk.plaza;

export function PlazaPage(props: {
  account: ConnectorAccount | null;
  onLogin: () => void;
  onQuote: (reference: PlazaReference) => void;
}) {
  const { notify } = useFeedback();
  const [tab, setTab] = useState<TopTab>("all");
  const [category, setCategory] = useState<PlazaCategory | "">("");
  const [sort, setSort] = useState<PlazaSort>("latest");
  const [author, setAuthor] = useState<{ id: number; name: string }>();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<PlazaItem[]>([]);
  const [total, setTotal] = useState(0);
  const [detail, setDetail] = useState<PlazaItem>();
  const [picker, setPicker] = useState(false);
  const [publication, setPublication] = useState<{ id: number; title: string; description: string }>();
  const [favoritePending, setFavoritePending] = useState<number>();
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadedKey, setLoadedKey] = useState("");
  const [error, setError] = useState("");
  const fetching = useRef(0);
  const pageTop = useRef<HTMLElement>(null);

  function refresh() { setPage(1); setReload((value) => value + 1); }
  function submitSearch() { setQuery(search.trim()); setPage(1); }
  function setMode(value: TopTab) {
    setTab(value); setAuthor(undefined); setSearch(""); setQuery(""); setPage(1); setError(""); notify("");
  }
  function selectCategory(value: PlazaCategory | "") {
    setCategory(value); setAuthor(undefined); setPage(1); setError(""); notify("");
  }
  const requestMode: PlazaMode = tab;
  useEffect(() => {
    if (search.trim() === query) return;
    const timer = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 240);
    return () => clearTimeout(timer);
  }, [search, query]);
  useEffect(() => {
    if (!props.account) { setLoading(false); return; }
    const request = ++fetching.current;
    const key = [requestMode, category, sort, query, author?.id ?? "", reload].join("|");
    setLoading(true); setError("");
    if (page === 1) setItems([]);
    void api.list(requestMode, query, page, author?.id, category || undefined, sort).then((data) => {
      if (request !== fetching.current) return;
      setItems((rows) => page === 1 ? data.items : [...new Map([...rows, ...data.items].map((item) => [item.id, item])).values()]);
      setTotal(data.total);
      setLoadedKey(key);
    }).catch((cause) => {
      if (request !== fetching.current) return;
      setError(friendlyError(cause)); setLoadedKey(key);
    })
      .finally(() => { if (request === fetching.current) setLoading(false); });
    return () => { fetching.current++; };
  }, [props.account?.endpoint, props.account?.username, requestMode, category, sort, query, page, author?.id, reload]);

  const requestKey = [requestMode, category, sort, query, author?.id ?? "", reload].join("|");
  const busy = loading || (page === 1 && loadedKey !== requestKey);

  function patch(value: PlazaItem) {
    const update = (item: PlazaItem) => item.id === value.id ? value :
      item.authorId && item.authorId === value.authorId ? { ...item, following: value.following, followers: value.followers } : item;
    setItems((rows) => rows.map(update));
    if ((tab === "following" && !value.following) || (tab === "favorites" && !value.favorited))
      refresh();
  }
  async function toggleFavorite(item: PlazaItem) {
    if (favoritePending !== undefined) return;
    setFavoritePending(item.id); setError("");
    try {
      await api.favorite(item.id);
      const favorited = !item.favorited;
      patch({ ...item, favorited, favorites: Math.max(0, item.favorites + (favorited ? 1 : -1)) });
      notify(favorited ? "已收藏" : "已取消收藏");
    } catch (cause) { setError(friendlyError(cause)); }
    finally { setFavoritePending(undefined); }
  }
  function card(item: PlazaItem) {
    const version = item.version ? (/^v/i.test(item.version) ? item.version.toUpperCase() : "V" + item.version) : "";
    const authorLine = item.organization ? item.author + " · " + item.organization : item.author;
    const canQuote = item.referenceable !== false;
    return <article key={item.id} className="plaza-card" onClick={() => setDetail(item)}>
      <img className="plaza-card-decor" src="./illustrations/plaza-card-decor.png" alt="" draggable={false} />
      {canQuote && <span className="plaza-card-ribbon">可引用</span>}
      <button type="button" className="plaza-card-open" onClick={(event) => { event.stopPropagation(); setDetail(item); }}>
        <span className="plaza-card-title-row">
          <strong className="plaza-card-title">{item.title}</strong>
          {version && <span className="plaza-version-tag">{version}</span>}
        </span>
        {item.description && <span className="plaza-card-desc">{item.description}</span>}
      </button>
      <div className="plaza-card-divider" />
      <footer className="plaza-card-foot">
        <span className="plaza-card-author" title={authorLine}>
          <MaskIcon icon="composer/picker-expert" className="plaza-card-author-icon" />
          <span>{authorLine}</span>
        </span>
        <span className="plaza-card-actions">
          {!item.mine && (
            <button type="button" className={"plaza-card-fav" + (item.favorited ? " on" : "")}
              aria-label={(item.favorited ? "取消收藏 " : "收藏 ") + item.title} aria-pressed={item.favorited}
              title={item.favorited ? "取消收藏" : "收藏"} disabled={favoritePending !== undefined}
              onClick={(event) => { event.stopPropagation(); void toggleFavorite(item); }}>
              <MaskIcon icon={item.favorited ? "library/favorite-on" : "library/favorite-off"} className="plaza-card-fav-icon" />
            </button>
          )}
        </span>
      </footer>
    </article>;
  }

  return <section className="plaza-page" ref={pageTop} aria-label="知识广场">
    <header className="plaza-head">
      <h1 className="plaza-visually-hidden">知识广场</h1>
      {props.account && <nav className="plaza-top-tabs" role="tablist" aria-label="知识广场范围">
        {topTabs.map(([value, label]) => <button type="button" role="tab" key={value} className="plaza-top-tab"
          aria-selected={tab === value} onClick={() => setMode(value)}>{label}</button>)}
      </nav>}
      {props.account && <div className="plaza-head-actions">
        <form className="plaza-search" role="search" onSubmit={(event) => { event.preventDefault(); submitSearch(); }}>
          <MaskIcon icon="composer/picker-search" /><input type="search" aria-label="搜索知识、作者或适用场景"
            placeholder="搜索知识、作者或适用场景" value={search} maxLength={100} onChange={(event) => setSearch(event.target.value)} />
          {search && <button type="button" aria-label="清除搜索" onClick={() => { setSearch(""); setQuery(""); setPage(1); }}>×</button>}
        </form>
        <button type="button" className="plaza-primary plaza-publish-btn" onClick={() => setPicker(true)}>
          <MaskIcon icon="composer/composer-add" className="plaza-publish-icon" />
          发布知识
        </button>
      </div>}
    </header>
    {!props.account ? <EmptyState><b>登录后查看知识广场</b>
      <p>使用 Steplume 账号访问所在组织的知识分享。</p>
      <button type="button" className="plaza-primary" onClick={props.onLogin}>登录 Steplume 账号</button></EmptyState> : <>
      <div className="plaza-filters">
        <div className="plaza-category-tabs" role="group" aria-label="知识分类">
          {categories.map(([value, label]) => <button type="button" key={value || "all"}
            className={"plaza-category-chip" + (category === value ? " active" : "")}
            aria-pressed={category === value} onClick={() => selectCategory(value)}>{label}</button>)}
        </div>
        <SecuritySelect className="plaza-sort-select" label="排序方式" value={sort}
          options={[{ value: "latest", label: "最近发布" }, { value: "quotes", label: "最多引用" }, { value: "views", label: "最多浏览" }]}
          onChange={(next) => setSort(next as PlazaSort)} />
      </div>
      {author && <div className="plaza-section-head plaza-filter">
        <b>{author.name}的分享</b><button className="plaza-link" type="button" onClick={() => setMode("all")}>返回全部</button></div>}
      {error && <InlineMessage tone="error" action={{ label: "重试", onClick: refresh }}>{error}</InlineMessage>}
      {!error && !(busy && page === 1) && items.length > 0 && <>
        <div className="plaza-items">{items.map((item) => card(item))}</div>
        {total > items.length && <div className="plaza-more"><button type="button" disabled={busy}
          onClick={() => { setLoading(true); setPage((number) => number + 1); }}>{busy ? "加载中…" : "加载更多 · 还有 " + (total - items.length) + " 条"}</button></div>}
      </>}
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
