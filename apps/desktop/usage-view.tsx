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
const modelName = (provider: string, model: string) => model || provider || "未知模型";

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
      <StatCard label="累计调用" value={integer(totals.calls)} unit="次" />
      <StatCard label="总 Token" value={tokenNumber(totals.totalTokens)} unit="Token" accent
        title={integer(totals.totalTokens) + " Token"} />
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
              {item.model || item.provider || "未知模型"}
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

function EntryRow({ item }: { item: UsageEntry }) {
  return (
    <div className="usage-entry">
      <div className="usage-entry-main">
        <span className="usage-entry-model">{modelName(item.provider, item.model)}</span>
        <span className="usage-entry-time">{dateTime(item.at)}</span>
      </div>
      <div className="usage-entry-meta">
        <span title={integer(item.inputTokens) + " Token"}>输入 {tokenText(item.inputTokens)}</span>
        <span title={integer(item.outputTokens) + " Token"}>输出 {tokenText(item.outputTokens)}</span>
        <span title={integer(item.cacheRead + item.cacheWrite) + " Token"}>缓存 {tokenText(item.cacheRead + item.cacheWrite)}</span>
        <span title={integer(item.totalTokens) + " Token"}>合计 {tokenText(item.totalTokens)}</span>
      </div>
    </div>
  );
}

export function UsageView() {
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

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const [nextSummary, nextPage] = await Promise.all([
        api.usageSummary(),
        api.usagePage({ limit: PAGE_SIZE }),
      ]);
      setSummary(nextSummary);
      setPage(nextPage);
      setPageIndex(0);
      cursors.current = [undefined];
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }, [api]);

  useEffect(() => { void load(); }, [load]);

  const loadPage = async (index: number, before: number | undefined) => {
    if (!page || busy || index < 0) return;
    setBusy(true);
    setError("");
    try {
      const next = await api.usagePage({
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

  const exportUsage = async () => {
    setBusy(true);
    setError("");
    try {
      const ok = await api.usageExport();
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

  if (error) {
    return <div className="settings-message"><InlineMessage tone="error">{error}</InlineMessage></div>;
  }
  if (!summary || !page) {
    return <p className="memory-empty">正在读取用量…</p>;
  }
  const totalPages = Math.max(1, Math.ceil(page.total / PAGE_SIZE));

  return (
    <>
      <SettingsSection
        title="用量总览"
        actions={<button type="button" className="settings-action-btn" onClick={() => void load()} disabled={busy}>刷新</button>}
      >
        <TotalsPanel totals={summary.totals} />
      </SettingsSection>

      <SettingsSection
        title="按模型"
        description="按服务商与模型拆分"
        actions={
          summary.byModel.length ? (
            <div className="usage-view-toggle" role="group" aria-label="按模型展示方式">
              <button
                type="button"
                className={byModelView === "list" ? "on" : ""}
                aria-pressed={byModelView === "list"}
                onClick={() => setByModelView("list")}
              >
                列表
              </button>
              <button
                type="button"
                className={byModelView === "chart" ? "on" : ""}
                aria-pressed={byModelView === "chart"}
                onClick={() => setByModelView("chart")}
              >
                图表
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

      <SettingsSection
        title="消费明细"
        description={`共 ${integer(page.total)} 条记录`}
        actions={<button type="button" className="settings-action-btn" onClick={() => void exportUsage()} disabled={busy}>导出</button>}
      >
        {page.items.length ? (
          <>
            {page.items.map(item => <EntryRow key={item.seq} item={item} />)}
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
        ) : <EmptyState>暂无明细。每次模型调用会产生一条用量记录。</EmptyState>}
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
    </>
  );
}
