import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { CapabilityCatalog, Settings } from "../../packages/contracts";
import type { InstalledExpert } from "../../packages/expert-market";
import { connectors } from "../../packages/capabilities";
import type { ExpertService } from "../../packages/custom-experts";
import { skillKey, type LocalSkills } from "../../packages/local-skills";
import type { SkillEntry } from "../../packages/skills";

export function createCapabilityState(
  file: string,
  settings: () => Settings,
  experts?: ExpertService,
  localSkills?: LocalSkills,
  managedConnectors = false,
  market: () => InstalledExpert[] = () => [],
  extraSkills: () => SkillEntry[] = () => [],
) {
  let hired = new Set<string>();
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as {
        hired?: unknown;
      };
      if (Array.isArray(raw.hired))
        hired = new Set(raw.hired.map((value) => String(value)));
    } catch {}
  }
  const known = () =>
    new Set([
      ...(experts?.listEnabled().map((item) => item.manifest.id) ?? []),
      ...market().map((item) => item.id),
    ]);
  const persist = (next: Set<string>) => {
    const previous = hired;
    const temp = file + "." + process.pid + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(temp, JSON.stringify({ hired: [...next] }));
      renameSync(temp, file);
      hired = next;
    } catch (error) {
      hired = previous;
      rmSync(temp, { force: true });
      throw error;
    }
  };
  const catalog = (): CapabilityCatalog => {
    const current = settings();
    const enterprise = Boolean(current.enterprise && current.token);
    const custom = experts?.listEnabled() ?? [];
    const standalone = localSkills?.listEnabled() ?? [];
    const extra = extraSkills().filter((entry) =>
      !standalone.some(({ manifest }) => manifest.name === entry.name) &&
      !custom.some(({ manifest }) => manifest.skills.some((skill) => skill.name === entry.name)),
    );
    return {
      experts: [
        ...custom.map(({ manifest, version }) => ({
          id: manifest.id,
          name: manifest.name,
          domain: "本地专家",
          description: manifest.description,
          version: "v" + version,
          kind: "custom" as const,
          enabledVersion: version,
          skills: [],
          packageSkills: manifest.skills.map((skill) => ({
            id: skill.id,
            name: skill.name,
            version: skill.version,
            tools: skill.tools,
          })),
          skillRefs: (manifest.skillRefs ?? []).map((ref) => ({
            ...ref,
            name: standalone.find((item) => item.manifest.id === ref.id)?.manifest.name ?? ref.id,
          })),
          connectors: manifest.connectors,
          samples: manifest.samples,
          input: manifest.input,
          output: manifest.output,
          acceptance: manifest.acceptance,
          tools: manifest.tools,
          hired: hired.has(manifest.id),
        })),
        ...market().map((item) => ({
          id: item.id,
          name: item.name,
          domain: item.profession || "市场专家",
          description: item.description,
          version: "v" + item.version,
          kind: "market" as const,
          marketplace: "experts",
          bundle: item.bundle,
          installed: true,
          updateAvailable: false,
          enabledVersion: item.version,
          skills: item.skills.map((skill) => skill.id),
          packageSkills: item.skills.map((skill) => ({
            id: skill.id,
            name: skill.name,
            version: skill.version,
            tools: skill.tools,
          })),
          skillRefs: (item.skillRefs ?? []).map((ref) => ({
            ...ref,
            loading: ref.loading ?? "on-demand",
            name: item.skills.find((skill) => skill.id === ref.id)?.name ?? ref.id,
          })),
          connectors: item.connectors,
          samples: item.quickPrompts,
          input: item.defaultInitPrompt,
          output: "",
          acceptance: "",
          tools: item.tools,
          hired: hired.has(item.id),
        })),
      ],
      skills: [
        ...standalone.map(({ manifest, version }) => ({
          id: skillKey(manifest.id, version), packageId: manifest.id, version,
          versions: localSkills!.versions(manifest.id),
          source: "user" as const, name: manifest.name, category: manifest.category || "本地技能",
          description: manifest.description, tools: manifest.tools, connectors: manifest.connectors,
          applicableTo: [
            ...custom.map(({ manifest: item }) => item.id),
            ...market().map((item) => item.id),
          ],
          installed: localSkills!.isInstalled(manifest.id),
          disabled: localSkills!.isDisabled(manifest.id),
          input: manifest.input, output: manifest.output, samples: manifest.samples,
        })),
        ...custom.flatMap(({ manifest, version }) => manifest.skills.map((skill) => ({
          id: manifest.id + "/" + version + "/" + skill.id, version: skill.version,
          source: "expert" as const, name: skill.name, category: "专家随包技能",
          description: "随 " + manifest.name + " 使用", tools: skill.tools,
          applicableTo: [manifest.id], installed: true,
        }))),
        ...extra.map((entry) => ({
          id: entry.key,
          name: entry.name,
          category: entry.source === "project" ? "项目技能" : entry.source === "bundled" ? "内置技能" : "技能市场",
          description: entry.description,
          tools: entry.allowedTools,
          applicableTo: [...custom.map(({ manifest }) => manifest.id), ...market().map((item) => item.id)],
          installed: true,
          source: entry.source,
          version: entry.version,
          // 市场技能需要用 slug 关联市场条目、安装版本和卸载入口；内置/项目技能没有包操作
          ...(entry.source === "market"
            ? { packageId: entry.marketSlug ?? entry.sourceId }
            : {}),
        })),
      ],
      connectors: (managedConnectors ? [] : connectors.filter((connector) => connector.kind !== "oauth")).map((connector) => ({
        ...connector,
        bound:
          connector.id === "enterprise-knowledge" ? enterprise : false,
        available:
          connector.id === "enterprise-knowledge" ? enterprise : true,
      })),
      skillDrafts: (localSkills?.listDrafts() ?? [])
        .filter((draft) => !draft.sessionId)
        .map((draft) => ({
          ...draft, name: draft.name === "未命名专家" ? "未命名技能" : draft.name,
        })),
    };
  };
  return {
    catalog,
    isHired(id: string) {
      return known().has(id) && hired.has(id);
    },
    setHired(id: string, value: boolean) {
      if (!known().has(id)) throw Error("专家不存在");
      const next = new Set(hired);
      if (value) next.add(id);
      else next.delete(id);
      persist(next);
      return catalog();
    },
  };
}
