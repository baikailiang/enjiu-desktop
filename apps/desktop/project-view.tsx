import { useEffect, useState } from "react";
import type { StorageUsage } from "../../packages/contracts/projects";
import { SettingsRow, SettingsSection } from "./settings-ui";
import { InlineMessage, friendlyError, useFeedback } from "./feedback";

function bytes(n: number) {
  return n >= 1024 ** 3
    ? (n / 1024 ** 3).toFixed(1) + " GB"
    : n >= 1024 ** 2
      ? (n / 1024 ** 2).toFixed(1) + " MB"
      : Math.ceil(n / 1024) + " KB";
}

/** 与主侧栏图标同一套描边参数（24 视框、1.7 描边、圆角端点）。 */
function StorageIcon({ name }: { name: "folder" | "data" | "archive" }) {
  const paths = {
    folder: <path d="M3 19V5h6l2 2h10v12z" />,
    data: (
      <>
        <ellipse cx="12" cy="6.2" rx="7.4" ry="2.9" />
        <path d="M4.6 6.2v5.6c0 1.6 3.31 2.9 7.4 2.9s7.4-1.3 7.4-2.9V6.2" />
        <path d="M4.6 11.8v5.6c0 1.6 3.31 2.9 7.4 2.9s7.4-1.3 7.4-2.9v-5.6" />
      </>
    ),
    archive: (
      <>
        <path d="M12 3.5 20.5 8 12 12.5 3.5 8z" />
        <path d="m3.5 12 8.5 4.5 8.5-4.5" />
      </>
    ),
  } as const;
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
      {paths[name]}
    </svg>
  );
}

export function StoragePanel() {
  const api = window.desk.projects;
  const { notify } = useFeedback();
  const [info, setInfo] = useState<StorageUsage>(),
    [busy, setBusy] = useState(false),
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
          icon={<StorageIcon name="folder" />}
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
          icon={<StorageIcon name="data" />}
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
          icon={<StorageIcon name="archive" />}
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
                onClick={() => void update(api.clearCache)}
              >
                清理暂存文件
              </button>
            </>
          }
        />
      </SettingsSection>
      {error && <InlineMessage tone="error">{error}</InlineMessage>}
    </div>
  );
}
