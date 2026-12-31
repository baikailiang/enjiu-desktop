import { useCallback, useEffect, useRef, useState } from "react";
import type {
  UsageByModel,
  UsageEntry,
  UsagePage,
  UsageSummary,
  UsageTotals,
} from "../../packages/contracts";
import { EmptyState, InlineMessage, friendlyError, useFeedback } from "./feedback";
import { ConfirmDialog, SettingsRow, SettingsSection } from "./settings-ui";

const integer = (value: number) => new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(value || 0);
/** token 使用 K / M / B / T 常用单位，较大数字也不会撑破卡片。 */
const tokenNumber = (value: number) => {
  const n = value || 0;
  const units = [
    { size: 1e12, suffix: "T" },
    { size: 1e9, suffix: "B" },
    { size: 1e6, suffix: "M" },
    { size: 1e3, suffix: "K" },
  ];
  const index = units.findIndex(item => n >= item.size);
  if (index === -1) return integer(n);
  const scaled = n / units[index].size;
  const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
  const fixed = scaled.toFixed(digits);
  const text = fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
  // 四舍五入到 1000K 这类边界时进位到更大单位。
  if (Number(text) >= 1000 && index > 0) {
    const bigger = n / units[index - 1].size;
    const biggerText = bigger.toFixed(2);
    return (biggerText.includes(".") ? biggerText.replace(/\.?0+$/, "") : biggerText) + units[index - 1].suffix;
  }
  return text + units[index].suffix;
};
const tokenText = (value: number) => `${tokenNumber(value)} Token`;
const PAGE_SIZE = 20;
const dateTime = (at: number) => {
  if (!at) return "—";
  try {
    return new Date(at).toLocaleString("zh-CN", { hour12: false });
  } catch { return "—"; }
};
const modelName = (provider: string, model: string) => model && provider ? `${model} · ${provider}` : model || provider || "未知模型";
const sourceNames = {
  task: "普通任务", expert: "专家任务", skill: "技能任务", scheduled: "定时任务", trial: "试运行", creation: "能力创建",
  team: "团队主任务", subagent: "团队子智能体", compaction: "上下文压缩", memory: "长期记忆", intent: "意图判断",
  "schedule-recognition": "识别定时计划", "security-review": "模型安全复核",
};
const outcomeNames = { completed: "完成", failed: "失败", interrupted: "中断", unknown: "状态未知" };

function localDay(day: string, offset = 0) {
  const date = day ? new Date(day + "T00:00:00") : new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + offset);
  return date;
}

function dateLabel(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// 按模型分配的配色（色点），循环取用，让不同模型在视觉上可区分
const MODEL_COLORS = [
  "#4c7df0", "#22a06b", "#e8842c", "#9a5fd8", "#d84b7c", "#0ea5b8", "#8a6d3b", "#5f6b7a",
];
const modelColor = (index: number) => MODEL_COLORS[index % MODEL_COLORS.length];

function StatCard({ label, value, unit, title, hint, accent }: {
  label: string;
  value: string;
  unit?: string;
  title?: string;
  hint?: string;
  accent?: boolean;
}) {
  return (
    <div className={"usage-stat-card" + (accent ? " accent" : "")}>
      <span className="usage-stat-label">{label}</span>
      <span className="usage-stat-value" title={title}>{value}{unit && <span className="usage-stat-unit">{unit}</span>}</span>
      {hint && <span className="usage-stat-hint">{hint}</span>}
    </div>
  );
}

function TotalsPanel({ totals }: { totals: UsageTotals }) {
  return (
    <div className="usage-stats">
      <StatCard label="调用次数" value={integer(totals.calls)} unit="次"
        hint={`失败、中断或状态未知 ${integer(totals.incompleteCalls)} 次`} />
      <StatCard label="总 Token" value={tokenNumber(totals.totalTokens)} unit="Token" accent
        title={integer(totals.totalTokens) + " Token"} hint={totals.unknownCalls ? `另有 ${integer(totals.unknownCalls)} 次用量未知` : undefined} />
      <StatCard label="输入 Token" value={tokenNumber(totals.inputTokens)} unit="Token" hint="未缓存输入"
        title={integer(totals.inputTokens) + " Token"} />
      <StatCard label="输出 Token" value={tokenNumber(totals.outputTokens)} unit="Token"
        title={integer(totals.outputTokens) + " Token"} />
      <StatCard label="缓存读取" value={tokenNumber(totals.cacheRead)} unit="Token"
        title={integer(totals.cacheRead) + " Token"} />
      <StatCard label="缓存写入" value={tokenNumber(totals.cacheWrite)} unit="Token"
        title={integer(totals.cacheWrite) + " Token"} />
    </div>
  );
}

function ModelRow({ item, index }: { item: UsageByModel; index: number }) {
  const color = modelColor(index);
  const inputShare = item.totalTokens > 0 ? Math.round((item.inputTokens / item.totalTokens) * 100) : 0;
  const outputShare = item.totalTokens > 0 ? Math.round((item.outputTokens / item.totalTokens) * 100) : 0;
  return (
    <SettingsRow
      title={
        <span className="usage-model-title">
          <span className="usage-model-dot" style={{ background: color }} />
          {modelName(item.provider, item.model)}
        </span>
      }
      description={`调用 ${integer(item.calls)} 次 · 输入 ${tokenText(item.inputTokens)} · 输出 ${tokenText(item.outputTokens)} · 缓存 ${tokenText(item.cacheRead + item.cacheWrite)}`}
      detail={
        <span className="usage-model-meta">
          <span className="usage-model-total" title={integer(item.totalTokens) + " Token"}>合计 {tokenText(item.totalTokens)}</span>
          <span className="usage-model-bars">
            <span className="usage-bar-track">
              <span className="usage-bar usage-bar-input" style={{ width: inputShare + "%", background: color }} title={"输入 " + inputShare + "%"} />
            </span>
            <span className="usage-bar-track">
              <span className="usage-bar usage-bar-output" style={{ width: outputShare + "%", background: color }} title={"输出 " + outputShare + "%"} />
            </span>
          </span>
        </span>
      }
    />
  );
}

/** 图表视图：环形占比图 + 图例。扇区颜色与列表色点一致。 */
function DonutChart({ items, total }: { items: UsageByModel[]; total: number }) {
  const circumference = 2 * Math.PI * 60;
  let consumed = 0;
  return (
    <div className="usage-chart-top">
      <svg className="usage-donut" viewBox="0 0 168 168" role="img" aria-label="各模型 Token 占比环形图">
        <g transform="rotate(-90 84 84)" fill="none" strokeWidth="21">
          {items.map((item, index) => {
            const ratio = total > 0 ? item.totalTokens / total : 0;
            const length = ratio * circumference;
            const offset = -consumed;
            consumed += length;
            return (
              <circle
                key={item.provider + "\u0000" + item.model}
                cx="84"
                cy="84"
                r="60"
                stroke={modelColor(index)}
                strokeDasharray={`${length} ${circumference}`}
                strokeDashoffset={offset}
              />
            );
          })}
        </g>
        <text x="84" y="77" textAnchor="middle" className="usage-donut-label">总 Token</text>
        <text x="84" y="97" textAnchor="middle" className="usage-donut-value">{tokenNumber(total)}</text>
      </svg>
      <div className="usage-donut-legend">
        {items.map((item, index) => {
          const share = total > 0 ? (item.totalTokens / total) * 100 : 0;
          return (
            <div className="usage-legend-item" key={item.provider + "\u0000" + item.model}>
              <span className="usage-legend-dot" style={{ background: modelColor(index) }} />
              <span className="usage-legend-name" title={modelName(item.provider, item.model)}>
                {modelName(item.provider, item.model)}
              </span>
              <span className="usage-legend-share">{share >= 10 ? share.toFixed(0) : share.toFixed(1)}%</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 图表视图：每个模型的 Token 构成堆叠条。四类用同一色相的不同透明度区分，越浅表示占比越小。 */
const STACK_PARTS = [
  { label: "输入", opacity: 1 },
  { label: "输出", opacity: 0.75 },
  { label: "缓存读", opacity: 0.5 },
  { label: "缓存写", opacity: 0.32 },
] as const;

function StackedBars({ items }: { items: UsageByModel[] }) {
  return (
    <div className="usage-stack">
      {items.map((item, index) => {
        const color = modelColor(index);
        const total = item.totalTokens > 0 ? item.totalTokens : 1;
        const values: Record<string, number> = {
          输入: item.inputTokens,
          输出: item.outputTokens,
          缓存读: item.cacheRead,
          缓存写: item.cacheWrite,
        };
        const parts = STACK_PARTS
          .map(part => ({ ...part, value: values[part.label] || 0 }))
          .filter(part => part.value > 0);
        return (
          <div className="usage-stack-row" key={item.provider + "\u0000" + item.model}>
            <span className="usage-stack-name" title={modelName(item.provider, item.model)}>
              {modelName(item.provider, item.model)}
            </span>
            <span className="usage-stack-track">
              {parts.map(part => (
                <span
                  key={part.label}
                  className="usage-stack-seg"
                  style={{ width: (part.value / total) * 100 + "%", background: color, opacity: part.opacity }}
                  title={`${part.label} ${tokenText(part.value)}`}
                />
              ))}
            </span>
            <span className="usage-stack-total" title={integer(item.totalTokens) + " Token"}>{tokenText(item.totalTokens)}</span>
          </div>
        );
      })}
    </div>
  );
}

function EntryRow({ item, openSession }: { item: UsageEntry; openSession?: () => void }) {
  return (
    <div className="usage-entry">
      <div className="usage-entry-main">
        <span className="usage-entry-model">{modelName(item.provider, item.model)}</span>
        <span className="usage-entry-time">{dateTime(item.at)}</span>
      </div>
      <div className="usage-entry-meta">
        <span>{sourceNames[item.source]} · {outcomeNames[item.outcome]}</span>
        {item.title && (openSession ? <button className="usage-session-link" type="button" onClick={openSession}>{item.title}</button> : <span>{item.title}</span>)}
      </div>
      <div className="usage-entry-meta">
        {item.breakdown && <>
          <span title={integer(item.inputTokens) + " Token"}>输入 {tokenText(item.inputTokens)}</span>
          <span title={integer(item.outputTokens) + " Token"}>输出 {tokenText(item.outputTokens)}</span>
          <span title={integer(item.cacheRead) + " Token"}>缓存读 {tokenText(item.cacheRead)}</span>
          <span title={integer(item.cacheWrite) + " Token"}>缓存写 {tokenText(item.cacheWrite)}</span>
        </>}
        {item.measured ? <span title={integer(item.totalTokens) + " Token"}>合计 {tokenText(item.totalTokens)}</span>
          : <span>用量未知</span>}
      </div>
    </div>
  );
}

function Trend({ days }: { days: UsageSummary["byDay"] }) {
  const values = new Map(days.map(row => [row.day, row]));
  const earliest = days[0]?.day;
  const latest = days.at(-1)?.day;
  if (!earliest || !latest || !days.length) return <EmptyState>暂无用量记录。</EmptyState>;
  const end = localDay(latest);
  const start = Math.max(+localDay(earliest), +localDay(latest, -30));
  const visible: UsageSummary["byDay"] = [];
  for (const date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) {
    const day = dateLabel(date);
    visible.push(values.get(day) ?? { day, calls: 0, totalTokens: 0 });
  }
  const maximum = Math.max(1, ...visible.map(row => row.totalTokens));
  return <>
    <div className="usage-trend" role="list" aria-label="每天的 Token 用量，最多显示最近 31 天">
      {visible.map(row => <div role="listitem" key={row.day} tabIndex={0} aria-label={`${row.day}，${integer(row.totalTokens)} Token，${row.calls} 次调用`}
        title={`${row.day} · ${integer(row.totalTokens)} Token · ${row.calls} 次调用`}>
        <span style={{ height: `${Math.round(row.totalTokens * 100 / maximum)}%` }} />
      </div>)}
    </div>
    <div className="usage-trend-axis"><span>{visible[0]?.day}</span><span>{visible.at(-1)?.day}</span></div>
  </>;
}

export function UsageView({ sessionIds, onOpenSession }: { sessionIds: ReadonlySet<string>; onOpenSession: (id: string) => void }) {
  const api = window.desk;
  const { notify } = useFeedback();
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [page, setPage] = useState<UsagePage | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [clearConfirmation, setClearConfirmation] = useState(false);
  const [byModelView, setByModelView] = useState<"list" | "chart">("chart");
  const [pageIndex, setPageIndex] = useState(0);
  const cursors = useRef<Array<number | undefined>>([undefined]);
  const loadId = useRef(0);

  const load = useCallback(async () => {
    const id = ++loadId.current;
    setBusy(true);
    setError("");
    try {
      const nextSummary = await api.usageSummary();
      const nextPage = await api.usagePage({ through: nextSummary.through, limit: PAGE_SIZE });
      if (id !== loadId.current) return;
      setSummary(nextSummary);
      setPage(nextPage);
      setPageIndex(0);
      cursors.current = [undefined];
    } catch (e) {
      if (id === loadId.current) setError(friendlyError(e));
    } finally {
      if (id === loadId.current) setBusy(false);
    }
  }, [api]);

  useEffect(() => { void load(); }, [load]);

  const loadPage = async (index: number, before: number | undefined) => {
    if (!summary || !page || busy || index < 0) return;
    setBusy(true);
    setError("");
    try {
      const next = await api.usagePage({
        through: summary.through,
        limit: PAGE_SIZE,
        ...(before === undefined ? {} : { before }),
      });
      cursors.current[index] = before;
      setPage(next);
      setPageIndex(index);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const exportUsage = async (format: "csv" | "jsonl") => {
    if (!summary) return;
    setBusy(true);
    setError("");
    try {
      const ok = await api.usageExport({ through: summary.through }, format);
      if (ok) notify("用量明细已导出");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const clearAll = async () => {
    setBusy(true);
    setError("");
    try {
      const removed = await api.clearUsage();
      setClearConfirmation(false);
      notify("已清空 " + removed + " 条用量记录");
      await load();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil((page?.total ?? 0) / PAGE_SIZE));
  const openSession = (id: string) => sessionIds.has(id) ? () => onOpenSession(id) : undefined;

  return (
    <>
      <SettingsSection
        title="用量总览"
        actions={<button type="button" className="settings-action-btn" onClick={() => void load()} disabled={busy}>刷新</button>}
      >
        {error && <InlineMessage tone="error">{error}</InlineMessage>}
        {summary && <TotalsPanel totals={summary.totals} />}
        {!summary && !error && <p className="memory-empty">正在读取用量…</p>}
      </SettingsSection>
      {summary && page && <>
      <SettingsSection title="每日用量">
        <Trend days={summary.byDay} />
      </SettingsSection>

      <SettingsSection
        title="按模型"
        actions={
          summary.byModel.length ? (
            <div className="usage-view-toggle" role="group" aria-label="按模型展示方式">
              <button
                type="button"
                className={byModelView === "list" ? "on" : ""}
                aria-pressed={byModelView === "list"}
                onClick={() => setByModelView("list")}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
                  strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M8.5 6h11M8.5 12h11M8.5 18h11" />
                  <path d="M4 6h.01M4 12h.01M4 18h.01" strokeWidth="2.4" />
                </svg>
                <span>列表</span>
              </button>
              <button
                type="button"
                className={byModelView === "chart" ? "on" : ""}
                aria-pressed={byModelView === "chart"}
                onClick={() => setByModelView("chart")}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
                  strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-9-9v9z" />
                  <path d="M15.5 3.4A9 9 0 0 1 20.6 8.5h-5.1z" />
                </svg>
                <span>图表</span>
              </button>
            </div>
          ) : undefined
        }
      >
        {!summary.byModel.length ? (
          <EmptyState>暂无用量。运行任务后这里会显示各模型的 Token 消耗。</EmptyState>
        ) : byModelView === "chart" ? (
          <div className="usage-chart">
            <DonutChart items={summary.byModel} total={summary.totals.totalTokens} />
            <StackedBars items={summary.byModel} />
          </div>
        ) : (
          summary.byModel.map((item, index) => (
            <ModelRow key={item.provider + "\u0000" + item.model} item={item} index={index} />
          ))
        )}
      </SettingsSection>

      {summary.bySource.length > 0 && <SettingsSection title="按调用来源">
        {summary.bySource.map(item => <SettingsRow key={item.source} title={sourceNames[item.source]}
          detail={`${integer(item.calls)} 次 · ${tokenText(item.totalTokens)}`} />)}
      </SettingsSection>}
      {summary.bySession.length > 0 && <SettingsSection title="会话用量排行" description="最多显示用量最高的十个会话。">
        {summary.bySession.map(item => <SettingsRow key={item.session} title={openSession(item.session)
          ? <button type="button" className="usage-session-link" onClick={openSession(item.session)}>{item.title}</button> : item.title}
          detail={`${integer(item.calls)} 次 · ${tokenText(item.totalTokens)}`} />)}
      </SettingsSection>}

      <SettingsSection
        title="消费明细"
        description={`共 ${integer(page.total)} 条记录`}
        actions={<div className="usage-actions">
          <button type="button" className="settings-action-btn" onClick={() => void exportUsage("csv")} disabled={busy || !page.total}>导出 CSV</button>
          <button type="button" className="settings-action-btn" onClick={() => void exportUsage("jsonl")} disabled={busy || !page.total}>导出 JSONL</button>
        </div>}
      >
        {page.items.length ? (
          <>
            {page.items.map(item => <EntryRow key={item.seq} item={item} openSession={openSession(item.session)} />)}
            <div className="usage-pagination" aria-label="消费明细分页">
              <span className="usage-page-info">第 {pageIndex + 1} / {totalPages} 页</span>
              <button type="button" className="settings-action-btn"
                onClick={() => void loadPage(pageIndex - 1, cursors.current[pageIndex - 1])}
                disabled={busy || pageIndex === 0}>上一页</button>
              <button type="button" className="settings-action-btn"
                onClick={() => { if (page.next !== null) void loadPage(pageIndex + 1, page.next); }}
                disabled={busy || page.next === null || pageIndex + 1 >= totalPages}>下一页</button>
            </div>
          </>
        ) : <EmptyState>暂无用量明细。</EmptyState>}
      </SettingsSection>

      <SettingsSection title="数据管理">
        <SettingsRow
          title="清空用量记录"
          control={
            <button type="button" className="settings-action-btn danger" onClick={() => setClearConfirmation(true)} disabled={busy}>清空</button>
          }
        />
      </SettingsSection>
      {clearConfirmation && <ConfirmDialog
        title="清空用量记录？"
        description="将清空当前账号可见的全部用量记录，清空后无法恢复。"
        busy={busy}
        onCancel={() => setClearConfirmation(false)}
        onConfirm={() => void clearAll()}
      />}
      </>}
    </>
  );
}
