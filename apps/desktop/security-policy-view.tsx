import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  connectorToolRuleId, controlledCommands, defaultFileProtection, directorySecurityRules, fileSecurityActions, fullAccessRestricted,
  matchesConnectorTool, type ConnectorToolIdentity, type SecurityToolOption,
  type CommandSecurityRule, type DirectorySecurityRule, type UrlSecurityRule,
  type FileProtectionSettings, type FileRuleDecision, type SecurityAuditPage, type SecurityAuditQuery, type SecurityRules,
  type SecurityRuleInput, type SensitiveDataPolicy,
} from "../../packages/contracts/security";
import { EmptyState, InlineMessage, friendlyError, useFeedback } from "./feedback";
import { MaskIcon } from "./mask-icon";
import { SettingsRow, SettingsSection } from "./settings-ui";
import { SecuritySelect } from "./security-select";
import { builtinSecurityTools, connectorSecurityTools } from "./security-tool-catalog";
import { AdvancedSecurityTools, SecurityToolInfo, SecurityToolPicker } from "./security-tool-picker";

const ruleFields = {
  blockedSites: ["禁止站点", "每行填写一个主机名，省略协议、端口和路径。该主机和子域名一并拦截，适用于网页工具和任务连接器的 MCP 访问。"],
} as const;
type RuleField = keyof typeof ruleFields;
type Draft = Record<RuleField, string> & {
  blockedTools: string[];
  blockedConnectorTools: ConnectorToolIdentity[];
  directoryRules: DirectorySecurityRule[];
  fileProtection: FileProtectionSettings;
  commandRules: CommandSecurityRule[];
  urlRules: UrlSecurityRule[];
  disableFullAccess: boolean;
  modelReview: boolean;
  operationReview: boolean;
  toolContentProtection: boolean;
  sensitiveData: SensitiveDataPolicy;
};
type SaveField =
  | "operationReview" | "toolContentProtection" | "modelReview" | "sensitiveData" | "disableFullAccess"
  | "commandRules" | "blockedTools" | "blockedSites" | "urlRules" | "directoryRules" | "fileProtection";
type SaveState = { kind: "saving" } | { kind: "saved" } | { kind: "error"; message: string };

const fileActionLabels = { read: "读取", create: "新建", overwrite: "覆盖", delete: "删除" };
const sensitiveOptions = [{ value: "off", label: "关闭" }, { value: "ask", label: "先询问" }, { value: "block", label: "拦截" }];
const commandOptions = [{ value: "", label: "按任务权限" }, { value: "ask", label: "先询问" }, { value: "block", label: "禁止" }];
const urlOptions = [{ value: "block", label: "禁止" }, { value: "ask", label: "先询问" }];
const fileRuleOptions = [{ value: "inherit", label: "按任务权限" }, { value: "ask", label: "先询问" }, { value: "block", label: "禁止" }];
const emptyDirectoryRule = (): DirectorySecurityRule => ({
  directory: "", priority: 0, actions: { read: "inherit", create: "ask", overwrite: "ask", delete: "ask" },
});

const lines = (input: string) => input.split(/\r?\n/).map(line => line.trim()).filter(Boolean);

function draftOf(value: SecurityRules): Draft {
  return {
    directoryRules: directorySecurityRules(value),
    fileProtection: { ...(value.fileProtection ?? defaultFileProtection) },
    commandRules: value.commandRules ?? [],
    urlRules: value.urlRules ?? [],
    blockedSites: value.blockedSites.join("\n"),
    blockedTools: value.blockedTools,
    blockedConnectorTools: value.blockedConnectorTools ?? [],
    disableFullAccess: value.disableFullAccess,
    modelReview: value.modelReview === true,
    operationReview: value.operationReview !== false,
    toolContentProtection: value.toolContentProtection !== false,
    sensitiveData: value.sensitiveData ?? "off",
  };
}

/** 安全开关：与设置页「开机自启」一致的胶囊开关样式。 */
function SecurityCheck({ checked, disabled, label, onChange }: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="settings-switch security-switch">
      <input type="checkbox" aria-label={label} checked={checked} disabled={disabled}
        onChange={event => onChange(event.currentTarget.checked)} />
    </label>
  );
}

function SaveStateText({ state }: { state?: SaveState }) {
  if (!state) return null;
  return (
    <span role="status" className={"security-save-state " + state.kind}>
      {state.kind === "saving" ? "正在保存…" : state.kind === "saved" ? "已保存" : "保存失败：" + state.message}
    </span>
  );
}

export function SecurityRuleSettings({ children }: { children: ReactNode }) {
  const [rules, setRules] = useState<SecurityRules>();
  const [draft, setDraft] = useState<Draft>();
  const [states, setStates] = useState<Record<string, SaveState>>({});
  const [loadError, setLoadError] = useState("");
  const [toolOptions, setToolOptions] = useState(builtinSecurityTools);
  const [toolLoadError, setToolLoadError] = useState("");
  const [toolDialog, setToolDialog] = useState<{ kind: "picker" | "advanced"; seed?: SecurityToolOption }>();
  const { notify } = useFeedback();
  const api = window.desk;
  const rulesRef = useRef<SecurityRules | undefined>(undefined);
  const draftRef = useRef<Draft | undefined>(undefined);
  const intentRef = useRef<Draft | undefined>(undefined);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const seq = useRef(0);
  const fieldSeq = useRef<Partial<Record<SaveField, number>>>({});
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => {
    let live = true;
    void api.securityRules().then(value => {
      if (!live) return;
      const initial = draftOf(value);
      rulesRef.current = value;
      draftRef.current = initial;
      intentRef.current = initial;
      setRules(value);
      setDraft(initial);
    }).catch(error => { if (live) setLoadError(friendlyError(error)); });
    return () => { live = false; };
  }, [api]);

  useEffect(() => () => { Object.values(timers.current).forEach(clearTimeout); }, []);

  function flash(key: string, value?: SaveState, autoClear = false) {
    const timer = timers.current[key];
    if (timer) { clearTimeout(timer); delete timers.current[key]; }
    setStates(current => {
      const next = { ...current };
      if (value) next[key] = value; else delete next[key];
      return next;
    });
    if (value && autoClear) {
      timers.current[key] = setTimeout(() => {
        delete timers.current[key];
        setStates(current => {
          const next = { ...current };
          delete next[key];
          return next;
        });
      }, 1800);
    }
  }

  /** 只改界面输入，不进入待保存状态（例如正在输入的路径、名单）。 */
  function sketch(next: Partial<Draft>) {
    draftRef.current = { ...draftRef.current!, ...next };
    setDraft(draftRef.current);
  }

  /** 同步到待保存状态：按控件类型立即或在失焦时调用。 */
  function apply(next: Partial<Draft>) {
    draftRef.current = { ...draftRef.current!, ...next };
    intentRef.current = { ...intentRef.current!, ...next };
    setDraft(draftRef.current);
  }

  function inputOf(): SecurityRuleInput {
    const value = intentRef.current!;
    return {
      protectedDirectories: [],
      directoryRules: value.directoryRules.filter(rule => rule.directory.trim()),
      fileProtection: value.fileProtection,
      commandRules: value.commandRules,
      urlRules: value.urlRules.filter(rule => rule.url.trim()),
      blockedSites: lines(value.blockedSites),
      blockedTools: value.blockedTools,
      blockedConnectorTools: value.blockedConnectorTools,
      disableFullAccess: value.disableFullAccess,
      modelReview: value.modelReview,
      operationReview: value.operationReview,
      toolContentProtection: value.toolContentProtection,
      sensitiveData: value.sensitiveData,
    };
  }

  /**
   * 改动即保存：请求按提交顺序排队，每次都基于最新的待保存值组装完整规则，
   * 因此后到的旧响应不会覆盖新的选择；某个字段失败只回退该字段（或排除那一条规则）。
   */
  function schedule(field: SaveField, status: string, at?: number) {
    const current = ++seq.current;
    fieldSeq.current[field] = current;
    queue.current = queue.current.then(async () => {
      flash(status, { kind: "saving" });
      try {
        const saved = await api.saveSecurityRules(inputOf());
        rulesRef.current = saved;
        setRules(saved);
        flash(status, { kind: "saved" }, true);
        if (field === "blockedTools" && status === "auditTools") notify("已保存禁止工具规则");
      } catch (error) {
        if (fieldSeq.current[field] !== current) return;
        const base = draftOf(rulesRef.current!);
        if (field === "blockedTools") {
          apply({ blockedTools: base.blockedTools, blockedConnectorTools: base.blockedConnectorTools });
          flash(status, { kind: "error", message: friendlyError(error) });
          return;
        }
        // 失败时界面回到最后一次实际生效的值；正在填写的那一条保留为空行，方便就地修正
        let restored: unknown;
        if (field === "urlRules" && at !== undefined && draftRef.current!.urlRules[at]) {
          const failed = draftRef.current!.urlRules[at];
          restored = draftRef.current!.urlRules.map((rule, index) => index === at
            ? (base.urlRules[at] ?? { url: "", decision: failed.decision })
            : rule);
        } else if (field === "directoryRules" && at !== undefined && draftRef.current!.directoryRules[at]) {
          const failed = draftRef.current!.directoryRules[at];
          restored = draftRef.current!.directoryRules.map((rule, index) => index === at
            ? (base.directoryRules[at] ?? { ...emptyDirectoryRule(), actions: failed.actions })
            : rule);
        } else {
          restored = base[field];
        }
        intentRef.current = { ...intentRef.current!, [field]: restored } as Draft;
        draftRef.current = { ...draftRef.current!, [field]: restored } as Draft;
        setDraft(draftRef.current);
        flash(status, { kind: "error", message: friendlyError(error) });
      }
    }, () => undefined);
  }

  useEffect(() => {
    let active = true;
    void api.securityToolOptions().then(options => {
      if (active) { setToolOptions(options); setToolLoadError(""); }
    }).catch(error => { if (active) setToolLoadError(friendlyError(error)); });
    return () => { active = false; };
  }, [api, toolDialog]);

  function commitTools(ids: string[] | ((current: string[]) => string[]), fromAudit = false) {
    if (rulesRef.current?.managed || !intentRef.current) return;
    const intended = intentRef.current;
    const previous = [...intended.blockedTools, ...intended.blockedConnectorTools.map(connectorToolRuleId)];
    const next = typeof ids === "function" ? ids(previous) : ids;
    const identities = new Map(intended.blockedConnectorTools.map(identity => [connectorToolRuleId(identity), identity]));
    for (const tool of [...toolOptions, ...(toolDialog?.seed ? [toolDialog.seed] : [])])
      if (tool.connector) identities.set(tool.id, tool.connector);
    const blockedTools: string[] = [], blockedConnectorTools: ConnectorToolIdentity[] = [];
    for (const id of new Set(next)) {
      const identity = identities.get(id);
      if (identity) blockedConnectorTools.push(identity);
      else blockedTools.push(id);
    }
    apply({ blockedTools, blockedConnectorTools });
    schedule("blockedTools", fromAudit ? "auditTools" : "blockedTools");
    setToolDialog(undefined);
  }

  function commitText(key: RuleField) {
    intentRef.current = { ...intentRef.current!, [key]: draftRef.current![key] };
    schedule(key, key);
  }

  function commitUrlRule(index: number) {
    const rule = draftRef.current!.urlRules[index];
    if (!rule?.url.trim()) return;
    apply({ urlRules: draftRef.current!.urlRules });
    schedule("urlRules", `url:${index}`, index);
  }

  function commitDirectoryRule(index: number) {
    const rule = draftRef.current!.directoryRules[index];
    if (!rule) return;
    apply({ directoryRules: draftRef.current!.directoryRules });
    if (!rule.directory.trim()) return;
    schedule("directoryRules", `dir:${index}`, index);
  }

  function commitFileProtection(next: Partial<FileProtectionSettings>, status: string) {
    const value = { ...draftRef.current!.fileProtection, ...next };
    apply({
      fileProtection: {
        totalBackupMiB: Number.isFinite(value.totalBackupMiB) ? value.totalBackupMiB : 0,
        fileBackupMiB: Number.isFinite(value.fileBackupMiB) ? value.fileBackupMiB : 0,
        bulkDeleteThreshold: Number.isFinite(value.bulkDeleteThreshold) ? value.bulkDeleteThreshold : 0,
        preferTrash: value.preferTrash,
      },
    });
    schedule("fileProtection", status);
  }

  if (!draft || !rules) {
    return <SettingsSection title="安全规则">
      {loadError
        ? <SettingsRow title="规则读取失败" detail={<InlineMessage tone="error">{loadError}</InlineMessage>} />
        : <EmptyState compact>正在读取安全规则…</EmptyState>}
    </SettingsSection>;
  }

  const locked = Boolean(rules.managed);
  const shownTools = new Map(toolOptions.map(tool => [tool.id, tool]));
  if (toolDialog?.seed) shownTools.set(toolDialog.seed.id, toolDialog.seed);
  const blockedIds = [...draft.blockedTools, ...draft.blockedConnectorTools.map(connectorToolRuleId)];
  const blocked = new Set(blockedIds);
  const renderField = (key: RuleField) => {
    const [label, description] = ruleFields[key];
    return <SettingsRow title={label} description={description}
      detail={<>
        <textarea className="security-rule-field" aria-label={label} rows={2} value={draft[key]} disabled={locked}
          placeholder={key === "blockedSites" ? "example.com" : undefined}
          onChange={event => sketch({ [key]: event.currentTarget.value })}
          onBlur={() => commitText(key)}
          onKeyDown={event => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              commitText(key);
            }
          }} />
        <div className="security-save-line"><SaveStateText state={states[key]} /></div>
      </>} />;
  };

  return <>
    <SettingsSection title="AI 安全防护" description="危险操作与可疑内容的安全检查">
      <SettingsRow title="执行前风险审查" description="检查任务输入和执行前的文件、终端、网页与连接器请求。"
        control={<>
          <SaveStateText state={states.operationReview} />
          <SecurityCheck label="执行前风险审查" checked={draft.operationReview} disabled={locked}
            onChange={checked => { apply({ operationReview: checked }); schedule("operationReview", "operationReview"); }} />
        </>} />
      <SettingsRow title="工具内容注入防护" description="检查网页、资料和其他受支持的工具返回内容，发现风险时先确认再交给模型。"
        control={<>
          <SaveStateText state={states.toolContentProtection} />
          <SecurityCheck label="工具内容注入防护" checked={draft.toolContentProtection} disabled={locked}
            onChange={checked => { apply({ toolContentProtection: checked }); schedule("toolContentProtection", "toolContentProtection"); }} />
        </>} />
      <SettingsRow title="模型安全复核" description="开启后，可疑短片段会交给任务配置的模型复核。发送前会隐藏常见凭据和网址。"
        control={<>
          <SaveStateText state={states.modelReview} />
          <SecurityCheck label="模型安全复核" checked={draft.modelReview} disabled={locked}
            onChange={checked => { apply({ modelReview: checked }); schedule("modelReview", "modelReview"); }} />
        </>} />
    </SettingsSection>
    <SettingsSection title="数据安全">
      <SettingsRow title="敏感信息外发保护"
        description="检查新发送给模型的任务内容、工具结果、连接器参数和网页填写文本中的常见凭据。媒体上传前无法检查正文，按所选方式确认或拦截。"
        control={<>
          <SaveStateText state={states.sensitiveData} />
          <SecuritySelect label="敏感信息外发保护" value={draft.sensitiveData} options={sensitiveOptions} disabled={locked}
            onChange={value => {
              apply({ sensitiveData: value as SensitiveDataPolicy });
              schedule("sensitiveData", "sensitiveData");
            }} />
        </>} />
    </SettingsSection>
    <SettingsSection title="任务访问控制" description="限制任务可用的工具、站点与系统权限">
      <SettingsRow title="关闭完全访问"
        description={rules.managed && fullAccessRestricted(rules) ? "设备策略要求在隔离环境中执行。"
          : "关闭后，终端只能通过隔离环境或受控文件操作执行。完全访问的直接终端操作只保留调用记录。"}
        control={<>
          <SaveStateText state={states.disableFullAccess} />
          <SecurityCheck label="关闭完全访问" disabled={locked}
            checked={rules.managed ? fullAccessRestricted(rules) : draft.disableFullAccess}
            onChange={checked => { apply({ disableFullAccess: checked }); schedule("disableFullAccess", "disableFullAccess"); }} />
        </>} />
      <SettingsRow title="禁止工具"
        description={locked ? "设备策略管理此规则。可以浏览和搜索工具。" : "选择禁止在任务中调用的工具。"}
        control={<>
          <button type="button" disabled={locked} onClick={() => setToolDialog({ kind: "picker" })}>添加禁止工具</button>
          {locked && <button type="button" onClick={() => setToolDialog({ kind: "picker" })}>浏览工具</button>}
          <button type="button" disabled={locked} onClick={() => setToolDialog({ kind: "advanced" })}>高级编辑</button>
        </>}
        detail={<>
          <section className="security-tool-list" aria-label="已禁止的工具">
            {!blockedIds.length && <p>暂无禁止工具</p>}
            {blockedIds.map(id => <div className="security-tool-row" key={id}>
              <SecurityToolInfo id={id} tool={shownTools.get(id)} />
              <button type="button" disabled={locked} aria-label={"解除禁止 " + (shownTools.get(id)?.name ?? id)}
                onClick={() => commitTools(current => current.filter(item => item !== id))}>解除禁止</button>
            </div>)}
          </section>
          <div className="security-save-line"><SaveStateText state={states.blockedTools} /></div>
        </>} />
      <SettingsRow title="命令规则"
        description="对受限档的单条受控命令加设审批或禁止。存在禁止规则时，终端会拦截无法核验的复杂命令。"
        detail={<>
          <div className="security-directory-fields">
            {controlledCommands.map(command => <label key={command}>{command}
              <SecuritySelect label={command} disabled={locked}
                value={draft.commandRules.find(rule => rule.command === command)?.decision ?? ""}
                options={commandOptions}
                onChange={value => {
                  const commandRules = draftRef.current!.commandRules.filter(rule => rule.command !== command);
                  if (value === "ask" || value === "block") commandRules.push({ command, decision: value });
                  apply({ commandRules });
                  schedule("commandRules", "commandRules");
                }} />
            </label>)}
          </div>
          <div className="security-save-line"><SaveStateText state={states.commandRules} /></div>
        </>} />
      {renderField("blockedSites")}
      <SettingsRow title="网址路径规则"
        description="网页读取会检查初始网址和每次跳转。设有路径规则的主机由网页读取工具访问，交互浏览器会拦截该主机。"
        detail={<>
          <div className="security-url-rules">
            {draft.urlRules.map((rule, index) => <div className="security-url-rule" key={index}>
              <div className="security-directory-fields">
              <label className="security-directory-path">网址路径
                <input type="text" placeholder="https://example.com/admin" value={rule.url} maxLength={1024} disabled={locked}
                  onChange={event => {
                    const url = event.currentTarget.value;
                    sketch({ urlRules: draftRef.current!.urlRules.map((item, position) => position === index ? { ...item, url } : item) });
                  }}
                  onBlur={() => commitUrlRule(index)}
                  onKeyDown={event => {
                    if (event.key === "Enter") { event.preventDefault(); commitUrlRule(index); }
                  }} />
              </label>
              <label>处理方式
                <SecuritySelect label="网址规则处理方式" value={rule.decision} options={urlOptions} disabled={locked}
                  onChange={value => {
                    const urlRules = draftRef.current!.urlRules.map((item, position) =>
                      position === index ? { ...item, decision: value === "ask" ? "ask" as const : "block" as const } : item);
                    apply({ urlRules });
                    if (urlRules[index].url.trim()) schedule("urlRules", `url:${index}`, index);
                  }} />
              </label>
              {!rules.managed && <button type="button"
                onClick={() => {
                  apply({ urlRules: draftRef.current!.urlRules.filter((_, position) => position !== index) });
                  schedule("urlRules", "urlRules");
                }}>移除规则</button>}
              </div>
              <div className="security-save-line"><SaveStateText state={states[`url:${index}`]} /></div>
            </div>)}
            {!rules.managed && <button type="button" disabled={draft.urlRules.length >= 100}
              onClick={() => apply({ urlRules: [...draftRef.current!.urlRules, { url: "", decision: "block" }] })}>
              添加网址规则
            </button>}
          </div>
          <div className="security-save-line"><SaveStateText state={states.urlRules} /></div>
        </>} />
    </SettingsSection>
    <SettingsSection title="文件安全"
      description="规则包含子目录。优先级数字越大越先匹配，同级时禁止优先，其次询问。按任务权限仍需满足任务和系统的审批规则。"
      actions={!rules.managed && <button type="button" disabled={draft.directoryRules.length >= 100}
        onClick={() => apply({ directoryRules: [...draftRef.current!.directoryRules, emptyDirectoryRule()] })}>
        添加目录规则
      </button>}>
      {!draft.directoryRules.length && <EmptyState compact>暂无目录规则</EmptyState>}
      {draft.directoryRules.map((rule, index) => <SettingsRow key={index} title={rule.directory || "新目录规则"}
        detail={<>
          <div className="security-directory-fields">
            <label className="security-directory-path">目录绝对路径
              <input type="text" value={rule.directory} disabled={locked} maxLength={1024}
                onChange={event => {
                  const directory = event.currentTarget.value;
                  sketch({ directoryRules: draftRef.current!.directoryRules.map((item, position) => position === index ? { ...item, directory } : item) });
                }}
                onBlur={() => commitDirectoryRule(index)}
                onKeyDown={event => {
                  if (event.key === "Enter") { event.preventDefault(); commitDirectoryRule(index); }
                }} />
            </label>
            <label>优先级
              <input type="number" min={0} max={999} disabled={locked}
                value={Number.isFinite(rule.priority) ? rule.priority : ""}
                onChange={event => {
                  const priority = event.currentTarget.valueAsNumber;
                  sketch({ directoryRules: draftRef.current!.directoryRules.map((item, position) => position === index ? { ...item, priority } : item) });
                }}
                onBlur={() => {
                  const current = draftRef.current!.directoryRules[index];
                  if (current && !Number.isFinite(current.priority)) {
                    sketch({ directoryRules: draftRef.current!.directoryRules.map((item, position) => position === index ? { ...item, priority: 0 } : item) });
                  }
                  commitDirectoryRule(index);
                }}
                onKeyDown={event => {
                  if (event.key === "Enter") { event.preventDefault(); commitDirectoryRule(index); }
                }} />
            </label>
            {fileSecurityActions.map(action => <label key={action}>{fileActionLabels[action]}
              <SecuritySelect label={fileActionLabels[action]} value={rule.actions[action]} options={fileRuleOptions} disabled={locked}
                onChange={value => {
                  const directoryRules = draftRef.current!.directoryRules.map((item, position) => position === index
                    ? { ...item, actions: { ...item.actions, [action]: value as FileRuleDecision } } : item);
                  apply({ directoryRules });
                  if (directoryRules[index].directory.trim()) schedule("directoryRules", `dir:${index}`, index);
                }} />
            </label>)}
            {!rules.managed && <button type="button"
              onClick={() => {
                apply({ directoryRules: draftRef.current!.directoryRules.filter((_, position) => index !== position) });
                schedule("directoryRules", "directoryRules");
              }}>
              移除规则
            </button>}
          </div>
          <div className="security-save-line"><SaveStateText state={states[`dir:${index}`]} /></div>
        </>} />)}
    </SettingsSection>
    <SettingsSection title="备份与删除设置" description="适用于文件工具和受限终端的受控写回。额度用尽时停止改动并保留原文件。">
      <SettingsRow title="备份额度" description="填 0 表示不限。额度包含已有备份。"
        detail={<>
          <div className="security-directory-fields">
            {([["totalBackupMiB", "备份总上限（MiB）"], ["fileBackupMiB", "单文件备份上限（MiB）"]] as const).map(([key, label]) =>
              <label key={key}>{label}
                <input type="number" min={0} max={1048576} disabled={locked}
                  value={Number.isFinite(draft.fileProtection[key]) ? draft.fileProtection[key] : ""}
                  onChange={event => sketch({ fileProtection: { ...draftRef.current!.fileProtection, [key]: event.currentTarget.valueAsNumber } })}
                  onBlur={() => commitFileProtection({}, "fileProtection:size")}
                  onKeyDown={event => {
                    if (event.key === "Enter") { event.preventDefault(); commitFileProtection({}, "fileProtection:size"); }
                  }} />
              </label>)}
          </div>
          <div className="security-save-line"><SaveStateText state={states["fileProtection:size"]} /></div>
        </>} />
      <SettingsRow title="删除保护" description="先备份原文件，再移入系统回收站。移入失败会停止删除。"
        control={<>
          <SaveStateText state={states["fileProtection:trash"]} />
          <SecurityCheck label="优先移入回收站" disabled={locked} checked={draft.fileProtection.preferTrash}
            onChange={checked => commitFileProtection({ preferTrash: checked }, "fileProtection:trash")} />
        </>} />
      <SettingsRow title="批量删除审批" description="同一轮任务累计达到此数量时确认。填 0 可关闭额外的数量检查。"
        control={<>
          <SaveStateText state={states["fileProtection:bulk"]} />
          <input type="number" aria-label="批量删除审批数量" min={0} max={10000} disabled={locked}
            value={Number.isFinite(draft.fileProtection.bulkDeleteThreshold) ? draft.fileProtection.bulkDeleteThreshold : ""}
            onChange={event => sketch({ fileProtection: { ...draftRef.current!.fileProtection, bulkDeleteThreshold: event.currentTarget.valueAsNumber } })}
            onBlur={() => commitFileProtection({}, "fileProtection:bulk")}
            onKeyDown={event => {
              if (event.key === "Enter") { event.preventDefault(); commitFileProtection({}, "fileProtection:bulk"); }
            }} />
        </>} />
    </SettingsSection>
    {children}
    <SecurityAudit tools={shownTools} rules={draft} locked={locked} saveState={states.auditTools}
      select={seed => setToolDialog({ kind: "picker", seed })} />
    {toolDialog?.kind === "picker" && <SecurityToolPicker options={[...shownTools.values()]} blocked={blocked}
      seed={toolDialog.seed?.id} locked={locked} error={toolLoadError} close={() => setToolDialog(undefined)}
      submit={ids => commitTools(current => [...current, ...ids], !!toolDialog.seed)} />}
    {toolDialog?.kind === "advanced" && !locked && <AdvancedSecurityTools ids={blockedIds} options={[...shownTools.values()]}
      close={() => setToolDialog(undefined)} submit={commitTools} />}
  </>;
}

const decisions = { allow: "放行", ask: "询问", block: "拦截" };
const outcomes = { pending: "处理中", confirmed: "已批准", completed: "已执行", failed: "执行未完成", denied: "未执行" };
const decisionOptions = [{ value: "", label: "全部" }, ...Object.entries(decisions).map(([value, label]) => ({ value, label }))];
const outcomeOptions = [{ value: "", label: "全部" }, ...Object.entries(outcomes).map(([value, label]) => ({ value, label }))];

function SecurityAudit({ tools, rules, locked, select, saveState }: {
  tools: Map<string, SecurityToolOption>; rules: Pick<Draft, "blockedTools" | "blockedConnectorTools">; locked: boolean;
  select: (tool: SecurityToolOption) => void; saveState?: SaveState;
}) {
  const [text, setText] = useState("");
  const [decision, setDecision] = useState<SecurityAuditQuery["decision"]>();
  const [outcome, setOutcome] = useState<SecurityAuditQuery["outcome"]>();
  const [day, setDay] = useState("");
  const [cursors, setCursors] = useState<NonNullable<SecurityAuditQuery["before"]>[]>([]);
  const [page, setPage] = useState<SecurityAuditPage>();
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const { notify } = useFeedback();
  const api = window.desk;
  const query = useMemo<SecurityAuditQuery>(() => {
    const date = day ? new Date(day + "T00:00:00") : undefined;
    const from = date?.getTime();
    date?.setDate(date.getDate() + 1);
    return { text, decision, outcome, from, to: date?.getTime(), before: cursors.at(-1) };
  }, [text, decision, outcome, day, cursors]);
  function resetPage() {
    setPage(undefined);
    setCursors([]);
  }
  async function exportLogs() {
    setExporting(true);
    setExportError("");
    try {
      if (await api.exportSecurityAudit(query)) notify("已导出审计日志");
    } catch (error) {
      setExportError(friendlyError(error));
    } finally {
      setExporting(false);
    }
  }
  useEffect(() => {
    let active = true;
    let revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      const request = ++revision;
      try {
        const result = await api.securityAuditPage(query);
        if (active && request === revision) { setPage(result); setError(""); }
      } catch (error) {
        if (active && request === revision) setError(friendlyError(error));
      }
    }
    void load();
    const off = api.subscribe(() => {
      if (timer || query.before) return;
      timer = setTimeout(() => { timer = undefined; void load(); }, 150);
    });
    return () => { active = false; clearTimeout(timer); off(); };
  }, [api, query]);
  return <SettingsSection title="操作审计" description="查询放行、询问和拦截，以及最终执行结果。"
    actions={<button type="button" disabled={!page?.items.length || exporting} onClick={() => void exportLogs()}>导出筛选结果</button>}>
    <SettingsRow title="任务安全决策"
      description="可查询最近的放行、询问和拦截。日志保留目标与规则版本，省略请求正文、凭据和网页查询参数。"
      detail={<div className="security-directory-fields">
        <label className="lib-search security-directory-path"><MaskIcon icon="composer/picker-search" />
          <input aria-label="搜索安全审计" placeholder="搜索任务、工具或目标" value={text} maxLength={200}
            onChange={event => { resetPage(); setText(event.currentTarget.value); }} />
        </label>
        <label>安全决策
          <SecuritySelect label="安全决策" value={decision ?? ""} options={decisionOptions}
            onChange={value => {
              resetPage();
              setDecision((value || undefined) as SecurityAuditQuery["decision"]);
            }} />
        </label>
        <label>执行结果
          <SecuritySelect label="执行结果" value={outcome ?? ""} options={outcomeOptions}
            onChange={value => {
              resetPage();
              setOutcome((value || undefined) as SecurityAuditQuery["outcome"]);
            }} />
        </label>
        <label>日期<input type="date" value={day} onChange={event => { resetPage(); setDay(event.currentTarget.value); }} /></label>
      </div>} />
    {exportError && <SettingsRow title="导出未完成" detail={<InlineMessage tone="error">{exportError}</InlineMessage>} />}
    {saveState && <div className="security-save-line"><SaveStateText state={saveState} /></div>}
    {error ? <SettingsRow title="审计读取失败" detail={<InlineMessage tone="error">{error}</InlineMessage>} />
      : !page?.items.length && <EmptyState compact>{page ? "没有匹配的审计记录" : "正在读取记录…"}</EmptyState>}
    {page?.items.map(entry => {
      const candidate = connectorSecurityTools([], [entry])[0] ?? tools.get(entry.tool);
      const tool = candidate ? tools.get(candidate.id) ?? candidate : undefined;
      const blocked = rules.blockedTools.includes(entry.tool) || matchesConnectorTool(rules, tool?.connector);
      return <SettingsRow key={entry.id} title={entry.tool}
        description={[entry.taskTitle, new Date(entry.at).toLocaleString(), decisions[entry.decision], outcomes[entry.outcome]].join(" · ")}
        detail={<><code className="settings-row-path">{entry.target}</code>
          <small>{entry.reason} · 规则版本 {entry.ruleVersion}</small>
          {entry.matchedRule && <small>命中规则 {entry.matchedRule}</small>}</>}
        control={blocked ? <small>已禁止</small> : tool && <button type="button" disabled={locked}
          onClick={() => select(tool)}>禁止此工具</button>} />;
    })}
    {(page?.items.length ?? 0) > 0 && <SettingsRow title={`第 ${cursors.length + 1} 页 · 每页 50 条`} control={<>
      <button type="button" disabled={!page || !cursors.length} onClick={() => { setPage(undefined); setCursors(cursors.slice(0, -1)); }}>上一页</button>
      <button type="button" disabled={!page?.next} onClick={() => {
        if (!page?.next) return;
        setCursors([...cursors, page.next]);
        setPage(undefined);
      }}>下一页</button>
    </>} />}
  </SettingsSection>;
}
