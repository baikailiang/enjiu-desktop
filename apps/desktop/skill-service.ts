import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { type LocalSkills } from "../../packages/local-skills";
import type { ExpertService } from "../../packages/custom-experts";
import type { ExpertMarketRegistry } from "../../packages/expert-market";
import { schoolMarketSlug } from "./school-market";
import {
  dedupeSkills,
  parseSkillDirectory,
  type SkillEntry,
  type SkillSource,
} from "../../packages/skills";

export function createSkillCatalog(options: {
  localSkills: LocalSkills;
  experts: ExpertService;
  market: ExpertMarketRegistry;
  bundledRoots?: string[];
  marketRoots?: string[];
  policy?: () => { disabled?: Set<string>; approvalRules?: Record<string, unknown> };
}) {
  function scan(root: string, source: SkillSource, sourceId?: string) {
    if (!existsSync(root)) return [] as SkillEntry[];
    const info = lstatSync(root);
    if (!info.isDirectory() || info.isSymbolicLink()) return [] as SkillEntry[];
    const entries: SkillEntry[] = [];
    for (const row of readdirSync(root, { withFileTypes: true }).slice(0, 100)) {
      if (!row.isDirectory() || row.name.startsWith(".")) continue;
      try {
        entries.push(parseSkillDirectory({
          dir: join(root, row.name),
          key: source + ":" + row.name,
          source,
          sourceId,
          version: "1",
        }));
      } catch {}
    }
    return entries;
  }
  function scanMarket(root: string) {
    if (!existsSync(root)) return [] as SkillEntry[];
    const info = lstatSync(root);
    if (!info.isDirectory() || info.isSymbolicLink()) return [] as SkillEntry[];
    const entries: SkillEntry[] = [];
    for (const item of readdirSync(root, { withFileTypes: true }).slice(0, 200)) {
      if (!item.isDirectory() || item.name.startsWith(".")) continue;
      const itemRoot = join(root, item.name);
      for (const version of readdirSync(itemRoot, { withFileTypes: true })) {
        if (!version.isDirectory() || version.name.startsWith(".")) continue;
        try {
          entries.push({
            ...parseSkillDirectory({
              dir: join(itemRoot, version.name),
              key: "market:" + item.name + "@" + version.name,
              source: "market",
              sourceId: item.name,
              version: version.name,
            }),
            marketSlug: item.name,
          });
        } catch {}
      }
    }
    return entries;
  }
  function list(context: { workspace?: string; skillKeys?: readonly string[] } = {}): SkillEntry[] {
    const entries: SkillEntry[] = [
      ...(context.workspace
        ? scan(join(context.workspace, ".enjiu", "skills"), "project")
        : []),
      ...(options.bundledRoots ?? []).flatMap((root) => scan(root, "bundled")),
      ...(options.marketRoots ?? []).flatMap((root) => scanMarket(root)),
    ];
    for (const { manifest, version } of options.localSkills.listEnabled()) {
      if (!options.localSkills.isInstalled(manifest.id)) continue;
      try {
        entries.push(options.localSkills.entry(manifest.id, version));
      } catch {}
    }
    for (const { manifest, version } of options.experts.listEnabled()) {
      try {
        const resolved = options.experts.resolveExpert(manifest.id, version);
        for (const skill of Object.values(resolved.skills)) {
          entries.push({
            key: manifest.id + "/" + skill.id + "@" + version,
            name: skill.name,
            description: skill.instructions.slice(0, 200),
            source: "expert",
            sourceId: manifest.id,
            version,
            dir: join(resolved.dir, "skills", skill.id),
            instructions: skill.instructions,
            actions: skill.actions,
            resources: [],
            allowedTools: skill.tools,
            userInvocable: true,
            disableModelInvocation: false,
          });
        }
      } catch {}
    }
    for (const item of options.market.list()) {
      try {
        const resolved = options.market.resolve(item.id, item.version);
        for (const skill of Object.values(resolved.skills)) {
          entries.push({
            key: item.id + "/" + skill.id + "@" + item.version,
            name: skill.name,
            description: skill.instructions.slice(0, 200),
            source: "market",
            sourceId: item.bundle,
            version: item.version,
            dir: join(resolved.dir, "skills", skill.id),
            instructions: skill.instructions,
            actions: skill.actions,
            resources: [],
            allowedTools: skill.tools,
            userInvocable: true,
            disableModelInvocation: false,
          });
        }
      } catch {}
    }
    const policy = options.policy?.() ?? {};
    const disabled = policy.disabled ?? new Set<string>();
    const approvalRules = policy.approvalRules ?? {};
    const unmanaged: SkillEntry[] = [];
    const managed = new Map<string, SkillEntry>();
    const pinned = new Map<string, SkillEntry>();
    const requested = new Set(context.skillKeys);
    for (const entry of entries) {
      const slug = entry.marketSlug;
      if (slug && disabled.has(slug)) continue;
      if (!schoolMarketSlug(slug)) {
        unmanaged.push(entry);
        continue;
      }
      if (requested.has(entry.key)) pinned.set(entry.key, entry);
      const previous = managed.get(slug);
      if (!previous || entry.version.localeCompare(previous.version, "en", { numeric: true }) > 0)
        managed.set(slug, entry);
    }
    for (const entry of managed.values()) pinned.set(entry.key, entry);
    return [...dedupeSkills(unmanaged), ...pinned.values()].map((entry) => ({
      ...entry,
      requiresApproval: Boolean(entry.marketSlug && approvalRules[entry.marketSlug]),
    }));
  }
  return { list };
}

export type SkillCatalog = ReturnType<typeof createSkillCatalog>;
