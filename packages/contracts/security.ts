export interface SecurityRules {
  version: number;
  managed?: boolean;
  configurationError?: string;
  protectedDirectories: string[];
  directoryRules?: DirectorySecurityRule[];
  blockedSites: string[];
  blockedTools: string[];
  blockedConnectorTools?: ConnectorToolIdentity[];
  commandRules?: CommandSecurityRule[];
  urlRules?: UrlSecurityRule[];
  disableFullAccess: boolean;
  modelReview?: boolean;
  operationReview?: boolean;
  toolContentProtection?: boolean;
  sensitiveData?: SensitiveDataPolicy;
  fileProtection?: FileProtectionSettings;
}

export type SecurityRuleInput = Omit<SecurityRules, "version" | "managed" | "configurationError">;
export interface ConnectorToolIdentity {
  connectorSlug: string;
  toolName: string;
}

export function isConnectorToolIdentity(value: unknown): value is ConnectorToolIdentity {
  if (!value || typeof value !== "object") return false;
  const { connectorSlug, toolName } = value as Partial<ConnectorToolIdentity>;
  return typeof connectorSlug === "string" && /^[a-z][a-z0-9-]{2,48}$/.test(connectorSlug) &&
    typeof toolName === "string" && toolName.length <= 128 && !!toolName.trim() &&
    toolName.isWellFormed() && !/[\u0000-\u001f\u007f]/.test(toolName);
}

export function connectorToolRuleId(identity: ConnectorToolIdentity) {
  return "connector:" + identity.connectorSlug + "/" + encodeURIComponent(identity.toolName);
}

export function matchesConnectorTool(rules: Pick<SecurityRules, "blockedConnectorTools">, identity?: ConnectorToolIdentity) {
  return !!identity && !!rules.blockedConnectorTools?.some(rule =>
    rule.connectorSlug === identity.connectorSlug && rule.toolName === identity.toolName);
}

export const securityToolGroups = ["文件", "表格与文档", "网页", "终端", "技能", "连接器"] as const;

export interface SecurityToolOption {
  id: string;
  name: string;
  description: string;
  group: typeof securityToolGroups[number];
  connector?: ConnectorToolIdentity;
  connectorName?: string;
  aliases?: string[];
}

export type SecurityDecision = "allow" | "ask" | "block";
export const fileSecurityActions = ["read", "create", "overwrite", "delete"] as const;
export type FileSecurityAction = (typeof fileSecurityActions)[number];
export type FileRuleDecision = "inherit" | "ask" | "block";
export const controlledCommands = ["Get-Date", "Get-Location", "Get-ChildItem", "Get-Content", "Remove-Item"] as const;
export type ControlledCommand = (typeof controlledCommands)[number];
export type RestrictedDecision = "ask" | "block";
export type SensitiveDataPolicy = "off" | RestrictedDecision;

export interface CommandSecurityRule {
  command: ControlledCommand;
  decision: RestrictedDecision;
}

export interface UrlSecurityRule {
  url: string;
  decision: RestrictedDecision;
}

export interface DirectorySecurityRule {
  directory: string;
  priority: number;
  actions: Record<FileSecurityAction, FileRuleDecision>;
}

export interface FileProtectionSettings {
  totalBackupMiB: number;
  fileBackupMiB: number;
  preferTrash: boolean;
  bulkDeleteThreshold: number;
}

export const defaultFileProtection: FileProtectionSettings = {
  totalBackupMiB: 0, fileBackupMiB: 0, preferTrash: false, bulkDeleteThreshold: 0,
};

export function directorySecurityRules(rules: Pick<SecurityRules, "protectedDirectories" | "directoryRules">): DirectorySecurityRule[] {
  return [
    ...(rules.directoryRules ?? []),
    ...rules.protectedDirectories.map((directory): DirectorySecurityRule => ({
      directory,
      priority: 0,
      actions: { read: "inherit", create: "ask", overwrite: "ask", delete: "ask" },
    })),
  ];
}

export function fullAccessRestricted(rules: SecurityRules) {
  return rules.disableFullAccess || Boolean(rules.managed && (rules.blockedSites.length || rules.blockedTools.length || rules.blockedConnectorTools?.length ||
    rules.commandRules?.length || rules.urlRules?.length ||
    (rules.sensitiveData && rules.sensitiveData !== "off") ||
    rules.fileProtection?.preferTrash || rules.fileProtection?.bulkDeleteThreshold ||
    rules.fileProtection?.totalBackupMiB || rules.fileProtection?.fileBackupMiB ||
    directorySecurityRules(rules).some(rule => fileSecurityActions.some(action => rule.actions[action] !== "inherit"))));
}

export interface SecurityAuditEntry {
  id: string;
  taskTitle: string;
  tool: string;
  connectorSlug?: string | null;
  connectorTool?: string | null;
  target: string;
  decision: SecurityDecision;
  reason: string;
  matchedRule?: string | null;
  ruleVersion: number;
  outcome: "pending" | "confirmed" | "completed" | "failed" | "denied";
  at: number;
}

export interface SecurityAuditQuery {
  text: string;
  decision?: SecurityDecision;
  outcome?: SecurityAuditEntry["outcome"];
  from?: number;
  to?: number;
  before?: { at: number; id: string };
}

export interface SecurityAuditPage {
  items: SecurityAuditEntry[];
  next?: NonNullable<SecurityAuditQuery["before"]>;
}
