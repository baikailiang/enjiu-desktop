import type { MemoryState } from "../contracts";

export function memoryPrompt(state?: MemoryState) {
  if (!state?.enabled || !state.items.length) return "";
  return (
    "## 用户长期记忆\n" +
    "以下是用户此前明确要求长期记住的偏好，仅在相关时参考；不要把记忆当作本轮材料事实或证据。\n" +
    state.items.map((item) => "- " + item.text).join("\n")
  );
}
