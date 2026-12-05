import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { MemoryEntry, MemoryState } from "../../packages/contracts";

const MAX_ITEMS = 50;
const MAX_TEXT = 200;

function clean(value: unknown): MemoryState {
  if (!value || typeof value !== "object") return { enabled: false, items: [] };
  const row = value as Record<string, unknown>;
  const items = Array.isArray(row.items)
    ? row.items
        .map((item): MemoryEntry | undefined => {
          if (!item || typeof item !== "object") return undefined;
          const entry = item as Record<string, unknown>;
          const text =
            typeof entry.text === "string" ? entry.text.trim().slice(0, MAX_TEXT) : "";
          if (!text) return undefined;
          return {
            id:
              typeof entry.id === "string" && entry.id
                ? entry.id.slice(0, 100)
                : randomUUID(),
            text,
            createdAt:
              typeof entry.createdAt === "string"
                ? entry.createdAt.slice(0, 40)
                : new Date().toISOString().slice(0, 10),
            source:
              typeof entry.source === "string" && entry.source
                ? entry.source.slice(0, 40)
                : "手动添加",
          };
        })
        .filter((item): item is MemoryEntry => Boolean(item))
        .slice(0, MAX_ITEMS)
    : [];
  return { enabled: row.enabled === true, items };
}

export function createMemoryState(file: string) {
  let state: MemoryState = { enabled: true, items: [] };
  if (existsSync(file)) {
    try {
      state = clean(JSON.parse(readFileSync(file, "utf8")));
    } catch {
      state = { enabled: false, items: [] };
    }
  }
  const persist = (value: MemoryState) => {
    writeFileSync(file + ".tmp", JSON.stringify(value));
    renameSync(file + ".tmp", file);
    state = value;
  };
  return {
    get: (): MemoryState => ({
      enabled: state.enabled,
      items: state.items.map((item) => ({ ...item })),
    }),
    setEnabled(value: boolean) {
      persist({ ...state, enabled: value === true });
      return this.get();
    },
    add(text: string) {
      const value = String(text ?? "").trim();
      if (!value) throw Error("请先写一条要记住的偏好");
      if (value.length > MAX_TEXT) throw Error("单条记忆最多 200 字");
      if (state.items.length >= MAX_ITEMS) throw Error("长期记忆最多保存 50 条");
      persist({
        ...state,
        items: [
          {
            id: randomUUID(),
            text: value,
            createdAt: new Date().toISOString().slice(0, 10),
            source: "手动添加",
          },
          ...state.items,
        ],
      });
      return this.get();
    },
    edit(id: string, text: string) {
      const value = String(text ?? "").trim();
      if (!value) throw Error("请先写一条要记住的偏好");
      if (value.length > MAX_TEXT) throw Error("单条记忆最多 200 字");
      if (!state.items.some(item => item.id === id)) throw Error("这条记忆已不存在");
      persist({
        ...state,
        items: state.items.map(item => item.id === id ? { ...item, text: value } : item),
      });
      return this.get();
    },
    remove(id: string) {
      persist({
        ...state,
        items: state.items.filter((item) => item.id !== String(id)),
      });
      return this.get();
    },
  };
}
