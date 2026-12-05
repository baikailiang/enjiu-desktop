import type { ProviderSettings, Settings } from "../contracts";

export interface ModelProviderMeta {
  id: string;
  name: string;
  hint: string;
  defaultModel: string;
  apiKeyEnv: string;
  custom?: boolean;
}

export const defaultProvider = "deepseek-official";

export const modelProviders: ModelProviderMeta[] = [
  {
    id: "deepseek-official",
    name: "DeepSeek 官方",
    hint: "deepseek-flash / deepseek-v4-pro",
    defaultModel: "deepseek-flash",
    apiKeyEnv: "DEEPSEEK_API_KEY",
  },
  {
    id: "openai",
    name: "OpenAI",
    hint: "gpt-4.1 / gpt-5",
    defaultModel: "gpt-4.1",
    apiKeyEnv: "STEPLUME_PI_AI_KEY",
  },
  {
    id: "anthropic",
    name: "Anthropic",
    hint: "claude-sonnet-4-5 / claude-opus-4-5",
    defaultModel: "claude-sonnet-4-5",
    apiKeyEnv: "STEPLUME_PI_AI_KEY",
  },
  {
    id: "google",
    name: "Google Gemini",
    hint: "gemini-2.5-pro / gemini-2.5-flash",
    defaultModel: "gemini-2.5-pro",
    apiKeyEnv: "STEPLUME_PI_AI_KEY",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    hint: "anthropic/claude-sonnet-4.5 等目录模型",
    defaultModel: "anthropic/claude-sonnet-4.5",
    apiKeyEnv: "STEPLUME_PI_AI_KEY",
  },
  {
    id: "zai",
    name: "智谱 GLM",
    hint: "glm-5.2 / glm-4.7",
    defaultModel: "glm-5.2",
    apiKeyEnv: "STEPLUME_PI_AI_KEY",
  },
  {
    id: "moonshotai",
    name: "Moonshot Kimi",
    hint: "kimi-k3 / kimi-k2.6",
    defaultModel: "kimi-k3",
    apiKeyEnv: "STEPLUME_PI_AI_KEY",
  },
  {
    id: "minimax",
    name: "MiniMax",
    hint: "MiniMax-M3 / MiniMax-M2.7",
    defaultModel: "MiniMax-M3",
    apiKeyEnv: "STEPLUME_PI_AI_KEY",
  },
  {
    id: "xai",
    name: "xAI Grok",
    hint: "grok-4.7 / grok-4.5",
    defaultModel: "grok-4.7",
    apiKeyEnv: "STEPLUME_PI_AI_KEY",
  },
  {
    id: "custom",
    name: "自定义（OpenAI 兼容）",
    hint: "填写网关或自建服务的模型 ID",
    defaultModel: "",
    apiKeyEnv: "STEPLUME_PI_AI_KEY",
    custom: true,
  },
];

export function providerMeta(id?: string): ModelProviderMeta {
  const name = (id ?? "").trim();
  return modelProviders.find((item) => item.id === name) ?? modelProviders[0];
}

export function activeProvider(settings: Settings): string {
  const name = (settings.provider ?? "").trim();
  return modelProviders.some((item) => item.id === name)
    ? name
    : defaultProvider;
}

export function providerSettings(settings: Settings): ProviderSettings {
  const id = activeProvider(settings);
  const saved = settings.providers?.[id];
  if (saved) return saved;
  return {
    apiKey: settings.apiKey ?? "",
    baseURL: settings.baseURL ?? "",
  };
}

export function providerReady(settings: Settings) {
  return Boolean(providerSettings(settings).apiKey);
}

export function piAiProfile(
  provider: string,
  model: string,
  connection: ProviderSettings,
) {
  const meta = providerMeta(provider);
  const profile: Record<string, unknown> = {
    apiKeyEnv: meta.apiKeyEnv,
    displayName: meta.name,
  };
  const baseURL = (connection.baseURL ?? "").trim().replace(/\/+$/, "");
  if (baseURL) profile.baseURL = baseURL;
  if (meta.custom) {
    profile.api = "openai-completions";
    profile.models = [
      {
        id: model,
        name: model,
        contextWindow: connection.contextWindow ?? 131072,
        maxTokens: connection.maxTokens ?? 16384,
      },
    ];
  }
  return profile;
}

export function piAiProviders(settings: Settings) {
  const provider = activeProvider(settings);
  if (provider === defaultProvider) return undefined;
  return {
    [provider]: piAiProfile(provider, settings.model, providerSettings(settings)),
  };
}
