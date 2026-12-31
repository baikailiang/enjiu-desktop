import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CapabilityCatalog, ConnectorPluginInfo, Workspace } from "../../packages/contracts";
import type { ScheduleDraft, ScheduleOptions, ScheduleTemplate } from "../../packages/contracts/schedule";
import { beijingDate, nextScheduleAt, scheduleFrequency, validScheduleDates } from "../../packages/agent-engine/schedule-time";
import { TokenInput } from "./composer";
import { InlineMessage, friendlyError } from "./feedback";
import { MaskIcon } from "./mask-icon";
import { SecuritySelect } from "./security-select";

export const frequencyOptions = [
  ["daily", "每天"], ["workday", "每个工作日"], ["weekly", "每周"], ["biweekly", "每两周"],
  ["monthly", "每月"], ["semester", "每学期"], ["interval", "每隔若干天"], ["once", "仅执行一次"],
] as const;

const weekNames = "日一二三四五六";
type PickerGroup = "资料" | "专家" | "技能" | "连接器";
const pickerGroups = ["资料", "专家", "技能", "连接器"] as const;
export const beijingTime = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Shanghai",
});

function PickerGlyph(props: { kind: PickerGroup | "文件" | "文件夹" | "失效" }) {
  return <span className={"schedule-picker-glyph" + (props.kind === "失效" ? " warn" : "")} aria-hidden="true">
    <svg viewBox="0 0 16 16">
      {(props.kind === "资料" || props.kind === "文件夹") && <path d="M2.2 5.1c0-.7.6-1.3 1.3-1.3h2.1l1.2 1.4h5.7c.7 0 1.3.6 1.3 1.3v4.7c0 .7-.6 1.3-1.3 1.3H3.5c-.7 0-1.3-.6-1.3-1.3V5.1Z" />}
      {props.kind === "文件" && <><path d="M4.6 2.7h4.3l2.5 2.5v8.1H4.6z" /><path d="M8.9 2.7v2.5h2.5" /></>}
      {props.kind === "专家" && <><circle cx="8" cy="5.5" r="2.4" /><path d="M3.6 13c.5-2.1 2.3-3.4 4.4-3.4s3.9 1.3 4.4 3.4" /></>}
      {props.kind === "技能" && <path d="M8 2.5l1.5 3.3 3.3 1.5-3.3 1.5L8 12.1 6.5 8.8 3.2 7.3l3.3-1.5L8 2.5Z" />}
      {props.kind === "连接器" && <><path d="M6.1 2.7v2.6M9.9 2.7v2.6" /><rect x="3.7" y="5.3" width="8.6" height="4.2" rx="1.7" /><path d="M8 9.5v3.4" /></>}
      {props.kind === "失效" && <><path d="M8 2.8 13.6 12.6H2.4L8 2.8Z" /><path d="M8 6.6v2.6M8 11.2v.1" /></>}
    </svg>
  </span>;
}
export function fillSchedule(template: ScheduleTemplate, base: ScheduleDraft): ScheduleDraft {
  return { ...base, ...template.draft, startsOn: beijingDate(Date.now()), workspace: template.draft.workspace ?? base.workspace,
    name: template.name, connectorSelections: undefined };
}

export function ScheduleDialog(props: { title: string; close: () => void; children: ReactNode; wide?: boolean; blocked?: boolean; side?: boolean; hideTitle?: boolean }) {
  const panel = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = panel.current;
    if (element && !element.open) element.showModal();
  }, []);
  return <dialog ref={panel} className={"schedule-dialog" + (props.wide ? " wide" : "") + (props.side ? " side" : "") + (props.hideTitle ? " hide-title" : "")} aria-label={props.title}
    onCancel={(event) => { event.preventDefault(); if (!props.blocked) props.close(); }}
    onClick={(event) => { if (event.target === event.currentTarget && !props.blocked) props.close(); }}>
    <section>
      <header className="schedule-dialog-head">{!props.hideTitle && <h2>{props.title}</h2>}
        <button type="button" className="schedule-close" aria-label="关闭" disabled={props.blocked} onClick={props.close}>×</button>
      </header>
      {props.children}
    </section>
  </dialog>;
}

export function RunOptions(props: { value: ScheduleOptions; change: (value: ScheduleOptions) => void; part?: "switches" | "advanced" }) {
  const value = props.value;
  return <>
    {props.part !== "advanced" && <>
    <label className="schedule-switch"><span><b>完成后通知</b><small>结果保留在执行记录中，可接收桌面通知。</small></span>
      <input type="checkbox" checked={value.notify} onChange={(event) => props.change({ ...value, notify: event.target.checked })} /></label>
    <label className="schedule-switch"><span><b>产出需确认后归档</b><small>确认前可在执行详情预览。</small></span>
      <input type="checkbox" checked={value.confirm} onChange={(event) => props.change({ ...value, confirm: event.target.checked })} /></label>
    </>}
    {props.part !== "switches" && <div className="schedule-options">
      <div className="schedule-option-row"><span>失败重试</span>
        <SecuritySelect className="schedule-form-select schedule-option-select" label="失败重试" value={String(value.retries)}
          options={[0, 1, 2, 3].map((count) => ({ value: String(count), label: count ? "重试 " + count + " 次" : "不重试" }))}
          onChange={(next) => props.change({ ...value, retries: Number(next) })} /></div>
      <div className="schedule-option-row"><span>保留产出份数</span>
        <SecuritySelect className="schedule-form-select schedule-option-select" label="保留产出份数" value={String(value.retention)}
          options={[6, 12, 24, 30, 50, 0].map((count) => ({ value: String(count), label: count ? "最近 " + count + " 份" : "全部保留" }))}
          onChange={(next) => props.change({ ...value, retention: Number(next) })} /></div>
      <div className="schedule-option-row"><span>执行策略</span>
        <SecuritySelect className="schedule-form-select schedule-option-select" label="执行策略" value={value.intensity}
          options={[{ value: "standard", label: "标准" }, { value: "deep", label: "深度核对" }]}
          onChange={(next) => props.change({ ...value, intensity: next as ScheduleOptions["intensity"] })} /></div>
      <label className="schedule-switch schedule-option-switch">
        <span><b>单次重试用尽后暂停计划</b><small>重试用尽仍失败时立即暂停；关闭则连续失败 3 次后暂停。</small></span>
        <input type="checkbox" checked={value.failurePause}
          onChange={(event) => props.change({ ...value, failurePause: event.target.checked })} />
      </label>
    </div>}
  </>;
}

export function ScheduleEditor(props: {
  projects?: import("../../packages/contracts/projects").Project[];
  seed: ScheduleDraft; title: string; catalog?: CapabilityCatalog; workspaces: Workspace[]; connectorPlugins?: ConnectorPluginInfo[];
  defaults: ScheduleOptions; focusLimit?: boolean; executedCount?: number; recognitionNotes?: string[];
  close: () => void; save: (draft: ScheduleDraft) => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => {
    const { browseConnector: _browse, documents: _documents, connectorBinding: _binding, ...draft } =
      props.seed as ScheduleDraft & { browseConnector?: boolean; documents?: unknown[]; connectorBinding?: string };
    return draft;
  });
  const [version, setVersion] = useState(0);
  const [group, setGroup] = useState<PickerGroup | null>(null);
  const [query, setQuery] = useState("");
  const [extraWorkspace, setExtraWorkspace] = useState<Workspace>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [today] = useState(Date.now);
  useEffect(() => {
    if (!group) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".schedule-picker, .schedule-prompt-tools")) return;
      setGroup(null);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [group]);
  const exhausted = draft.validity === "count" && typeof props.executedCount === "number" &&
    draft.limit !== undefined && draft.limit <= props.executedCount;
  const overwrite = <K extends keyof ScheduleDraft>(key: K, value: ScheduleDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const experts = props.catalog?.experts.filter((item) => item.hired) ?? [];
  const expert = experts.find((item) => item.id === draft.expertId);
  const skillList = props.catalog?.skills.filter((item) => item.installed) ?? [];
  const workspaces = [...props.workspaces, ...extraWorkspace && !props.workspaces.some((item) => item.id === extraWorkspace.id) ? [extraWorkspace] : []]
    .filter((item) => item.kind !== "ask");
  const includes = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase());
  let next: number | undefined;
  try { validScheduleDates(draft); next = nextScheduleAt(draft, today); } catch {}
  const chips = [
    ...workspaces.filter((item) => item.id === draft.workspace).map((item) => ({
      key: item.id, label: item.root.split(/[\\/]/).at(-1) || item.root, onRemove: () => overwrite("workspace", undefined),
    })),
    ...(draft.files ?? []).map((file, index) => ({ key: file.path, label: file.name,
      onRemove: () => setDraft((current) => ({ ...current, files: current.files?.filter((_, position) => position !== index) })) })),
    ...draft.skills.map((id) => ({ key: id, label: skillList.find((item) => item.id === id)?.name ?? id,
      onRemove: () => setDraft((current) => ({ ...current, skills: current.skills.filter((entry) => entry !== id) })) })),
  ];
  async function folder() {
    setError("");
    try {
      const id = await window.desk.workspace();
      if (!id) return;
      setExtraWorkspace((await window.desk.state()).workspaces.find((item) => item.id === id));
      overwrite("workspace", id);
      setGroup(null);
    } catch (cause) { setError(friendlyError(cause)); }
  }
  async function pickFiles() {
    setError("");
    try {
      const picked = await window.desk.pickScheduleFiles();
      if (!picked.length) return;
      setDraft((current) => {
        const files = [...(current.files ?? [])];
        for (const item of picked)
          if (files.length < 20 && !files.some((file) => file.path === item.path)) files.push(item);
        return { ...current, files };
      });
      setGroup(null);
    } catch (cause) { setError(friendlyError(cause)); }
  }
  async function save() {
    if (busy) return;
    setBusy(true); setError("");
    try { await props.save(draft); } catch (cause) { setError(friendlyError(cause)); } finally { setBusy(false); }
  }
  return <>
    <ScheduleDialog title={props.title} close={props.close} blocked={busy} wide>
      <form className="schedule-editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label><b>计划名称</b><input required maxLength={60} placeholder="例如：每周教研动态简报" value={draft.name}
          onChange={(event) => overwrite("name", event.target.value)} /></label>
        <div className="schedule-field-group"><b>关联工作区（可选）</b>
          <SecuritySelect className="schedule-form-select" label="关联工作区" value={draft.projectId ?? ""}
            options={[{ value: "", label: "请选择工作区" }, ...(props.projects?.filter(p => p.status === "active" || p.id === draft.projectId).map(p => ({ value: p.id, label: p.name })) ?? [])]}
            onChange={(next) => overwrite("projectId", next || undefined)} /></div>
        {props.projects?.filter(p=>p.id===draft.projectId).map(p=><small key={p.id}>可读目录：{[p.root,...p.folders.map(f=>f.path)].join("、")} · 成果：{p.root} / Steplume 成果</small>)}
        {props.recognitionNotes?.map(note => <InlineMessage tone="warning" className="schedule-recognition-note" key={note}>{note}</InlineMessage>)}
        <div className="schedule-editor-label"><b>工作内容</b></div>
        <div className="schedule-prompt">
          <TokenInput value={draft.prompt} chips={chips} version={version} placeholder="描述要检查的资料、要完成的工作和期望的产出"
            onChange={(value) => overwrite("prompt", value)} onSubmit={() => { if (draft.name.trim() && draft.prompt.trim()) void save(); }} />
          <div className="schedule-prompt-tools">
            <button type="button" className="schedule-tools-add" aria-label="添加资料、专家、技能或连接器"
              aria-expanded={Boolean(group)} onClick={() => { setGroup(group ? null : "资料"); setQuery(""); }}>＋</button>
            {expert && <span className="schedule-tool">
              <button type="button" className="schedule-tool-name" onClick={() => { setGroup("专家"); setQuery(""); }}>{expert.name}</button>
              <button type="button" className="schedule-tool-remove" aria-label={"移除专家 " + expert.name} title="移除专家"
                onClick={() => overwrite("expertId", "")}>×</button>
            </span>}
            {draft.connectorSelections?.map(selection => {
              const name = props.connectorPlugins?.find(item => item.slug === selection.slug)?.displayName ?? selection.slug;
              return <span className="schedule-tool" key={selection.slug}>
                <button type="button" className="schedule-tool-name" title={selection.tools?.join("、") || "全部工具"}
                  onClick={() => { setGroup("连接器"); setQuery(name); }}>{name}</button>
                <button type="button" className="schedule-tool-remove" aria-label={"移除连接器 " + name} title="移除连接器"
                  onClick={() => overwrite("connectorSelections", draft.connectorSelections?.filter(item => item.slug !== selection.slug))}>×</button>
              </span>;
            })}
          </div>
          {group && <div className="schedule-picker" role="dialog" aria-label="添加资料、专家、技能或连接器">
            <div className="schedule-picker-tabs">{pickerGroups.map((item) => <button type="button" key={item}
              aria-pressed={group === item} onClick={() => { setGroup(item); setQuery(""); }}>{item}</button>)}</div>
            <div className="schedule-picker-search">
              <MaskIcon icon="composer/picker-search" />
              <input aria-label={"搜索" + group} placeholder={"搜索" + group} value={query} onChange={(event) => setQuery(event.target.value)} />
            </div>
            <div className="schedule-picker-list">
              {group === "资料" && <>
                <button type="button" className="schedule-picker-item" onClick={() => void pickFiles()}>
                  <PickerGlyph kind="文件" /><span className="schedule-picker-name">选择本地文件</span>
                </button>
                <button type="button" className="schedule-picker-item" onClick={() => void folder()}>
                  <PickerGlyph kind="文件夹" /><span className="schedule-picker-name">选择文本文件夹</span>
                </button>
                {workspaces.filter((item) => includes(item.root)).map((item) => <button type="button" className="schedule-picker-item"
                  key={item.id} title={item.root} aria-pressed={draft.workspace === item.id}
                  onClick={() => { overwrite("workspace", item.id); setGroup(null); }}>
                  <PickerGlyph kind="文件夹" /><span className="schedule-picker-name">{item.root}</span>
                </button>)}
              </>}
              {group === "专家" && (experts.length ? experts.filter((item) => includes(item.name)).map((item) =>
                <button type="button" className="schedule-picker-item" key={item.id} aria-pressed={draft.expertId === item.id} onClick={() => {
                  setDraft((current) => ({ ...current, expertId: item.id })); setGroup(null);
                }}><PickerGlyph kind="专家" /><span className="schedule-picker-name">{item.name}</span></button>)
                : <p className="schedule-picker-empty">还没有可用专家，请先在「能力扩展」中启用。</p>)}
              {group === "技能" && (skillList.length ? skillList.filter((item) => includes(item.name)).map((item) =>
                <button type="button" className="schedule-picker-item" key={item.id} aria-pressed={draft.skills.includes(item.id)}
                  onClick={() => overwrite("skills", draft.skills.includes(item.id) ? draft.skills.filter((id) => id !== item.id) : [...draft.skills, item.id])}>
                  <PickerGlyph kind="技能" /><span className="schedule-picker-name">{item.name}</span>
                </button>)
                : <p className="schedule-picker-empty">当前暂无可选技能。</p>)}
              {group === "连接器" && (() => {
                const connectors = (props.connectorPlugins ?? []).filter(item => item.enabled &&
                  (item.status === "已连接" || draft.connectorSelections?.some(selection => selection.slug === item.slug)));
                return <>
                  {connectors.filter(item => includes(item.displayName)).flatMap(item => {
                    const chosen = draft.connectorSelections?.find(selection => selection.slug === item.slug && selection.version === item.version);
                    if (!item.scheduledTools?.length) {
                      const selected = Boolean(chosen && !chosen.tools?.length);
                      return [<button type="button" className="schedule-picker-item" key={item.slug + "/all"} aria-pressed={selected}
                        onClick={() => {
                          const other = (draft.connectorSelections ?? []).filter(selection => selection.slug !== item.slug);
                          overwrite("connectorSelections", selected ? other : [...other, { slug: item.slug, version: item.version, tools: [] }]);
                        }}>
                        <PickerGlyph kind="连接器" /><span className="schedule-picker-name">{item.displayName}</span>
                        <span className="schedule-picker-tag">全部工具</span></button>];
                    }
                    return item.scheduledTools.map(tool => {
                      const selected = Boolean(chosen?.tools?.includes(tool));
                      return <button type="button" className="schedule-picker-item" key={item.slug + "/" + tool} aria-pressed={selected} onClick={() => {
                        const other = (draft.connectorSelections ?? []).filter(selection => selection.slug !== item.slug);
                        const tools = selected ? (chosen?.tools ?? []).filter(value => value !== tool) : [...(chosen?.tools ?? []), tool];
                        overwrite("connectorSelections", tools.length ? [...other, {slug: item.slug, version: item.version, tools}] : other);
                      }}><PickerGlyph kind="连接器" /><span className="schedule-picker-name">{item.displayName}</span>
                        <span className="schedule-picker-tag">{tool}</span></button>;
                    });
                  })}
                  {!connectors.length &&
                    <p className="schedule-picker-empty">当前没有已连接的连接器，请先在连接器市场安装并连接。</p>}
                  {(draft.connectorSelections ?? []).filter(selection => !(props.connectorPlugins ?? []).some(item =>
                    item.slug === selection.slug && item.version === selection.version && item.enabled)).map(selection =>
                    <button type="button" className="schedule-picker-item" key={selection.slug} onClick={() => overwrite("connectorSelections",
                      (draft.connectorSelections ?? []).filter(item => item.slug !== selection.slug))}>
                      <PickerGlyph kind="失效" /><span className="schedule-picker-name">{selection.slug}</span>
                      <span className="schedule-picker-tag">移除失效连接器</span></button>)}
                </>;
              })()}
            </div>
            <footer className="schedule-picker-foot">
              <button type="button" className="schedule-link" onClick={() => setGroup(null)}>收起</button>
            </footer>
          </div>}
        </div>
        <div className="schedule-editor-label"><b>执行计划</b><small>北京时间</small></div>
        <div className="schedule-fields">
          <div className="schedule-field-group"><b>重复</b>
            <SecuritySelect className="schedule-form-select" label="重复" value={draft.frequency}
              options={frequencyOptions.map(([value, label]) => ({ value, label }))}
              onChange={(next) => overwrite("frequency", next as ScheduleDraft["frequency"])} /></div>
          <label>时间<input type="time" required value={draft.clock} onChange={(event) => overwrite("clock", event.target.value)} /></label>
          <label>开始日期<input type="date" required value={draft.startsOn} onChange={(event) => overwrite("startsOn", event.target.value)} /></label>
        </div>
        {["weekly", "biweekly"].includes(draft.frequency) && <div className="schedule-week" aria-label="执行星期">
          {[1, 2, 3, 4, 5, 6, 0].map((item) => <button type="button" key={item} aria-pressed={draft.weekdays.includes(item)}
            onClick={() => overwrite("weekdays", draft.weekdays.includes(item) ? draft.weekdays.filter((value) => value !== item) : [...draft.weekdays, item])}>周{weekNames[item]}</button>)}
        </div>}
        {draft.frequency === "monthly" && <label>每月执行日<input type="number" min={1} max={31} value={draft.monthDay} required
          onChange={(event) => overwrite("monthDay", Number(event.target.value))} /><small>当月没有该日时，在最后一天执行。</small></label>}
        {draft.frequency === "interval" && <label>间隔天数<input type="number" min={1} max={365} value={draft.intervalDays} required
          onChange={(event) => overwrite("intervalDays", Number(event.target.value))} /></label>}
        {draft.frequency === "semester" && <div className="schedule-fields two">
          <label>开学第几周<input type="number" min={1} max={20} value={draft.semesterWeek} required
            onChange={(event) => overwrite("semesterWeek", Number(event.target.value))} /></label>
          <label>实际开学日期<input placeholder="2027-03-01,2027-09-01" required defaultValue={draft.semesterStarts.join(",")}
            onChange={(event) => overwrite("semesterStarts", event.target.value.split(/[,，]/).map((value) => value.trim()).filter(Boolean))} /></label>
        </div>}
        <div className="schedule-fields">
          <div className="schedule-field-group"><b>有效期</b>
            <SecuritySelect className="schedule-form-select" label="有效期" value={draft.validity}
              options={[{ value: "long", label: "长期有效" }, { value: "date", label: "指定日期" }, { value: "count", label: "指定次数" }]}
              onChange={(next) => overwrite("validity", next as ScheduleDraft["validity"])} /></div>
          {draft.validity === "date" && <label>截止日期<input type="date" required value={draft.endsOn ?? ""}
            onChange={(event) => overwrite("endsOn", event.target.value)} /></label>}
          {draft.validity === "count" && <label>最多执行次数<input type="number" min={1} max={1000} required autoFocus={props.focusLimit} value={draft.limit ?? ""}
            onChange={(event) => overwrite("limit", Number(event.target.value))} />
            {!!props.executedCount && <small>已执行 {props.executedCount} 次</small>}</label>}
          {draft.validity !== "long" && <label className="schedule-option-check"><span><input type="checkbox" checked={draft.remind}
            onChange={(event) => overwrite("remind", event.target.checked)} />到期前提醒</span></label>}
        </div>
        {next && <p className="schedule-next-preview">{scheduleFrequency(draft)} · 下次 {beijingTime.format(next)}（北京时间）</p>}
        <div className="schedule-switches"><RunOptions part="switches" value={draft.options ?? props.defaults} change={(value) => overwrite("options", value)} /></div>
        <details className="schedule-advanced"><summary>运行设置 <small>{draft.options ? "此计划自定义" : "使用默认设置"}</small></summary>
          <RunOptions part="advanced" value={draft.options ?? props.defaults} change={(value) => overwrite("options", value)} />
          {draft.options && <button type="button" className="schedule-link" onClick={() => overwrite("options", undefined)}>恢复使用默认设置</button>}
        </details>
        {error && <InlineMessage tone="error">{error}</InlineMessage>}
        {exhausted && <InlineMessage tone="error">该计划的 {props.executedCount} 次执行已用完，请提高执行次数后再保存。</InlineMessage>}
        <footer className="schedule-actions"><button type="button" disabled={busy} onClick={props.close}>取消</button>
          <button className="schedule-primary" type="submit" disabled={busy || !draft.name.trim() || !draft.prompt.trim() || exhausted}>
            {busy ? "保存中…" : props.title === "编辑定时工作" ? "保存修改" : props.title === "复制为新计划" ? "保存为暂停计划" : "创建并启用"}
          </button></footer>
      </form>
    </ScheduleDialog>
  </>;
}
