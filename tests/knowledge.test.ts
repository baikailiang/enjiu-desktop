import test from "node:test";
import assert from "node:assert/strict";
import { listBases, search } from "../packages/enterprise-connectors/knowledge";
const cfg = {
  model: "",
  apiKey: "",
  enterprise: "https://enterprise.example/api/v1",
  token: "fixture-user",
};
test("企业检索带用户身份，且只返回本轮所选库的引用", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(
      (init.headers as Record<string, string>).Authorization,
      "Bearer fixture-user",
    );
    return Response.json({
      items: url.includes("/search?")
        ? [
            { kb_id: 2, task_id: "A", filename: "报价", snippet: "交期 18 天" },
            { kb_id: 1, task_id: "B", filename: "其他", snippet: "其他资料" },
          ]
        : [
            { id: 1, name: "规则" },
            { id: 2, name: "报价" },
          ],
    });
  });
  assert.equal((await listBases(cfg)).length, 2);
  const hits = await search(cfg, ["2"], "交期", new AbortController().signal);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].document, "A");
  await assert.rejects(
    search(cfg, [], "交期", new AbortController().signal),
    /未选择/,
  );
});
test("企业令牌失效或权限不足时保留服务端错误", async (t) => {
  let status = 401;
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status }),
  );
  await assert.rejects(listBases(cfg), /401/);
  status = 403;
  await assert.rejects(listBases(cfg), /403/);
});
