import { useEffect, useState } from "react";
import type { StorageUsage } from "../../packages/contracts/projects";
import { ConfirmDialog, SettingsRow, SettingsSection } from "./settings-ui";
import { InlineMessage, friendlyError, useFeedback } from "./feedback";
import { MaskIcon } from "./mask-icon";

function bytes(n: number) {
  return n >= 1024 ** 3
    ? (n / 1024 ** 3).toFixed(1) + " GB"
    : n >= 1024 ** 2
      ? (n / 1024 ** 2).toFixed(1) + " MB"
      : Math.ceil(n / 1024) + " KB";
}

/** 安装与发布暂存文件：打包箱图标，与设置行其它图标同一套 24 视框、1.7 描边参数。 */
function StagingIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3.5 19.5 7v9.2L12 20.5 4.5 16.2V7z" />
      <path d="M4.5 7 12 10.8 19.5 7" />
      <path d="M12 10.8v9.7" />
      <path d="M8.4 5.3 15.9 9" />
    </svg>
  );
}

export function StoragePanel() {
  const api = window.desk.projects;
  const { notify } = useFeedback();
  const [info, setInfo] = useState<StorageUsage>(),
    [busy, setBusy] = useState(false),
    [clearConfirmation, setClearConfirmation] = useState(false),
    [error, setError] = useState("");
  async function update(fn?: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setError("");
    try {
      const result = await fn?.();
      setInfo(await api.storage());
      if (done) notify(done);
      else if (typeof result === "number") notify("已释放 " + bytes(result));
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void update();
  }, []);
  return (
    <div className="project-storage settings-general">
      <SettingsSection title="任务文件" description="新任务成果的默认保存位置">
        <SettingsRow
          icon={<MaskIcon icon="sidebar/folder-expand" />}
          title="默认成果保存位置"
          description="未选择工作区的新任务，生成的文件默认保存到这里。"
          detail={
            <code className="settings-row-path" title={info?.root ?? ""}>
              {info?.root ?? "读取中…"}
            </code>
          }
          control={
            <>
              <button
                disabled={busy}
                onClick={() => void update(api.openDefault)}
              >
                打开文件夹
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  void update(
                    api.chooseDefault,
                    "新建任务将使用新位置，已有任务继续使用原位置。",
                  )
                }
              >
                更改位置
              </button>
            </>
          }
        />
      </SettingsSection>
      <SettingsSection title="应用存储" description="会话、记录与缓存占用的本地空间">
        <SettingsRow
          icon={<MaskIcon icon="settings/data-privacy" />}
          title="本地应用数据"
          description="存放会话、运行记录、专家、技能和设置。"
          detail={
            <code className="settings-row-path" title={info?.data ?? ""}>
              {info?.data ?? "读取中…"}
            </code>
          }
          control={
            <strong className="settings-row-value">
              {info ? bytes(info.applicationBytes) : "…"}
            </strong>
          }
        />
        <SettingsRow
          icon={<StagingIcon />}
          title="安装与发布暂存文件"
          description="清理上次退出后遗留的安装和发布暂存文件，以及专家卸载后保留的旧版本备份。"
          control={
            <>
              <strong className="settings-row-value">
                {info ? bytes(info.cacheBytes) : "计算中…"}
              </strong>
              <button disabled={busy} onClick={() => void update()}>
                刷新
              </button>
              <button
                disabled={busy || !info?.cacheBytes}
                onClick={() => setClearConfirmation(true)}
              >
                清理暂存文件
              </button>
            </>
          }
        />
      </SettingsSection>
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
      {clearConfirmation && <ConfirmDialog
        title="清理暂存文件？"
        description="将删除上次退出后遗留的安装、发布暂存文件及专家卸载后的旧版本备份，不影响任务文件和会话数据。"
        confirmLabel="确认清理"
        busy={busy}
        onCancel={() => { if (!busy) setClearConfirmation(false); }}
        onConfirm={() => void update(api.clearCache).then(() => setClearConfirmation(false))}
      />}
    </div>
  );
}
