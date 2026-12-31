import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { createExpertService } from "../custom-experts";
import type { ExpertDraftPatch } from "../contracts";
import type { SkillEntry } from "../skills";
import { readSkillActions } from "../skills/actions";

export const isSkillId = (id: string) => /^skill-[a-f0-9]{8}$/.test(id);
export const skillKey = (id: string, version: string) => id + "@" + version;
export const parseSkillKey = (key: string) => /^(skill-[a-f0-9]{8})@([1-9][0-9]{0,4})$/.exec(key);
const maxPackageSize = 24 * 1024 * 1024;

export function createLocalSkills(root: string) {
  const service = createExpertService(root, true);
  const registryFile = join(root, "agent-created-skills.json");
  function readRegistry(): Record<string, { name: string; createdAt: string }> {
    try {
      const raw = JSON.parse(readFileSync(registryFile, "utf8"));
      return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    } catch {
      return {};
    }
  }
  function writeRegistry(value: Record<string, { name: string; createdAt: string }>) {
    const temp = registryFile + "." + randomUUID() + ".tmp";
    writeFileSync(temp, JSON.stringify(value, null, 2));
    renameSync(temp, registryFile);
  }
  function recordAgentCreated(id: string, name: string) {
    const registry = readRegistry();
    registry[id] = { name, createdAt: new Date().toISOString() };
    writeRegistry(registry);
  }
  function removeAgentCreated(id: string) {
    const registry = readRegistry();
    if (!(id in registry)) return;
    delete registry[id];
    writeRegistry(registry);
  }
  function marker(id: string) {
    if (!isSkillId(id)) throw Error("技能编号无效");
    return join(root, id + ".uninstalled");
  }
  function setInstalled(id: string, value: boolean) {
    // 校验技能存在即可；不要走专家服务的 resolveExpert——
    // 那会按"专家未启用"抛错，且语义与技能停用/启用无关。
    if (!service.listEnabled().some(({ manifest }) => manifest.id === id))
      throw Error("技能不存在");
    if (value) {
      rmSync(marker(id), { force: true });
      return;
    }
    const target = marker(id), temp = target + "." + randomUUID() + ".tmp";
    writeFileSync(temp, "");
    renameSync(temp, target);
  }
  function isDisabled(id: string) {
    return existsSync(marker(id));
  }
  function uninstall(id: string) {
    if (!isSkillId(id)) throw Error("技能编号无效");
    removeAgentCreated(id);
    const trashRoot = join(root, ".trash");
    mkdirSync(trashRoot, { recursive: true });
    try {
      for (const entry of readdirSync(trashRoot)) {
        if (entry.startsWith(id + "-")) rmSync(join(trashRoot, entry), { recursive: true, force: true });
      }
      const targets = [
        { path: join(root, "drafts", id), name: "drafts" },
        { path: join(root, "library", id), name: "library" },
        { path: marker(id), name: "disabled" },
      ].filter((item) => existsSync(item.path));
      if (!targets.length) return;
      const trash = join(trashRoot, id + "-" + randomUUID());
      mkdirSync(trash, { recursive: true });
      for (const target of targets) {
        const destination = join(trash, target.name);
        mkdirSync(destination, { recursive: true });
        renameSync(target.path, join(destination, id));
      }
      rmSync(trash, { recursive: true, force: true });
    } catch {
      throw Error("技能卸载未完成，文件可能被占用，请关闭相关任务后重试");
    }
  }
  function importPackage(path: string) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw Error("技能来源不能是符号链接");
    const directory = stat.isDirectory() ? path : undefined;
    if (directory) path = join(directory, "SKILL.md");
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.size > maxPackageSize)
      throw Error("请选择不超过 24 MiB 的本地技能文件");
    const raw = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
    let configuration: ExpertDraftPatch;
    let resources: Array<{ name: string; content: string }> = [];
    if (basename(path).toLowerCase() === "skill.md") {
      const parts = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(raw);
      const field = (key: string) => parts?.[1].match(new RegExp("^" + key + ": *([^\\r\\n]+)", "m"))?.[1].trim()
        .replace(/^["']|["']$/g, "");
      const allowed = (field("allowed-tools") || field("allowedTools"))
        ?.replace(/^\[|\]$/g, "")
        .split(/[\s,]+/)
        .filter(Boolean);
      const category = (field("category") || "").trim().slice(0, 40);
      configuration = {
        name: field("name") || "导入的技能",
        description: field("description") || "本地导入的工作方法",
        instructions: parts?.[2] ?? raw,
        actions: directory ? readSkillActions(directory) : undefined,
        ...(allowed?.length ? { tools: allowed } : {}),
        ...(category ? { category } : {}),
      };
      if (directory) {
        const resourceDir = join(directory, "resources");
        if (existsSync(resourceDir)) {
          const info = lstatSync(resourceDir);
          if (!info.isDirectory() || info.isSymbolicLink()) throw Error("技能资源目录无效");
          const files = readdirSync(resourceDir);
          if (files.length > 20) throw Error("技能资源最多 20 项");
          let total = 0;
          resources = files.map((name) => {
            const source = join(resourceDir, name);
            const file = lstatSync(source);
            total += file.size;
            if (!file.isFile() || file.isSymbolicLink() || file.size > 10 * 1024 * 1024 ||
                total > 16 * 1024 * 1024)
              throw Error("技能资源必须是普通文件且不能超过大小限制");
            return { name, content: readFileSync(source).toString("base64") };
          });
        }
      }
    } else {
      const bundle = JSON.parse(raw);
      if (bundle?.format !== "enjiu-skill-1" || !Array.isArray(bundle.resources) || bundle.resources.length > 20)
        throw Error("技能包格式不支持");
      const { name, description, category, input, output, acceptance, samples, tools, connectors } = bundle.configuration ?? {};
      configuration = { name, description, category, input, output, acceptance, samples, tools, connectors,
        instructions: bundle["SKILL.md"], actions: bundle.actions };
      for (const key of Object.keys(configuration) as (keyof ExpertDraftPatch)[])
        if (configuration[key] === undefined) delete configuration[key];
      resources = bundle.resources;
    }
    if (typeof configuration.instructions !== "string" || !configuration.instructions.trim())
      throw Error("SKILL.md 正文为空");
    const names = new Set<string>();
    for (const file of resources) {
      if (!file || typeof file.name !== "string" ||
          !/^[\p{L}\p{N}_ .()-]{1,100}\.(?:md|txt|docx)$/iu.test(file.name) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(file.name) ||
          file.name.includes("..") || names.has(file.name.toLowerCase()) ||
          typeof file.content !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.content) ||
          Buffer.byteLength(file.content, "base64") > 10 * 1024 * 1024 ||
          !Buffer.from(file.content, "base64").length)
        throw Error("技能包资源名称、内容或大小无效");
      names.add(file.name.toLowerCase());
    }
    const temporary = mkdtempSync(join(tmpdir(), "steplume-skill-import-"));
    try {
      const sources = resources.map((file) => {
        const temporaryFile = join(temporary, file.name);
        writeFileSync(temporaryFile, Buffer.from(file.content, "base64"));
        return { name: file.name, source: temporaryFile };
      });
      return service.createDraft({ patch: configuration, resources: sources });
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }
  function packageContents(id: string) {
    const { version, manifest, instructions, resources, actions } = service.resolveExpert(id);
    const { name, description, category, input, output, acceptance, samples, tools, connectors } = manifest;
    const total = resources.reduce((sum, resource) => sum + resource.size, 0);
    if (resources.length > 20 || total > 16 * 1024 * 1024) throw Error("技能包资源超出导出限制");
    return {
      format: "enjiu-skill-1",
      version,
      configuration: { name, description, category, input, output, acceptance, samples, tools, connectors },
      "SKILL.md": instructions,
      ...(actions ? { actions } : {}),
      resources: resources.map((item) => ({
        name: item.name,
        content: readFileSync(service.resourceFile(id, item.name, version).path).toString("base64"),
      })),
    };
  }
  function exportPackage(id: string, path: string) {
    writeFileSync(path, JSON.stringify(packageContents(id), null, 2), { flag: "wx" });
  }
  function entry(id: string, version: string): SkillEntry {
    const resolved = service.resolveExpert(id, version);
    const { manifest } = resolved;
    return {
      key: skillKey(id, version),
      name: manifest.name,
      category: manifest.category ?? "",
      description: manifest.description,
      source: "user",
      version,
      dir: resolved.dir,
      instructions: resolved.instructions,
      resources: manifest.resources.map(({ name, path, kind }) => ({ name, path, kind })),
      actions: resolved.actions,
      allowedTools: manifest.tools,
      userInvocable: true,
      disableModelInvocation: false,
    };
  }
  function trialEntry(id: string, revision: number | undefined): SkillEntry {
    const draft = service.getOpenDraft(id);
    if (draft.revision !== revision) throw Error("技能草稿已修改，请重新试运行");
    service.validateForEnable(draft);
    const version = "draft-" + draft.revision;
    return {
      key: skillKey(draft.id, version),
      name: draft.name,
      category: draft.category ?? "",
      description: draft.description,
      source: "user",
      version,
      dir: join(root, "drafts", draft.id),
      instructions: draft.instructions,
      resources: draft.resources.map(({ name, path, kind }) => ({ name, path, kind })),
      actions: draft.actions,
      allowedTools: draft.tools,
      userInvocable: true,
      disableModelInvocation: false,
    };
  }
  return {
    ...service,
    importPackage,
    exportPackage,
    packageContents,
    entry,
    trialEntry,
    setInstalled,
    isInstalled: (id: string) =>
      existsSync(join(root, "library", id, "current.json")) && !existsSync(marker(id)),
    isDisabled,
    uninstall,
    recordAgentCreated,
    removeAgentCreated,
    listAgentCreated: () => readRegistry(),
  };
}

export type LocalSkills = ReturnType<typeof createLocalSkills>;
