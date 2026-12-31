import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import type { SkillAction } from "../contracts";
import { readSkillActions } from "./actions";

export type SkillSource = "project" | "user" | "expert" | "market" | "bundled";

export interface SkillResource {
  name: string;
  path: string;
  kind: "text" | "docx";
}

export interface SkillEntry {
  key: string;
  name: string;
  category?: string;
  description: string;
  source: SkillSource;
  sourceId?: string;
  version: string;
  dir: string;
  instructions: string;
  resources: SkillResource[];
  actions?: SkillAction[];
  allowedTools: string[];
  userInvocable: boolean;
  disableModelInvocation: boolean;
  marketSlug?: string;
  requiresApproval?: boolean;
}

export interface SkillCatalogOptions {
  maxDescription?: number;
  maxTotal?: number;
  protectedSources?: SkillSource[];
}

const MAX_DESCRIPTION = 200;
const MAX_TOTAL = 12_000;

function frontmatter(text: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!match) return { fields: new Map<string, string>(), body: text.trim() };
  const fields = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    const item = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (item) fields.set(item[1].toLowerCase(), item[2].trim().replace(/^["']|["']$/g, ""));
  }
  return { fields, body: match[2].trim() };
}

function list(value: string | undefined) {
  if (!value) return [];
  return value.replace(/^\[|\]$/g, "").split(/[\s,]+/).filter(Boolean);
}

export function parseSkillDirectory(options: {
  dir: string;
  key: string;
  source: SkillSource;
  sourceId?: string;
  version: string;
}): SkillEntry {
  const dir = realpathSync(options.dir);
  if (lstatSync(options.dir).isSymbolicLink()) throw Error("技能目录不能是符号链接");
  const entry = join(dir, "SKILL.md");
  const info = lstatSync(entry);
  if (!info.isFile() || info.isSymbolicLink()) throw Error("技能缺少 SKILL.md");
  if (info.size > 1024 * 1024) throw Error("SKILL.md 超过 1 MiB");
  const parsed = frontmatter(readFileSync(entry, "utf8").replace(/^\uFEFF/, ""));
  const name = parsed.fields.get("name") || options.key;
  const category = (parsed.fields.get("category") || "").trim().slice(0, 40);
  const description = parsed.fields.get("description") || name;
  const resources: SkillResource[] = [];
  const resourceDir = join(dir, "resources");
  try {
    if (lstatSync(resourceDir).isDirectory()) {
      for (const file of readdirSync(resourceDir, { withFileTypes: true })) {
        if (!file.isFile() || file.isSymbolicLink()) continue;
        const path = join(resourceDir, file.name);
        const rel = relative(dir, path).split(sep).join("/");
        if (!/^resources\/[^\\/:*?"<>|\x00-\x1f]{1,100}\.(md|txt|docx)$/i.test(rel)) continue;
        resources.push({
          name: file.name,
          path: rel,
          kind: /\.docx$/i.test(extname(file.name)) ? "docx" : "text",
        });
        if (resources.length >= 20) break;
      }
    }
  } catch {}
  return {
    key: options.key,
    name,
    category,
    description,
    source: options.source,
    sourceId: options.sourceId,
    version: options.version,
    dir,
    instructions: parsed.body,
    resources,
    actions: options.source === "project" ? undefined : readSkillActions(dir),
    allowedTools: list(parsed.fields.get("allowed-tools") ?? parsed.fields.get("allowedtools")),
    userInvocable: parsed.fields.get("userinvocable") !== "false",
    disableModelInvocation: parsed.fields.get("disablemodelinvocation") === "true",
  };
}

export function dedupeSkills(entries: SkillEntry[]) {
  const priority: Record<SkillSource, number> = {
    project: 0,
    user: 1,
    market: 2,
    expert: 3,
    bundled: 4,
  };
  const sorted = [...entries].sort(
    (a, b) => priority[a.source] - priority[b.source] || a.name.localeCompare(b.name),
  );
  const seen = new Set<string>();
  return sorted.filter((entry) => {
    const key = entry.name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function formatSkillCatalog(entries: SkillEntry[], options: SkillCatalogOptions = {}) {
  const maxDescription = options.maxDescription ?? MAX_DESCRIPTION;
  const maxTotal = options.maxTotal ?? MAX_TOTAL;
  const protectedSources = new Set(options.protectedSources ?? ["market", "bundled"]);
  const ordered = [
    ...entries.filter((entry) => protectedSources.has(entry.source)),
    ...entries.filter((entry) => !protectedSources.has(entry.source)),
  ];
  const groups = new Map<string, SkillEntry[]>();
  for (const entry of ordered) {
    const group = entry.source + (entry.sourceId ? ":" + entry.sourceId : "");
    groups.set(group, [...(groups.get(group) ?? []), entry]);
  }
  const lines = ["<available_skills>"];
  let used = 0;
  let omitted = 0;
  for (const [group, rows] of groups) {
    const header = "skills under " + group + ":";
    if (used + header.length + 1 > maxTotal) {
      omitted += rows.length;
      continue;
    }
    lines.push(header);
    used += header.length + 1;
    for (const entry of rows) {
      const description =
        entry.description.length > maxDescription
          ? entry.description.slice(0, maxDescription) + "…"
          : entry.description;
      const line = "- " + entry.name + ": " + description;
      if (used + line.length + 1 > maxTotal) {
        omitted++;
        continue;
      }
      lines.push(line);
      used += line.length + 1;
    }
  }
  if (omitted) lines.push("Omitted skills: " + omitted + ".");
  lines.push("</available_skills>");
  return {
    text: lines.join("\n"),
    omitted,
    commands: entries.filter((entry) => entry.userInvocable).map((entry) => entry.name),
  };
}

export function loadSkill(
  entries: SkillEntry[],
  keyOrName: string,
  sessionId = "",
  args: Record<string, string> = {},
) {
  const entry =
    entries.find((item) => item.key === keyOrName) ??
    entries.find((item) => item.name === keyOrName);
  if (!entry) throw Error("技能不存在：" + keyOrName);
  let instructions = entry.instructions.replaceAll("${sessionId}", sessionId);
  for (const [name, value] of Object.entries(args))
    instructions = instructions.replaceAll("${" + name + "}", value);
  return {
    key: entry.key,
    name: entry.name,
    baseDirectory: entry.dir,
    instructions,
    resources: entry.resources,
  };
}