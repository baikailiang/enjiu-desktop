import test from "node:test";
import assert from "node:assert/strict";
import type { Settings } from "../packages/contracts";
import {
  activeProvider,
  piAiProviders,
  providerSettings,
} from "../packages/model-providers";

const base: Settings = {
  model: "gpt-4.1",
  apiKey: "sk-test",
  enterprise: "",
  token: "",
};

test("DeepSeek 官方不额外挂载 pi-ai 路由", () => {
  assert.equal(
    piAiProviders({ ...base, provider: "deepseek-official" }),
    undefined,
  );
});

test("其他服务商生成对应的 pi-ai 路由", () => {
  const result = piAiProviders({ ...base, provider: "openai" });
  assert.ok(result);
  assert.deepEqual(Object.keys(result), ["openai"]);
  assert.equal(result.openai.apiKeyEnv, "STEPLUME_PI_AI_KEY");
  assert.equal(result.openai.displayName, "OpenAI");
  assert.equal(result.openai.api, undefined);
});

test("Base URL 去掉尾部斜杠", () => {
  const result = piAiProviders({
    ...base,
    provider: "openai",
    providers: {
      openai: { apiKey: "sk-test", baseURL: "https://proxy.example/v1/" },
    },
  });
  assert.equal(result?.openai.baseURL, "https://proxy.example/v1");
});

test("自定义服务声明 OpenAI 兼容协议与模型容量", () => {
  const result = piAiProviders({
    ...base,
    provider: "custom",
    model: "local-model",
    providers: {
      custom: {
        apiKey: "local-key",
        baseURL: "http://127.0.0.1:11434/v1",
        contextWindow: 32768,
        maxTokens: 4096,
      },
    },
  });
  assert.equal(result?.custom.api, "openai-completions");
  assert.deepEqual(result?.custom.models, [
    {
      id: "local-model",
      name: "local-model",
      contextWindow: 32768,
      maxTokens: 4096,
    },
  ]);
});

test("旧配置回落到顶层 apiKey，未知服务商回落 DeepSeek", () => {
  assert.equal(providerSettings({ ...base, provider: "anthropic" }).apiKey, "sk-test");
  assert.equal(activeProvider(base), "deepseek-official");
  assert.equal(activeProvider({ ...base, provider: "unknown" }), "deepseek-official");
});
