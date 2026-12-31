import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { UiSelection } from "../../packages/contracts";

const clean = (value: unknown) =>
  typeof value === "string" ? value.slice(0, 200) : "";

const DEFAULT_SIDEBAR_WIDTH = 280;
const LEGACY_DEFAULT_SIDEBAR_WIDTH = 256;

const width = (value: unknown) => {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_SIDEBAR_WIDTH;
  const rounded = Math.round(n);
  // 旧版本未自定义宽度时落盘的是旧默认值，升级后跟随新的默认宽度。
  if (rounded === LEGACY_DEFAULT_SIDEBAR_WIDTH) return DEFAULT_SIDEBAR_WIDTH;
  return Math.min(480, Math.max(200, rounded));
};
function ids(value: unknown) {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string =>
    typeof id === "string" && /^[\w-]{1,80}$/.test(id)))].slice(0, 200) : undefined;
}
function tree(row: Record<string, unknown>) {
  const expandedGroupIds = ids(row.expandedGroupIds);
  return {
    ...(typeof row.workspaceTreeOpen === "boolean" ? { workspaceTreeOpen: row.workspaceTreeOpen } : {}),
    ...(Array.isArray(row.expandedWorkspaceIds) ? {
      expandedWorkspaceIds: [...new Set(row.expandedWorkspaceIds.filter((id): id is string =>
        typeof id === "string" && /^[\w-]{1,80}$/.test(id)))].slice(0, 200),
    } : {}),
    ...(typeof row.groupsOpen === "boolean" ? { groupsOpen: row.groupsOpen } : {}),
    ...(expandedGroupIds ? { expandedGroupIds } : {}),
  };
}

export function readSelection(file: string): UiSelection {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<
      string,
      unknown
    >;
    return {
      workspace: clean(raw?.workspace),
      session: clean(raw?.session),
      sidebarCollapsed: raw?.sidebarCollapsed === true,
      sidebarWidth: width(raw?.sidebarWidth),
      ...tree(raw ?? {}),
    };
  } catch {
    return {
      workspace: "",
      session: "",
      sidebarCollapsed: false,
      sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
    };
  }
}

export function writeSelection(file: string, value: unknown): UiSelection {
  const row =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const next = {
    workspace: clean(row.workspace),
    session: clean(row.session),
    sidebarCollapsed: row.sidebarCollapsed === true,
    sidebarWidth: width(row.sidebarWidth),
    ...tree(row),
  };
  writeFileSync(file + ".tmp", JSON.stringify(next));
  renameSync(file + ".tmp", file);
  return next;
}

function pendingIds(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((id): id is string =>
        typeof id === "string" && /^[\w-]{1,80}$/.test(id)))]
    : [];
}

export function readPendingRead(file: string): string[] {
  try {
    return pendingIds(JSON.parse(readFileSync(file, "utf8"))).slice(-500);
  } catch {
    return [];
  }
}

export function markPendingRead(file: string, ids: unknown): string[] {
  const next = [...new Set([...readPendingRead(file), ...pendingIds(ids)])].slice(-500);
  try {
    writeFileSync(file + ".tmp", JSON.stringify(next));
    renameSync(file + ".tmp", file);
  } catch {}
  return next;
}
