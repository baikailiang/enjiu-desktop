import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { CapabilityCatalog, Settings } from "../../packages/contracts";
import type { InstalledExpert } from "../../packages/expert-market";
import {
  builtInExperts,
  connectors,
  skills,
} from "../../packages/capabilities";
import { agent } from "../../packages/agent-engine/agents";
import type { ExpertService } from "../../packages/custom-experts";
import { skillKey, type LocalSkills } from "../../packages/local-skills";

export function createCapabilityState(
  file: string,
  settings: () => Settings,
  experts?: ExpertService,
  localSkills?: LocalSkills,
  managedConnectors = false,
  market: () => InstalledExpert[] = () => [],
) {
  const builtinIds = new Set(builtInExperts.map((expert) => expert.id));
  let hired = new Set(builtinIds);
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
      ...builtinIds,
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
  const activeExperts = builtInExperts.filter((expert) => !managedConnectors || expert.id !== "web");
  const activeSkills = skills.filter((skill) => !managedConnectors ||
    !skill.tools.some((tool) => /^(web_|knowledge_search$|search_rules$|read_rule$)/.test(tool)));
  const builtinTools = (id: string) => managedConnectors
    ? [...agent(id).tools.filter((tool) => !/^(web_|knowledge_search$|search_rules$|read_rule$)/.test(tool)),
       "github_list_repositories", "github_read_document"]
    : agent(id).tools;
  const catalog = (): CapabilityCatalog => {
    const current = settings();
    const enterprise = Boolean(current.enterprise && current.token);
    const custom = experts?.listEnabled() ?? [];
    const standalone = localSkills?.listEnabled() ?? [];
    return {
      experts: [
        ...activeExperts.map((expert) => ({
          ...expert,
          ...(managedConnectors ? { connectors: [],
            skills: expert.skills.filter((id) => activeSkills.some((skill) => skill.id === id)),
          } : {}),
          kind: "builtin" as const,
          enabledVersion: "1",
          packageSkills: [],
          tools: builtinTools(expert.id),
          hired: hired.has(expert.id),
        })),
        ...custom.map(({ manifest, version }) => ({
          id: manifest.id,
          name: manifest.name,
          domain: "本地专家",
          description: manifest.description,
          version: "v" + version,
          kind: "custom" as const,
          enabledVersion: version,
          skills: manifest.builtinSkills,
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
        ...activeSkills.map((skill) => ({ ...skill })),
        ...standalone.map(({ manifest, version }) => ({
          id: skillKey(manifest.id, version), packageId: manifest.id, version,
          versions: localSkills!.versions(manifest.id),
          source: "user" as const, name: manifest.name, category: manifest.category || "本地技能",
          description: manifest.description, tools: manifest.tools, connectors: manifest.connectors,
          applicableTo: [...activeExperts.map((expert) => expert.id), ...custom.map((expert) => expert.manifest.id)]
            .filter((id) => {
              const tools = custom.find((item) => item.manifest.id === id)?.manifest.tools ?? builtinTools(id);
              return manifest.tools.every((tool) => tools.includes(tool));
            }),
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
      ],
      connectors: (managedConnectors ? [] : connectors.filter((connector) => connector.kind !== "oauth")).map((connector) => ({
        ...connector,
        bound:
          connector.id === "enterprise-knowledge" ? enterprise : false,
        available:
          connector.id === "enterprise-knowledge" ? enterprise : true,
      })),
      skillDrafts: (localSkills?.listDrafts() ?? []).map((draft) => ({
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
