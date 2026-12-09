import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clipboardFilePaths } from "../apps/desktop/clipboard-files";
import { createAttachmentStore } from "../apps/desktop/attachments";

/**
 * 真实 CF_HDROP 回归：用 PowerShell 把文件放进剪贴板，再由主进程读出来导入。
 *
 * 会覆盖用户当前剪贴板，因此默认跳过；需要真实桌面验证时设置
 * `ENJIU_CLIPBOARD_E2E=1` 运行。
 */
const enabled = process.platform === "win32" && process.env.ENJIU_CLIPBOARD_E2E === "1";

test("资源管理器复制的文件可经 CF_HDROP 读入并导入为附件", { skip: !enabled }, async () => {
  const root = await mkdtemp(join(tmpdir(), "enjiu-clipboard-"));
  const source = join(root, "源文件");
  await mkdir(source);
  const files = [join(source, "报表 2026.xlsx"), join(source, "README"), join(source, "素材.zip")];
  for (const file of files) await writeFile(file, "e2e");
  const quote = (value: string) => "'" + value.replace(/'/g, "''") + "'";
  execFileSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", "Set-Clipboard -Path " + files.map(quote).join(",")],
    { windowsHide: true },
  );
  try {
    assert.deepEqual((await clipboardFilePaths()).sort(), [...files].sort());
    const store = createAttachmentStore({ root: join(root, "attachments"), owner: () => undefined });
    const results = await store.importPaths(files);
    assert.deepEqual(results.map((item) => item.ok), [true, true, true]);
    assert.deepEqual(results.map((item) => item.attachment?.readable), [true, false, false]);
    assert.equal((await store.claim(results.map((item) => item.attachment!.id))).length, 3);
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
