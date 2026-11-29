import assert from "node:assert/strict";
import { test } from "node:test";
import { createExpertMarketService } from "../apps/desktop/expert-market-service";

test("authorize 请求携带设备号", async () => {
  let path = "";
  let body: unknown;
  const service = createExpertMarketService({
    request: async (requestPath: string, init?: RequestInit) => {
      path = requestPath;
      body = init?.body ? JSON.parse(String(init.body)) : undefined;
      return {} as never;
    },
    binary: async () => ({ bytes: new Uint8Array(), type: "" }),
  });

  await service.authorize("demo-expert", "dev-1");
  assert.equal(path, "/expert-market/items/demo-expert/authorize");
  assert.deepEqual(body, { device_id: "dev-1" });

  await service.authorize("demo-expert");
  assert.deepEqual(body, { device_id: "" });
});