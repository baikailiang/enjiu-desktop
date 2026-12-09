import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultSkillActionLanguage, skillActionLanguage, type SkillAction } from "../contracts";

export const skillActionsFile = "actions.json";
export const maxSkillActionsManifestBytes = 256 * 1024;
export const maxSkillActionJsonBytes = 64 * 1024;

export function skillActionJson(value: unknown, maxBytes = maxSkillActionJsonBytes) {
  const json = JSON.stringify(value, (_, item: unknown) => {
    if (item === undefined || (typeof item === "number" && !Number.isFinite(item)))
      throw Error("动作输入和输出必须是有效的 JSON 数据");
    return item;
  });
  if (typeof json !== "string" || Buffer.byteLength(json) > maxBytes)
    throw Error("动作 JSON 数据过大或无效");
  return json;
}

export function parseSkillActions(value: unknown): SkillAction[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 4) throw Error("每项技能最多包含 4 个脚本动作");
  const ids = new Set<string>();
  function text(value: unknown, label: string, max: number) {
    if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0"))
      throw Error("脚本动作的" + label + "为空或过长");
    return value.trim();
  }
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw Error("脚本动作格式无效");
    const id = text(item.id, "编号", 40);
    if (!/^[a-z][a-z0-9_-]{1,39}$/.test(id) || ids.has(id)) throw Error("脚本动作编号无效或重复：" + id);
    ids.add(id);
    const { language, description, input, output, script, cases } = item;
    if (language !== undefined && language !== "javascript" && language !== "powershell")
      throw Error("脚本动作目前支持 JavaScript 和 PowerShell：" + id);
    if (!Array.isArray(cases) || !cases.length || cases.length > 3)
      throw Error("脚本动作需提供 1 到 3 个包含输入和预期输出的测试样例：" + id);
    return {
      id,
      ...(language === undefined ? {} : { language }),
      description: text(description, "说明", 300),
      input: text(input, "输入说明", 600),
      output: text(output, "输出说明", 600),
      script: text(script, "脚本源码", 12000),
      cases: cases.map((example) => {
        if (!example || typeof example !== "object" || Array.isArray(example))
          throw Error("脚本动作测试样例格式无效：" + id);
        return {
          input: JSON.parse(skillActionJson(example.input, 4096)),
          expected: JSON.parse(skillActionJson(example.expected, 4096)),
        };
      }),
    };
  });
}

export function generatedSkillActions(actions: SkillAction[], previous: SkillAction[] = []) {
  return actions.map(action => {
    if (action.language) return action;
    const prior = previous.find(item => item.id === action.id);
    if (prior && !prior.language) return action;
    return { ...action, language: prior?.language ?? defaultSkillActionLanguage };
  });
}

export function readSkillActions(dir: string) {
  const path = join(dir, skillActionsFile);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return undefined;
  if (!info.isFile() || info.size > maxSkillActionsManifestBytes) throw Error("技能动作清单无效：" + skillActionsFile);
  const actions = parseSkillActions(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
  return actions.length ? actions : undefined;
}

export function writeSkillActions(dir: string, actions?: SkillAction[]) {
  if (!actions?.length) return false;
  writeFileSync(join(dir, skillActionsFile), skillActionJson(actions, maxSkillActionsManifestBytes));
  return true;
}

export function describeSkillActions(actions?: SkillAction[]) {
  return actions?.map(action => ({
    id: action.id, language: skillActionLanguage(action), description: action.description,
    input: action.input, output: action.output, exampleCount: action.cases.length,
  }));
}
