import { lstat } from "node:fs/promises";

export interface TaskReadCacheOptions {
  maxEntries?: number;
  maxBytes?: number;
}

type CacheEntry = { value: unknown; bytes: number };

/**
 * 单轮任务只读数据缓存。调用方必须把文件版本与权限状态放进 key，
 * 文件变化、撤权或安全规则变化后 key 自然失效；任务结束整体释放。
 */
export class TaskReadCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private totalBytes = 0;

  constructor(options: TaskReadCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 48);
    this.maxBytes = Math.max(1024, options.maxBytes ?? 8 * 1024 * 1024);
  }

  get<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value as T;
  }

  set(key: string, value: unknown, bytes?: number) {
    const estimate = bytes ?? estimateBytes(value);
    if (estimate > this.maxBytes) return;
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.entries.delete(key);
    }
    this.entries.set(key, { value, bytes: estimate });
    this.totalBytes += estimate;
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      const dropped = this.entries.get(oldest)!;
      this.entries.delete(oldest);
      this.totalBytes -= dropped.bytes;
    }
  }

  clear() {
    this.entries.clear();
    this.totalBytes = 0;
  }

  get size() {
    return this.entries.size;
  }

  get bytes() {
    return this.totalBytes;
  }
}

function estimateBytes(value: unknown) {
  if (value === undefined || value === null) return 8;
  try {
    return Math.max(64, Buffer.byteLength(JSON.stringify(value)));
  } catch {
    return 64 * 1024;
  }
}

/** 读取文件版本信息；文件不存在或不可访问时返回空串，让调用方跳过缓存。 */
export async function fileVersionStamp(path: string) {
  try {
    const info = await lstat(path, { bigint: true });
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}`;
  } catch {
    return "";
  }
}
