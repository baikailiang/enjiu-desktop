export interface SecurityRules {
  version: number;
  managed?: boolean;
  configurationError?: string;
  protectedDirectories: string[];
  directoryRules?: DirectorySecurityRule[];
  blockedSites: string[];
  blockedTools: string[];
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
  return rules.disableFullAccess || Boolean(rules.managed && (rules.blockedSites.length || rules.blockedTools.length ||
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
