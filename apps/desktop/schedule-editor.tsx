import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CapabilityCatalog, ConnectorInfo, Workspace } from "../../packages/contracts";
import type { ScheduleDraft, ScheduleOptions, ScheduleTemplate } from "../../packages/contracts/schedule";
import { beijingDate, nextScheduleAt, scheduleFrequency, validScheduleDates } from "../../packages/agent-engine/schedule-time";
import { TokenInput } from "./composer";
import { ConnectorDocumentPicker } from "./connector-view";

export const frequencyOptions = [
  ["daily", "每天"], ["workday", "每个工作日"], ["weekly", "每周"], ["biweekly", "每两周"],
  ["monthly", "每月"], ["semester", "每学期"], ["interval", "每隔若干天"], ["once", "仅执行一次"],
] as const;

const weekNames = "日一二三四五六";
export const beijingTime = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Shanghai",
});
export function scheduleMessage(error: unknown) {
  return error instanceof Error ? error.message.replace(/^.*?Error: /, "") : String(error);
}

export function emptySchedule(expertId = "general"): ScheduleDraft {
  return { name: "", prompt: "", expertId, skills: [], documents: [], browseConnector: false,
    frequency: "weekly", clock: "08:30", startsOn: beijingDate(Date.now()), weekdays: [1], monthDay: 1,
    intervalDays: 3, semesterWeek: 1, semesterStarts: [], validity: "long", remind: false };
}

export function fillSchedule(template: ScheduleTemplate, base: ScheduleDraft): ScheduleDraft {
  return { ...base, ...template.draft, startsOn: beijingDate(Date.now()), workspace: template.draft.workspace ?? base.workspace,
    name: template.name, connectorBinding: undefined, browseConnector: false, documents: [] };
}

export function interpretSchedule(text: string, base: ScheduleDraft): ScheduleDraft {
  const prompt = text.trim();
  const draft = { ...base, name: prompt.slice(0, 42), prompt };
  const date = /\b\d{4}-\d{2}-\d{2}\b/.exec(prompt)?.[0];
  const monthly = /每月\s*(\d{1,2})\s*[日号]?/.exec(prompt);
  const interval = /每(?:隔)?\s*(\d{1,3})\s*天/.exec(prompt);
  const weekday = /(?:每两周|每隔一周|每周|周)([一二三四五六日天](?:[、，,和与 ]*(?:周)?[一二三四五六日天])*)/.exec(prompt)?.[1];
  const time = /(上午|下午|晚上|中午|凌晨)?\s*(\d{1,2})\s*(?:[:：]|点|时)\s*(\d{1,2})?/.exec(prompt);
  if (date) { draft.startsOn = date; draft.frequency = "once"; }
  if (/工作日/.test(prompt)) draft.frequency = "workday";
  else if (monthly) { draft.frequency = "monthly"; draft.monthDay = Number(monthly[1]); }
  else if (interval) { draft.frequency = "interval"; draft.intervalDays = Number(interval[1]); }
  else if (/每天|每日/.test(prompt)) draft.frequency = "daily";
  else if (/每两周|每隔一周|每周/.test(prompt)) {
    draft.frequency = /每两周|每隔一周/.test(prompt) ? "biweekly" : "weekly";
    if (weekday) draft.weekdays = [...new Set([...weekday].filter((char) => weekNames.includes(char) || char === "天")
      .map((char) => char === "天" ? 0 : weekNames.indexOf(char)))];
  }
  if (time) {
    let hour = Number(time[2]);
    const minute = Number(time[3] ?? 0);
    if (["下午", "晚上", "中午"].includes(time[1]) && hour < 12) hour += 12;
    if (hour < 24 && minute < 60) draft.clock = [hour, minute].map((value) => String(value).padStart(2, "0")).join(":");
  }
  return draft;
}

export function ScheduleDialog(props: { title: string; close: () => void; children: ReactNode; wide?: boolean; blocked?: boolean; side?: boolean }) {
  const panel = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = panel.current;
    if (element && !element.open) element.showModal();
  }, []);
  return <dialog ref={panel} className={"schedule-dialog" + (props.wide ? " wide" : "") + (props.side ? " side" : "")} aria-label={props.title}
    onCancel={(event) => { event.preventDefault(); if (!props.blocked) props.close(); }}
    onClick={(event) => { if (event.target === event.currentTarget && !props.blocked) props.close(); }}>
    <section>
      <header className="schedule-dialog-head"><h2>{props.title}</h2>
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
    {props.part !== "switches" && <div className="schedule-fields two">
      <label>失败重试<select value={value.retries} onChange={(event) => props.change({ ...value, retries: Number(event.target.value) })}>
        {[0, 1, 2, 3].map((count) => <option key={count} value={count}>{count ? "重试 " + count + " 次" : "不重试"}</option>)}
      </select></label>
      <label>最近产出摘要<select value={value.retention} onChange={(event) => props.change({ ...value, retention: Number(event.target.value) })}>
        {[6, 12, 24, 30, 50, 0].map((count) => <option key={count} value={count}>{count ? "最近 " + count + " 份" : "全部保留"}</option>)}
      </select></label>
      <label>执行策略<select value={value.intensity} onChange={(event) => props.change({ ...value, intensity: event.target.value as ScheduleOptions["intensity"] })}>
        <option value="standard">标准</option><option value="deep">深度核对</option>
      </select></label>
      <label className="schedule-option-check"><input type="checkbox" checked={value.failurePause}
        onChange={(event) => props.change({ ...value, failurePause: event.target.checked })} />重试用尽后暂停计划</label>
    </div>}
  </>;
}

export function ScheduleEditor(props: {
  projects?: import("../../packages/contracts/projects").Project[];
  seed: ScheduleDraft; title: string; catalog?: CapabilityCatalog; workspaces: Workspace[]; connector?: ConnectorInfo;
  templates: ScheduleTemplate[]; defaults: ScheduleOptions; close: () => void; save: (draft: ScheduleDraft) => Promise<void>;
}) {
  const [draft, setDraft] = useState(props.seed);
  const [version, setVersion] = useState(0);
  const [group, setGroup] = useState<"资料" | "专家" | "技能" | "连接器" | null>(null);
  const [query, setQuery] = useState("");
  const [picker, setPicker] = useState<string>();
  const [extraWorkspace, setExtraWorkspace] = useState<Workspace>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [today] = useState(Date.now);
  const overwrite = <K extends keyof ScheduleDraft>(key: K, value: ScheduleDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const experts = props.catalog?.experts.filter((item) => item.hired) ?? [];
  const expert = experts.find((item) => item.id === draft.expertId);
  const skillList = props.catalog?.skills.filter((item) => item.installed && item.applicableTo.includes(draft.expertId)) ?? [];
  const workspaces = [...props.workspaces, ...extraWorkspace && !props.workspaces.some((item) => item.id === extraWorkspace.id) ? [extraWorkspace] : []]
    .filter((item) => item.kind !== "ask");
  const includes = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase());
  let next: number | undefined;
  try { validScheduleDates(draft); next = nextScheduleAt(draft, today); } catch {}
  const chips = [
    ...workspaces.filter((item) => item.id === draft.workspace).map((item) => ({
      key: item.id, label: item.root.split(/[\\/]/).at(-1) || item.root, onRemove: () => overwrite("workspace", undefined),
    })),
    ...draft.documents.map((item) => ({ key: item.ref, label: item.repository + " · " + item.path,
      onRemove: () => setDraft((current) => ({ ...current, documents: current.documents.filter((entry) => entry.ref !== item.ref) })) })),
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
    } catch (cause) { setError(scheduleMessage(cause)); }
  }
  async function save() {
    if (busy) return;
    setBusy(true); setError("");
    try { await props.save(draft); } catch (cause) { setError(scheduleMessage(cause)); } finally { setBusy(false); }
  }
  return <>
    <ScheduleDialog title={props.title} close={props.close} blocked={busy} wide>
      <form className="schedule-editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label>名称<input required maxLength={60} placeholder="例如：每周教研动态简报" value={draft.name}
          onChange={(event) => overwrite("name", event.target.value)} /></label>
        <label>所属工作区<select value={draft.projectId ?? ""} onChange={e=>overwrite("projectId",e.target.value || undefined)}>
          <option value="">独立任务</option>{props.projects?.filter(p=>p.status==="active" || p.id===draft.projectId).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        {props.projects?.filter(p=>p.id===draft.projectId).map(p=><small key={p.id}>可读目录：{[p.root,...p.folders.map(f=>f.path)].join("、")} · 成果：{p.root} / 恩久成果</small>)}
        <div className="schedule-editor-label"><b>要做什么</b><small>资料与技能放进指令，专家与连接器在工具行选用。</small></div>
        <div className="schedule-prompt">
          <TokenInput value={draft.prompt} chips={chips} version={version} placeholder="描述要检查的资料、要完成的工作和期望的产出"
            onChange={(value) => overwrite("prompt", value)} onSubmit={() => { if (draft.name.trim() && draft.prompt.trim()) void save(); }} />
          <div className="schedule-prompt-tools">
            <button type="button" aria-label="添加资料、专家、技能或连接器" onClick={() => { setGroup(group ? null : "资料"); setQuery(""); }}>＋</button>
            {expert && <button type="button" onClick={() => { setGroup("专家"); setQuery(""); }}>{expert.name}</button>}
            {draft.browseConnector && <button type="button" onClick={() => { setGroup("连接器"); setQuery(""); }}>GitHub</button>}
            <select aria-label="快速填充" value="" onChange={(event) => {
              const template = props.templates.find((item) => item.id === event.target.value);
              if (template) { setDraft(fillSchedule(template, draft)); setVersion((value) => value + 1); }
            }}><option value="">快速填充</option>{props.templates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
          </div>
          {group && <div className="schedule-picker">
            <nav>{(["资料", "专家", "技能", "连接器"] as const).map((item) => <button type="button" key={item}
              className={group === item ? "on" : ""} onClick={() => { setGroup(item); setQuery(""); }}>{item}</button>)}</nav>
            <section><input aria-label={"搜索" + group} placeholder={"搜索" + group} value={query} onChange={(event) => setQuery(event.target.value)} />
              <div className="schedule-picker-list">
                {group === "资料" && <>
                  <button type="button" onClick={() => void folder()}>选择本地资料文件夹</button>
                  {props.connector?.bindingId && <button type="button" onClick={() => setPicker(props.connector!.bindingId!)}>从 GitHub 引用 README</button>}
                  {workspaces.filter((item) => includes(item.root)).map((item) => <button type="button" key={item.id} title={item.root}
                    aria-pressed={draft.workspace === item.id} onClick={() => { overwrite("workspace", item.id); setGroup(null); }}>{item.root}</button>)}
                </>}
                {group === "专家" && experts.filter((item) => includes(item.name)).map((item) =>
                  <button type="button" key={item.id} aria-pressed={draft.expertId === item.id} onClick={() => {
                    setDraft((current) => ({ ...current, expertId: item.id, skills: [] })); setGroup(null);
                  }}>{item.name}</button>)}
                {group === "技能" && (skillList.length ? skillList.filter((item) => includes(item.name)).map((item) =>
                  <button type="button" key={item.id} aria-pressed={draft.skills.includes(item.id)}
                    onClick={() => overwrite("skills", draft.skills.includes(item.id) ? draft.skills.filter((id) => id !== item.id) : [...draft.skills, item.id])}>{item.name}</button>)
                  : <p>当前专家暂无可选技能。</p>)}
                {group === "连接器" && (props.connector?.bindingId ? <button type="button" aria-pressed={draft.browseConnector} onClick={() => {
                  const bindingId = props.connector!.bindingId!;
                  setDraft((current) => ({ ...current, browseConnector: !current.browseConnector, connectorBinding: bindingId,
                    documents: current.documents.filter((doc) => doc.bindingId === bindingId) }));
                }}>GitHub · 只读</button> : <p>请先在「能力扩展 → 连接器」完成授权。</p>)}
              </div>
              <button type="button" className="schedule-link" onClick={() => setGroup(null)}>收起</button>
            </section>
          </div>}
        </div>
        <div className="schedule-editor-label"><b>执行计划</b><small>北京时间 UTC+8</small></div>
        <div className="schedule-fields">
          <label>重复<select value={draft.frequency} onChange={(event) => overwrite("frequency", event.target.value as ScheduleDraft["frequency"])}>
            {frequencyOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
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
          <label>有效期<select value={draft.validity} onChange={(event) => overwrite("validity", event.target.value as ScheduleDraft["validity"])}>
            <option value="long">长期有效</option><option value="date">指定日期</option><option value="count">指定次数</option>
          </select></label>
          {draft.validity === "date" && <label>截止日期<input type="date" required value={draft.endsOn ?? ""}
            onChange={(event) => overwrite("endsOn", event.target.value)} /></label>}
          {draft.validity === "count" && <label>最多执行次数<input type="number" min={1} max={1000} required value={draft.limit ?? ""}
            onChange={(event) => overwrite("limit", Number(event.target.value))} /></label>}
          {draft.validity !== "long" && <label className="schedule-option-check"><input type="checkbox" checked={draft.remind}
            onChange={(event) => overwrite("remind", event.target.checked)} />到期前提醒</label>}
        </div>
        {next && <p className="schedule-next-preview">{scheduleFrequency(draft)} · 下次 {beijingTime.format(next)}（北京时间）</p>}
        <div className="schedule-switches"><RunOptions part="switches" value={draft.options ?? props.defaults} change={(value) => overwrite("options", value)} /></div>
        <details className="schedule-advanced"><summary>运行设置 <small>{draft.options ? "此计划自定义" : "使用默认设置"}</small></summary>
          <RunOptions part="advanced" value={draft.options ?? props.defaults} change={(value) => overwrite("options", value)} />
          {draft.options && <button type="button" className="schedule-link" onClick={() => overwrite("options", undefined)}>恢复使用默认设置</button>}
        </details>
        {error && <p role="alert" className="schedule-error">{error}</p>}
        <footer className="schedule-actions"><button type="button" disabled={busy} onClick={props.close}>取消</button>
          <button className="schedule-primary" type="submit" disabled={busy || !draft.name.trim() || !draft.prompt.trim()}>
            {busy ? "保存中…" : props.title === "编辑定时工作" ? "保存修改" : props.title === "复制为新计划" ? "保存为暂停计划" : "创建并启用"}
          </button></footer>
      </form>
    </ScheduleDialog>
    {picker && <ConnectorDocumentPicker bindingId={picker} close={() => setPicker(undefined)}
      add={(doc) => {
        if (draft.documents.length >= 8 && !draft.documents.some((item) => item.repository === doc.repository))
          throw Error("每个计划最多引用 8 份外部资料");
        setDraft((current) => ({ ...current, connectorBinding: doc.bindingId,
          documents: [...current.documents.filter((item) => item.repository !== doc.repository && item.bindingId === doc.bindingId), doc] }));
        setPicker(undefined);
      }} />}
  </>;
}