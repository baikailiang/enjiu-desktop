import { useEffect, useState } from "react";
import type { FileOverwriteEntry } from "../../packages/contracts/file-protection";
import { EmptyState, InlineMessage, friendlyError, useFeedback } from "./feedback";
import { MaskIcon } from "./mask-icon";
import { SettingsRow, SettingsSection } from "./settings-ui";
import { SecurityRuleSettings } from "./security-policy-view";

const status: Record<FileOverwriteEntry["state"], string> = {
  pending: "处理中",
  prepared: "备份已保存，待核对写回状态",
  failed: "未写入",
  overwritten: "已覆盖 · 可恢复",
  deleted: "已删除 · 可恢复",
  restored: "已恢复",
};
const approval: Record<FileOverwriteEntry["approval"], string> = {
  pending: "未记录审批结果",
  approved: "本次操作已批准",
  denied: "未获批准",
  authorized: "本轮完全访问已授权",
};

export function SecurityCenter() {
  const api = window.desk;
  const { notify } = useFeedback();
  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<FileOverwriteEntry[]>();
  const [listError, setListError] = useState("");
  const [restoreError, setRestoreError] = useState("");
  const [restoring, setRestoring] = useState("");

  useEffect(() => {
    let current = true;
    let revision = 0;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      const request = ++revision;
      try {
        const result = await api.fileProtectionList(query);
        if (!current || request !== revision) return;
        setEntries(result);
        setListError("");
      } catch (error) {
        if (current && request === revision) setListError(friendlyError(error));
      }
    }
    void load();
    const unsubscribe = api.subscribe(() => {
      if (refresh) return;
      refresh = setTimeout(() => {
        refresh = undefined;
        void load();
      }, 120);
    });
    return () => {
      current = false;
      clearTimeout(refresh);
      unsubscribe();
    };
  }, [api, query]);

  async function restore(id: string, copy = false) {
    setRestoring(id);
    setRestoreError("");
    try {
      if (await (copy ? api.exportProtectedFile(id) : api.restoreProtectedFile(id)))
        notify(copy ? "已另存原版副本" : "已恢复原版");
    } catch (error) {
      setRestoreError(friendlyError(error));
    } finally {
      setRestoring("");
    }
  }

  return (
    <SecurityRuleSettings>
    <SettingsSection title="文件保护" description="文件覆盖与删除的备份记录">
      <SettingsRow
        title="文件覆盖与删除记录"
        description="记录 Steplume 文件工具的覆盖与删除，以及受限终端的文件写回。完全访问下的直接终端命令以操作审计为限。"
        detail={
          <label className="lib-search">
            <MaskIcon icon="composer/picker-search" />
            <input aria-label="搜索文件名或任务" placeholder="搜索文件名或任务" value={query}
              maxLength={200} onChange={event => {
                setEntries(undefined);
                setQuery(event.currentTarget.value);
              }} />
          </label>
        }
      />
      {restoreError && <SettingsRow title="恢复未完成" detail={<InlineMessage tone="error">{restoreError}</InlineMessage>} />}
      {listError ? <SettingsRow title="读取记录失败" detail={<InlineMessage tone="error">{listError}</InlineMessage>} />
        : !entries?.length && <EmptyState compact>{entries ? (query ? "没有匹配的覆盖记录" : "暂无文件覆盖记录") : "正在读取记录…"}</EmptyState>}
      {entries?.map(entry => (
        <SettingsRow key={entry.id}
          title={entry.path.split(/[\\/]/).at(-1) || entry.path}
          description={[entry.taskTitle, new Date(entry.at).toLocaleString(), approval[entry.approval], status[entry.state]].join(" · ")}
          detail={<>
            <code className="settings-row-path">{entry.path}</code>
            {entry.restoredAt && <small>恢复时间 {new Date(entry.restoredAt).toLocaleString()}</small>}
          </>}
          control={["overwritten", "deleted", "prepared", "restored"].includes(entry.state) && <>
            {entry.state !== "restored" && <button type="button" disabled={Boolean(restoring)} onClick={() => void restore(entry.id)}>
              恢复原版
            </button>}
            <button type="button" disabled={Boolean(restoring)} onClick={() => void restore(entry.id, true)}>
              另存副本
            </button>
          </>}
        />
      ))}
    </SettingsSection>
    </SecurityRuleSettings>
  );
}
