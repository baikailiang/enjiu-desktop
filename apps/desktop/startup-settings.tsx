import { useEffect, useState } from "react";
import type { StartupSettings } from "../../packages/contracts";
import { friendlyError } from "./feedback";
import { SettingsRow, SettingsSection } from "./settings-ui";

export function StartupSettingsPanel() {
  const api = window.desk;
  const [state, setState] = useState<StartupSettings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void api.startup().then(value => {
      if (!cancelled) setState(value);
    }).catch(() => {
      if (!cancelled) setError("暂时无法读取开机自启设置，可以重新打开设置重试。");
    });
    return () => { cancelled = true; };
  }, [api]);

  async function toggle(enabled: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      setState(await api.setStartup(enabled));
    } catch (failure) {
      setError(friendlyError(failure, "未能修改开机自启设置。"));
      void api.startup().then(setState).catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  return <SettingsSection title="启动">
    <SettingsRow
      title="开机自启"
      description={!state
        ? "正在读取…"
        : state.supported
          ? "登录系统后自动启动 Steplume。"
          : "当前系统不支持开机自启。"}
      control={<label className="settings-switch">
        <input type="checkbox" checked={Boolean(state?.enabled)}
          disabled={!state?.supported || busy}
          onChange={event => void toggle(event.target.checked)} />
        <span>{state?.enabled ? "已开启" : "未开启"}</span>
      </label>}
    />
    {error && <p role="alert" className="settings-note">{error}</p>}
  </SettingsSection>;
}
