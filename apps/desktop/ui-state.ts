import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { UiSelection } from "../../packages/contracts";

const clean = (value: unknown) =>
  typeof value === "string" ? value.slice(0, 200) : "";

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
    };
  } catch {
    return { workspace: "", session: "", sidebarCollapsed: false };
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
  };
  writeFileSync(file + ".tmp", JSON.stringify(next));
  renameSync(file + ".tmp", file);
  return next;
}