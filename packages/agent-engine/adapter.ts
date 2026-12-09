import { DeepSeekHarness } from "@deepseek-ai/dsh-sdk-client";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Settings } from "../contracts";
import type { AgentSpec } from "./agents";
import { teamPlugins } from "./team";
import {
  activeProvider,
  piAiProviders,
  providerMeta,
  providerSettings,
} from "../model-providers";
export async function harness(options: {
  home: string;
  compileCache?: string;
  signal?: AbortSignal;
  root: string;
  settings: Settings;
  kb: boolean;
  tools?: string[];
  toolDefs?: Array<{
    name: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
  }>;
  skillCatalog?: string;
  spec: AgentSpec;
  session: string;
  team?: boolean;
  ask: (message: string, kind: "approval" | "question") => Promise<string>;
} & ({ plugin: string; pipe: string; key: string } | { plugin?: undefined; pipe?: undefined; key?: undefined })) {
  const { home, root, plugin, pipe, key, settings, session } = options;
  const spec = options.spec,
    tools = options.tools ?? spec.tools;
  const provider = activeProvider(settings),
    connection = providerSettings(settings);
  await mkdir(home, { recursive: true });
  const patches: Record<string, unknown>[] = [
    ...[
      "persistent-bash",
      "persistent-pwsh",
      "tool-fs",
      "tool-working-directory",
    ].map((id) => ({ id, disabled: true })),
    {
      id: "sandbox-policy",
      config: { mode: "read-only", workspaceRoot: root },
    },
  ];
  const plugins = [
    ...(options.team ? teamPlugins() : []),
    ...(plugin ? [{ id: "steplume-tools", name: pathToFileURL(plugin).href }] : []),
  ];
  if (plugins.length) patches.push({ insert: plugins });
  const piAi = piAiProviders(settings);
  if (piAi)
    patches.push({
      insert: [
        {
          id: "llm-pi-ai",
          name: "@deepseek-ai/dsh-llm-pi-ai",
          config: { providers: piAi },
        },
      ],
    });
  const patch = join(home, "desktop.patch.yml");
  await writeFile(patch, JSON.stringify(patches));
  const env: NodeJS.ProcessEnv = {};
  for (const name of [
    "SystemRoot",
    "WINDIR",
    "PATH",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "COMSPEC",
    "PATHEXT",
    "SystemDrive",
    "HOMEDRIVE",
    "HOMEPATH",
  ])
    if (process.env[name]) env[name] = process.env[name];
  Object.assign(env, {
    ELECTRON_RUN_AS_NODE: "1",
    ...(options.compileCache ? { NODE_COMPILE_CACHE: options.compileCache } : {}),
    [providerMeta(provider).apiKeyEnv]: connection.apiKey,
    ...(plugin ? { STEPLUME_PIPE: pipe, STEPLUME_PIPE_KEY: key } : {}),
    STEPLUME_TOOLS: JSON.stringify(tools),
    ...(options.toolDefs?.length
      ? { STEPLUME_TOOL_DEFS: JSON.stringify(options.toolDefs.slice(0, 80)) }
      : {}),
    STEPLUME_SKILL_CATALOG: options.skillCatalog ?? "",
    STEPLUME_SESSION: session,
    DSH_SYSTEM_PROMPT: spec.prompt,
    ...(options.team ? { STEPLUME_TEAM_ROOT: session } : {}),
  });
  const h = new DeepSeekHarness({
    cwd: root,
    processCwd: home,
    dshHome: home,
    profile: "sdk-minimal",
    patches: [patch],
    env,
    provider,
    model: settings.model,
    approvalRequests: true,
    initializeTimeoutMs: 45000,
    onUserQuestion: async (req) => {
      if (req.sessionId !== session) return { cancelled: true };
      const answers = [];
      for (const q of req.questions) {
        const reply = await options.ask(
          q.question + " " + (q.options ?? []).map((o) => o.label).join(" / "),
          "question",
        );
        answers.push(
          q.options?.some((o) => o.label === reply)
            ? { id: q.id, selected: [reply] }
            : { id: q.id, selected: [], custom: reply },
        );
      }
      return { answers };
    },
  });
  options.signal?.throwIfAborted();
  h.client.start();
  h.client.onRequest(async (method, params) => {
    if (
      method !== "approval/request" ||
      params.sessionId !== session ||
      !tools.includes(String(params.toolName))
    )
      return { outcome: "rejected" };
    return {
      outcome:
        (await options.ask(
          String(params.toolName) + " " + String(params.reason ?? ""),
          "approval",
        )) === "allow"
          ? "allowed-once"
          : "rejected",
    };
  });
  return h;
}
