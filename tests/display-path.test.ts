import test from "node:test";
import assert from "node:assert/strict";
import { displayPath } from "../apps/desktop/display-path";

test("目录展示统一使用反斜杠", () => {
  assert.equal(displayPath("D:\\desktop_workspace\\enjiu-desktop"), "D:\\desktop_workspace\\enjiu-desktop");
  assert.equal(displayPath("D://desktop_workspace//enjiu-desktop"), "D:\\desktop_workspace\\enjiu-desktop");
  assert.equal(displayPath("D:/desktop_workspace/enjiu-desktop"), "D:\\desktop_workspace\\enjiu-desktop");
  assert.equal(displayPath("D:\\\\a\\\\\\b"), "D:\\a\\b");
  // 非 Windows 路径保持原样
  assert.equal(displayPath("/Users/me/Documents"), "/Users/me/Documents");
  // UNC 共享路径保留开头的双反斜杠
  assert.equal(displayPath("\\\\server\\share\\docs"), "\\\\server\\share\\docs");
  assert.equal(displayPath("//server/share/docs"), "\\\\server\\share\\docs");
});
