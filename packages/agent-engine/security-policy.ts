import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  connectorToolRuleId, controlledCommands, directorySecurityRules, fileSecurityActions, fullAccessRestricted,
  isConnectorToolIdentity, matchesConnectorTool, type ConnectorToolIdentity,
  type DirectorySecurityRule, type FileSecurityAction, type SecurityAuditEntry,
  type SecurityDecision, type SecurityRuleInput, type SecurityRules, type FileProtectionSettings,
  type SecurityAuditPage, type SecurityAuditQuery, type CommandSecurityRule, type UrlSecurityRule,
} from "../contracts/security";

export type FileSecurityTarget = { path: string; action: FileSecurityAction };

export type SecurityOperation = {
  tool: string;
  connector?: ConnectorToolIdentity;
  target: string;
  defaultDecision: SecurityDecision;
  reason: string;
  message?: string;
  files?: readonly FileSecurityTarget[];
  host?: string;
  sessionKey?: string;
  fullTerminal?: boolean;
  restrictedCommand?: string;
  complexCommand?: boolean;
  url?: URL;
  interactiveBrowser?: boolean;
  /** 批量文件操作对应的预览批次，审批超时后可据此重新预览。 */
  batchId?: string;
};

type Source = { run: string; owner: string; taskTitle: string };
export type ManagedSecurityRules = SecurityRules & { managed: true };

function strings(raw: unknown, normalise: (value: string) => string) {
  if (!Array.isArray(raw) || raw.length > 100 ||
      raw.some(value => typeof value !== "string" || !value.trim() || value.length > 1024 || /[\u0000-\u001f]/.test(value)))
    throw Error("规则条目无效，每项最多支持 100 条规则");
  return Array.from(new Set(raw.map(value => normalise(value.trim()))));
}

function directoryPath(value: string) {
  if (!isAbsolute(value)) throw Error("受保护目录须使用本机绝对路径");
  try { return realpathSync(value); } catch { return resolve(value); }
}

function normaliseDirectoryRules(raw: unknown): DirectorySecurityRule[] | undefined {
  if (raw === undefined) return;
  if (!Array.isArray(raw) || raw.length > 100) throw Error("最多可设置 100 条目录规则");
  return raw.map(rule => {
    if (!rule || typeof rule.directory !== "string" || !rule.directory.trim() || rule.directory.length > 1024 ||
        /[\u0000-\u001f]/.test(rule.directory) || !Number.isSafeInteger(rule.priority) || rule.priority < 0 || rule.priority > 999 ||
        !rule.actions || fileSecurityActions.some(action => !["inherit", "ask", "block"].includes(rule.actions[action])))
      throw Error("目录规则无效，请检查路径、优先级和各项操作");
    const { read, create, overwrite, delete: remove } = rule.actions;
    return { directory: directoryPath(rule.directory.trim()), priority: rule.priority,
      actions: { read, create, overwrite, delete: remove } };
  });
}

function normaliseFileProtection(value?: FileProtectionSettings): FileProtectionSettings | undefined {
  if (value === undefined) return;
  if (!value || typeof value.preferTrash !== "boolean" ||
    !Number.isSafeInteger(value.totalBackupMiB) || value.totalBackupMiB < 0 || value.totalBackupMiB > 1_048_576 ||
    !Number.isSafeInteger(value.fileBackupMiB) || value.fileBackupMiB < 0 || value.fileBackupMiB > 1_048_576 ||
    !Number.isSafeInteger(value.bulkDeleteThreshold) || value.bulkDeleteThreshold < 0 || value.bulkDeleteThreshold > 10_000)
    throw Error("备份额度或批量删除数量无效");
  return { totalBackupMiB: value.totalBackupMiB, fileBackupMiB: value.fileBackupMiB,
    preferTrash: value.preferTrash, bulkDeleteThreshold: value.bulkDeleteThreshold };
}

function normalizePathname(url: URL) {
  try {
    const path = decodeURIComponent(url.pathname);
    if (/[%\\?#;\u0000-\u001f]/.test(path)) return;
    const parts: string[] = [];
    for (const part of path.split("/")) {
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    }
    return "/" + parts.join("/").toLowerCase();
  } catch {}
}

function webHost(host: string) {
  return host.toLowerCase().replace(/\.$/, "");
}

function webOrigin(url: URL) {
  return url.protocol + "//" + webHost(url.hostname) + (url.port ? ":" + url.port : "");
}

function normalizeNetworkRules(raw?: UrlSecurityRule[]) {
  if (raw === undefined) return;
  if (!Array.isArray(raw) || raw.length > 100) throw Error("最多可设置 100 条网址规则");
  return raw.map(rule => {
    if (!rule || typeof rule.url !== "string" || rule.url.length > 1024 || /[\u0000-\u001f]/.test(rule.url) ||
      (rule.decision !== "ask" && rule.decision !== "block"))
      throw Error("网址规则无效");
    let url: URL;
    try { url = new URL(rule.url.trim()); } catch { throw Error("网址规则须使用完整的 HTTP 或 HTTPS 地址"); }
    const path = normalizePathname(url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !path)
      throw Error("网址规则仅支持站点和路径，请去除查询参数、片段与凭据");
    return { url: webOrigin(url) + path.split("/").map(encodeURIComponent).join("/"), decision: rule.decision };
  });
}

function normalizeCommandRules(raw?: CommandSecurityRule[]) {
  if (raw === undefined) return;
  if (!Array.isArray(raw) || raw.length > controlledCommands.length) throw Error("受控命令规则数量无效");
  const seen = new Set<string>();
  return raw.map(rule => {
    if (!rule || !controlledCommands.includes(rule.command) || seen.has(rule.command) ||
        (rule.decision !== "ask" && rule.decision !== "block"))
      throw Error("受控命令规则无效或存在重复");
    seen.add(rule.command);
    return { command: rule.command, decision: rule.decision };
  });
}

export function normaliseSecurityRules(input: SecurityRuleInput): SecurityRuleInput {
  if (!input || typeof input.disableFullAccess !== "boolean") throw Error("安全规则无效");
  if (input.modelReview !== undefined && typeof input.modelReview !== "boolean") throw Error("模型复核设置无效");
  if ((input.operationReview !== undefined && typeof input.operationReview !== "boolean") ||
      (input.toolContentProtection !== undefined && typeof input.toolContentProtection !== "boolean"))
    throw Error("AI 安全防护设置无效");
  if (input.sensitiveData !== undefined && !["off", "ask", "block"].includes(input.sensitiveData))
    throw Error("敏感信息保护设置无效");
  return {
    disableFullAccess: input.disableFullAccess,
    modelReview: input.modelReview === true,
    operationReview: input.operationReview,
    toolContentProtection: input.toolContentProtection,
    sensitiveData: input.sensitiveData,
    protectedDirectories: strings(input.protectedDirectories, directoryPath),
    directoryRules: normaliseDirectoryRules(input.directoryRules),
    fileProtection: normaliseFileProtection(input.fileProtection),
    commandRules: normalizeCommandRules(input.commandRules),
    urlRules: normalizeNetworkRules(input.urlRules),
    blockedSites: strings(input.blockedSites, value => {
      const host = value.toLowerCase().replace(/\.$/, "");
      if (!/^(?:[a-z0-9-]+\.)*[a-z0-9-]+$/.test(host) && !/^\[[a-f0-9:]+\]$/.test(host))
        throw Error("禁止站点须填写主机名，例如 example.com");
      return host;
    }),
    blockedConnectorTools: normaliseConnectorRules(input.blockedConnectorTools),
    blockedTools: strings(input.blockedTools, value => {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw Error("禁止工具名称无效");
      return value;
    }),
  };
}

function normaliseConnectorRules(raw: unknown) {
  if (raw === undefined) return;
  if (!Array.isArray(raw) || raw.length > 100 || !raw.every(isConnectorToolIdentity))
    throw Error("连接器工具规则无效，每次最多保存 100 条连接器工具规则");
  return [...new Map(raw.map(({ connectorSlug, toolName }) => {
    const identity = { connectorSlug, toolName };
    return [connectorToolRuleId(identity), identity] as const;
  })).values()];
}

function within(directory: string, path: string) {
  const part = relative(directory, path);
  return !isAbsolute(part) && part.split(/[\\/]/, 1)[0] !== "..";
}

const actionLabels = { read: "读取", create: "新建", overwrite: "覆盖", delete: "删除" };
const fileRuleRank = { inherit: 0, ask: 1, block: 2 };

function matchFileRules(files: readonly FileSecurityTarget[], rules: SecurityRules) {
  const directories = directorySecurityRules(rules);
  let match: { rule: DirectorySecurityRule; action: FileSecurityAction } | undefined;
  for (const { path, action } of files) {
    const rule = directories.reduce<DirectorySecurityRule | undefined>((best, candidate) => {
      if (!within(candidate.directory, path)) return best;
      if (!best || candidate.priority > best.priority ||
          (candidate.priority === best.priority && fileRuleRank[candidate.actions[action]] > fileRuleRank[best.actions[action]]))
        return candidate;
      return best;
    }, undefined);
    if (rule && (!match || fileRuleRank[rule.actions[action]] > fileRuleRank[match.rule.actions[match.action]]))
      match = { rule, action };
  }
  return match;
}

export function redactSecurityText(text: string) {
  return text.replace(/((?:\b(?:authorization|x-api-key|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password|token)|密码|密钥|令牌)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[已隐藏\]|(?:bearer\s+)?[^\s,;&#}\]]+)/gi, "$1[已隐藏]")
    .replace(/\bBearer\s+[a-z0-9._~+/=-]{8,}/gi, "Bearer [已隐藏]")
    .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g, "[已隐藏的私钥]");
}

export class SecurityPolicy {
  constructor(private db: DatabaseSync, private changed?: () => void, private managed?: ManagedSecurityRules) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS security_rules(
        id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, data TEXT NOT NULL
      );
      INSERT OR IGNORE INTO security_rules VALUES(1, 1,
        '{"protectedDirectories":[],"blockedSites":[],"blockedTools":[],"disableFullAccess":false}');
      CREATE TABLE IF NOT EXISTS security_audit(
        id TEXT PRIMARY KEY, run TEXT NOT NULL, owner TEXT NOT NULL, taskTitle TEXT NOT NULL, tool TEXT NOT NULL,
        target TEXT NOT NULL, decision TEXT NOT NULL, reason TEXT NOT NULL, ruleVersion INTEGER NOT NULL,
        outcome TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS security_audit_time ON security_audit(at DESC);
      UPDATE security_audit SET outcome='failed' WHERE outcome IN ('pending','confirmed');
    `);
    const auditColumns = new Set(db.prepare("PRAGMA table_info(security_audit)").all().map(column => column.name));
    if (!auditColumns.has("matchedRule")) db.exec("ALTER TABLE security_audit ADD COLUMN matchedRule TEXT");
    if (!auditColumns.has("connectorSlug")) db.exec("ALTER TABLE security_audit ADD COLUMN connectorSlug TEXT");
    if (!auditColumns.has("connectorTool")) db.exec("ALTER TABLE security_audit ADD COLUMN connectorTool TEXT");
  }

  rules(): SecurityRules {
    if (this.managed) return this.managed;
    const row = this.db.prepare("SELECT version, data FROM security_rules WHERE id=1").get()!;
    return { ...JSON.parse(String(row.data)), version: Number(row.version) };
  }

  save(input: SecurityRuleInput): SecurityRules {
    if (this.managed) throw Error("安全规则由设备管理员管理");
    this.db.prepare("UPDATE security_rules SET version=version+1,data=? WHERE id=1")
      .run(JSON.stringify(normaliseSecurityRules(input)));
    this.changed?.();
    return this.rules();
  }

  toolBlocked(tool: string, connector?: ConnectorToolIdentity) {
    const rules = this.rules();
    return Boolean(rules.configurationError || rules.blockedTools.includes(tool) || matchesConnectorTool(rules, connector));
  }

  hostBlocked(host: string, blockedSites = this.rules().blockedSites) {
    const name = webHost(host);
    return blockedSites.some(block => name === block || name.endsWith("." + block));
  }

  browserRestricted(host: string, rules = this.rules()) {
    return this.hostBlocked(host, rules.blockedSites) ||
      (rules.urlRules ?? []).some(rule => webHost(new URL(rule.url).hostname) === webHost(host));
  }

  evaluate(operation: SecurityOperation, rules = this.rules()): { decision: SecurityDecision; reason: string; matchedRule?: string } {
    if (rules.configurationError) return { decision: "block", reason: rules.configurationError };
    if (operation.connector && matchesConnectorTool(rules, operation.connector))
      return { decision: "block", reason: "命中禁止连接器工具规则", matchedRule: connectorToolRuleId(operation.connector) };
    if (rules.blockedTools.includes(operation.tool)) return { decision: "block", reason: "命中禁止工具规则" };
    if (operation.fullTerminal && fullAccessRestricted(rules)) return { decision: "block", reason: "设备规则已关闭完全访问" };
    if (operation.host && this.hostBlocked(operation.host, rules.blockedSites))
      return { decision: "block", reason: "命中禁止站点规则" };
    if (operation.interactiveBrowser && operation.host && this.browserRestricted(operation.host, rules))
      return { decision: "block", reason: "此站点设有网址路径规则，请使用可在访问前检查完整网址的网页读取工具" };
    if (operation.defaultDecision === "block") return { decision: "block", reason: operation.reason };
    const command = rules.commandRules?.find(rule => rule.command.toLowerCase() === operation.restrictedCommand?.toLowerCase());
    if (command?.decision === "block") return { decision: "block", reason: "命中禁止命令规则", matchedRule: command.command };
    if (operation.complexCommand && rules.commandRules?.some(rule => rule.decision === "block"))
      return { decision: "block", reason: "当前禁止命令规则要求使用可核验的单条受控命令" };
    if (operation.url) {
      const url = operation.url;
      const path = normalizePathname(url);
      const candidates = (rules.urlRules ?? []).filter(rule => webOrigin(new URL(rule.url)) === webOrigin(url));
      if (!path && candidates.length) return { decision: "block", reason: "网址路径无法按当前规则安全核验" };
      const matches = candidates.filter(rule => {
        const prefix = normalizePathname(new URL(rule.url));
        return prefix === "/" || path === prefix || Boolean(prefix && path?.startsWith(prefix + "/"));
      });
      const match = matches.find(rule => rule.decision === "block") ?? matches[0];
      if (match) return { decision: match.decision, reason: "命中网址路径规则", matchedRule: match.url };
    }
    const match = operation.files?.length ? matchFileRules(operation.files, rules) : undefined;
    if (match) {
      const decision = match.rule.actions[match.action];
      const matchedRule = redactSecurityText(`${match.rule.directory} · ${actionLabels[match.action]} · 优先级 ${match.rule.priority}`);
      if (decision === "block" || decision === "ask") return { decision, matchedRule,
        reason: decision === "block" ? "受保护目录的规则禁止" + actionLabels[match.action] : "受保护目录的规则要求确认" + actionLabels[match.action] };
      if (command) return { decision: "ask", reason: "命中命令审批规则", matchedRule: command.command };
      return { decision: operation.defaultDecision, reason: operation.reason, matchedRule };
    }
    if (command) return { decision: "ask", reason: "命中命令审批规则", matchedRule: command.command };
    return { decision: operation.defaultDecision, reason: operation.reason };
  }

  begin(source: Source, operation: SecurityOperation, sessionAllowed: boolean, approvedTargetVersion?: number) {
    const rules = this.rules();
    let { decision, reason, matchedRule } = this.evaluate(operation, rules);
    if (decision === "ask" && approvedTargetVersion === rules.version) {
      decision = "allow";
      reason = "本轮已确认此资料：" + reason;
    } else if (decision === "ask" && !matchedRule && operation.sessionKey && sessionAllowed) {
      decision = "allow";
      reason = "本会话已授权：" + reason;
    }
    const id = randomUUID();
    this.db.prepare(`INSERT INTO security_audit
      (id,run,owner,taskTitle,tool,target,decision,reason,ruleVersion,outcome,at,matchedRule,connectorSlug,connectorTool) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, source.run, source.owner, redactSecurityText(source.taskTitle), operation.tool,
        redactSecurityText(operation.target).slice(0, 1024), decision, reason,
        rules.version, decision === "block" ? "denied" : "pending", Date.now(), matchedRule ?? null,
        operation.connector?.connectorSlug ?? null, operation.connector?.toolName ?? null);
    this.changed?.();
    return {
      decision, reason, matchedRule, version: rules.version,
      update: (outcome: SecurityAuditEntry["outcome"]) => {
        this.db.prepare("UPDATE security_audit SET outcome=? WHERE id=?").run(outcome, id);
        this.changed?.();
      },
    };
  }

  auditedConnectorTools(owner: string) {
    return this.db.prepare(
      "SELECT tool,connectorSlug,connectorTool,CASE WHEN connectorSlug IS NULL THEN target ELSE '' END target" +
      " FROM security_audit WHERE (owner='' OR owner=?) AND substr(tool,1,10)='connector_' AND tool<>'connector_reconnect'" +
      " GROUP BY tool,connectorSlug,connectorTool,CASE WHEN connectorSlug IS NULL THEN target ELSE '' END" +
      " ORDER BY MAX(at) DESC LIMIT 1000"
    ).all(owner) as unknown as Pick<SecurityAuditEntry, "tool" | "connectorSlug" | "connectorTool" | "target">[];
  }

  list(owner: string, query: string): SecurityAuditEntry[] {
    const keyword = query.trim().slice(0, 200);
    return this.db.prepare(`SELECT id,taskTitle,tool,target,decision,reason,ruleVersion,outcome,at,matchedRule,connectorSlug,connectorTool FROM security_audit
      WHERE (owner='' OR owner=?) AND (
        instr(lower(taskTitle),lower(?))>0 OR instr(lower(tool),lower(?))>0 OR instr(lower(target),lower(?))>0)
      ORDER BY at DESC,rowid DESC LIMIT 100`).all(owner, keyword, keyword, keyword) as unknown as SecurityAuditEntry[];
  }

  page(owner: string, query: SecurityAuditQuery): SecurityAuditPage {
    if (!query || typeof query.text !== "string" ||
        (query.decision !== undefined && !["allow", "ask", "block"].includes(query.decision)) ||
        (query.outcome !== undefined && !["pending", "confirmed", "completed", "failed", "denied"].includes(query.outcome)) ||
        (query.from !== undefined && !Number.isSafeInteger(query.from)) ||
        (query.to !== undefined && !Number.isSafeInteger(query.to)) ||
        (query.from !== undefined && query.to !== undefined && query.from >= query.to) ||
        (query.before !== undefined && (!query.before || !Number.isSafeInteger(query.before.at) ||
          typeof query.before.id !== "string" || !/^[0-9a-f-]{36}$/.test(query.before.id))))
      throw Error("审计筛选条件无效");
    const text = query.text.trim().slice(0, 200);
    const rows = this.db.prepare(`
      SELECT id,taskTitle,tool,target,decision,reason,ruleVersion,outcome,at,matchedRule,connectorSlug,connectorTool FROM security_audit
      WHERE (owner='' OR owner=$owner)
      AND (instr(lower(taskTitle),lower($text))>0 OR instr(lower(tool),lower($text))>0 OR instr(lower(target),lower($text))>0)
      AND ($decision IS NULL OR decision=$decision) AND ($outcome IS NULL OR outcome=$outcome)
      AND ($from IS NULL OR at >= $from) AND ($to IS NULL OR at < $to)
      AND ($at IS NULL OR (at,id) < ($at,$id))
      ORDER BY at DESC,id DESC LIMIT 51
    `).all({ owner, text, decision: query.decision ?? null, outcome: query.outcome ?? null,
      from: query.from ?? null, to: query.to ?? null, at: query.before?.at ?? null, id: query.before?.id ?? null
    }) as unknown as SecurityAuditEntry[];
    const items = rows.slice(0, 50);
    const last = items.at(-1);
    return { items, next: rows.length > items.length && last ? { at: last.at, id: last.id } : undefined };
  }
}
