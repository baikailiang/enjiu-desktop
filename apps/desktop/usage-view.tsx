import { useCallback, useEffect, useState } from "react";
import type {
  UsageByModel,
  UsageEntry,
  UsagePage,
  UsageSummary,
  UsageTotals,
} from "../../packages/contracts";
import { EmptyState, InlineMessage, friendlyError, useFeedback } from "./feedback";
import { SettingsRow, SettingsSection } from "./settings-ui";

const integer = (value: number) => new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(value || 0);
const dateTime = (at: number) => {
  if (!at) return "—";
  try {
    return new Date(at).toLocaleString("zh-CN", { hour12: false });
  } catch { return "—"; }
};
const modelName = (provider: string, model: string) => provider && model ? provider + " / " + model : (model || provider || "未知模型");

// 按模型分配的配色（色点），循环取用，让不同模型在视觉上可区分
const MODEL_COLORS = [
  "#4c7df0", "#22a06b", "#e8842c", "#9a5fd8", "#d84b7c", "#0ea5b8", "#8a6d3b", "#5f6b7a",
];
const modelColor = (index: number) => MODEL_COLORS[index % MODEL_COLORS.length];

function StatCard({ label, value, hint, accent }: { label: string; value: string; hint?: string; accent?: boolean }) {
  return (
    <div className={"usage-stat-card" + (accent ? " accent" : "")}>
      <span className="usage-stat-label">{label}</span>
      <span className="usage-stat-value">{value}</span>
      {hint && <span className="usage-stat-hint">{hint}</span>}
    </div>
  );
}

function TotalsPanel({ totals }: { totals: UsageTotals }) {
  return (
    <div className="usage-stats">
      <StatCard label="累计调用" value={integer(totals.calls) + " 次"} />
      <StatCard label="总 Token" value={integer(totals.totalTokens)} accent />
      <StatCard label="输入 Token" value={integer(totals.inputTokens)} hint="未缓存输入" />
      <StatCard label="输出 Token" value={integer(totals.outputTokens)} />
      <StatCard label="缓存读取" value={integer(totals.cacheRead)} />
      <StatCard label="缓存写入" value={integer(totals.cacheWrite)} />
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
      description={`调用 ${integer(item.calls)} 次 · 输入 ${integer(item.inputTokens)} · 输出 ${integer(item.outputTokens)} · 缓存 ${integer(item.cacheRead + item.cacheWrite)}`}
      detail={
        <span className="usage-model-meta">
          <span className="usage-model-total">合计 {integer(item.totalTokens)} Token</span>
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

function EntryRow({ item }: { item: UsageEntry }) {
  return (
    <div className="usage-entry">
      <div className="usage-entry-main">
        <span className="usage-entry-model">{modelName(item.provider, item.model)}</span>
        <span className="usage-entry-time">{dateTime(item.at)}</span>
      </div>
      <div className="usage-entry-meta">
        <span>输入 {integer(item.inputTokens)}</span>
        <span>输出 {integer(item.outputTokens)}</span>
        <span>缓存 {integer(item.cacheRead + item.cacheWrite)}</span>
        <span>合计 {integer(item.totalTokens)}</span>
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

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const [nextSummary, nextPage] = await Promise.all([
        api.usageSummary(),
        api.usagePage({ limit: 50 }),
      ]);
      setSummary(nextSummary);
      setPage(nextPage);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }, [api]);

  useEffect(() => { void load(); }, [load]);

  const loadMore = async () => {
    if (!page?.next || busy) return;
    setBusy(true);
    try {
      const next = await api.usagePage({ before: page.next, limit: 50 });
      setPage(current => current ? {
        items: [...current.items, ...next.items],
        next: next.next,
        total: current.total,
      } : next);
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

  return (
    <>
      <SettingsSection
        title="用量总览"
        actions={<button type="button" className="settings-action-btn" onClick={() => void load()} disabled={busy}>刷新</button>}
      >
        <TotalsPanel totals={summary.totals} />
      </SettingsSection>

      <SettingsSection title="按模型" description="按服务商与模型拆分，不同颜色区分各模型。">
        {summary.byModel.length ? summary.byModel.map((item, index) => (
          <ModelRow key={item.provider + "\u0000" + item.model} item={item} index={index} />
        )) : <EmptyState>暂无用量。运行任务后这里会显示各模型的 Token 消耗。</EmptyState>}
      </SettingsSection>

      <SettingsSection
        title="消费明细"
        description={`共 ${integer(page.total)} 条记录。`}
        actions={<button type="button" className="settings-action-btn" onClick={() => void exportUsage()} disabled={busy}>导出</button>}
      >
        {page.items.length ? (
          <>
            {page.items.map(item => <EntryRow key={item.seq} item={item} />)}
            {page.next !== null && (
              <button type="button" className="settings-action-btn usage-load-more" onClick={() => void loadMore()} disabled={busy}>加载更多</button>
            )}
          </>
        ) : <EmptyState>暂无明细。每次模型调用会产生一条用量记录。</EmptyState>}
      </SettingsSection>

      <SettingsSection title="数据管理" description="用量记录保存在本地数据库中，导出为 JSONL 文件。">
        <SettingsRow
          title="清空用量记录"
          description="仅清空当前账号可见的用量记录。"
          control={
            clearConfirmation ? (
              <div className="memory-confirm usage-clear-confirm">
                <span>清空当前账号可见的全部用量记录？</span>
                <button type="button" className="quiet" disabled={busy} onClick={() => setClearConfirmation(false)}>取消</button>
                <button type="button" className="quiet memory-danger" disabled={busy} onClick={() => void clearAll()}>确认清空</button>
              </div>
            ) : (
              <button type="button" className="settings-action-btn danger" onClick={() => setClearConfirmation(true)} disabled={busy}>清空</button>
            )
          }
        />
      </SettingsSection>
    </>
  );
}
