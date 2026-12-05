import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../packages/agent-engine/store";
import { material } from "../packages/agent-engine/files";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
test("幂等请求、跨工作区拒绝与唯一终态", () => {
  const s = new Store(":memory:"),
    workspace = s.workspace("A"),
    other = s.workspace("B"),
    input = { requestId: "one", workspace, prompt: "总结", bases: [] };
  const run = s.begin(input);
  assert.equal(s.existing(input), run.id);
  assert.throws(() => s.existing({ ...input, prompt: "不同" }));
  assert.throws(() =>
    s.begin({
      ...input,
      requestId: "two",
      workspace: other,
      session: run.session,
    }),
  );
  s.finish(run.id, "completed", "结果");
  s.finish(run.id, "failed", "");
  assert.equal(s.snapshot().events.length, 2);
  s.db.close();
});
test("中文材料与越界路径", async () => {
  const root = await mkdtemp(join(tmpdir(), "Steplume 材料 "));
  await writeFile(join(root, "报价.md"), "18 天");
  assert.equal(await material(root, "报价.md"), "18 天");
  for (const p of ["../报价.md", "C:/报价.md", "NUL.txt", "报价.md:其他.txt"])
    await assert.rejects(material(root, p));
});
test("进程异常后历史恢复", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "desk-")), "data.sqlite");
  const s = new Store(file);
  s.begin({
    workspace: s.workspace("A"),
    prompt: "报价",
    requestId: "one",
    bases: [],
  });
  s.db.close();
  const restored = new Store(file);
  assert.equal(restored.snapshot().runs[0].status, "interrupted");
  restored.db.close();
});
