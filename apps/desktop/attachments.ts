/**
 * 桌面端通用附件存储。
 *
 * 粘贴或选择后立即把文件复制到应用自己的目录，并把副本而不是原路径交给任务。
 * 这样用户移动、删除或修改原文件后，历史消息仍能取回当时发出的版本。
 * 未发送的副本只在草稿里登记；发送后由 `run_attachments` 表记录归属。
 */

import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, lstat, open, readdir, realpath, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { FileHandle } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  attachmentChunkBytes,
  attachmentMaxBytes,
  attachmentMaxCount,
  type AttachmentImportResult,
  type TaskAttachment,
} from "../../packages/contracts/attachments";
import { attachmentExtensions, mediaFormat } from "../../packages/contracts/media";

/** 主进程内部持有的副本信息；`file` 是副本目录里的实际文件名。 */
export interface StoredAttachment extends TaskAttachment {
  file: string;
  owner?: string;
}

interface PendingUpload {
  id: string;
  name: string;
  file: string;
  dir: string;
  size: number;
  received: number;
  mime: string;
  handle: FileHandle;
}

export interface AttachmentStoreOptions {
  /** 附件副本根目录。 */
  root: string;
  /** 当前登录账号，用来隔离草稿附件。 */
  owner: () => string | undefined;
}

function cleanName(value: string) {
  const name = String(value || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim();
  return (name || "附件").slice(0, 120);
}

function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  return Math.max(1, Math.round(bytes / 1024)) + " KB";
}

function readable(name: string) {
  const ext = name.includes(".") ? name.split(".").pop()?.toLowerCase() ?? "" : "";
  return Boolean(ext) && attachmentExtensions.includes(ext);
}

function describe(name: string, size: number): TaskAttachment {
  const format = mediaFormat(name);
  return {
    id: "",
    name,
    size,
    ...(format ? { mime: format.mime, kind: format.kind } : {}),
    readable: readable(name),
  };
}

/** 把文件系统错误翻译成用户能处理的提示。 */
function copyError(error: unknown, name: string) {
  const code = (error as { code?: string } | undefined)?.code ?? "";
  if (code === "ENOSPC") return name + "：磁盘空间不足，无法保存附件";
  if (code === "EACCES" || code === "EPERM") return name + "：文件不可读或没有权限";
  if (code === "ENOENT") return name + "：文件已移动或删除";
  return name + "：无法保存附件";
}

export function createAttachmentStore(options: AttachmentStoreOptions) {
  /** 未发送的草稿附件，按附件 ID 登记。 */
  const draft = new Map<string, StoredAttachment>();
  /** 正在分块接收的附件。 */
  const uploads = new Map<string, PendingUpload>();

  function ownerMatches(record: StoredAttachment) {
    return record.owner === options.owner();
  }

  function metadata(record: StoredAttachment): TaskAttachment {
    return {
      id: record.id,
      name: record.name,
      size: record.size,
      ...(record.mime ? { mime: record.mime } : {}),
      ...(record.kind ? { kind: record.kind } : {}),
      readable: record.readable,
    };
  }

  function draftCount() {
    return draft.size + uploads.size;
  }

  async function copyInto(id: string, source: string, name: string, size: number) {
    const dir = join(options.root, id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = cleanName(name) || "附件";
    const target = join(dir, file);
    let written = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        written += chunk.length;
        if (written > attachmentMaxBytes) {
          callback(new Error("TOO_LARGE"));
          return;
        }
        callback(null, chunk);
      },
    });
    try {
      await pipeline(createReadStream(source), limit, createWriteStream(target, { mode: 0o600 }));
    } catch (error) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      if (error instanceof Error && error.message === "TOO_LARGE")
        throw Error(name + "：文件超过 " + formatBytes(attachmentMaxBytes) + "，无法添加");
      throw copyError(error, name);
    }
    const info = await stat(target).catch(() => undefined);
    if (!info || info.size !== written || written !== size) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      throw Error(name + "：文件在复制过程中发生变化，请重新添加");
    }
    return { dir, file };
  }

  async function importPath(source: string, index: number): Promise<AttachmentImportResult> {
    const fallbackName = cleanName(basename(String(source || "")));
    try {
      if (typeof source !== "string" || !source.trim()) throw Error("文件路径无效");
      if (draftCount() >= attachmentMaxCount)
        throw Error(fallbackName + "：一次最多添加 " + attachmentMaxCount + " 个附件");
      const real = await realpath(source);
      const info = await lstat(real);
      if (!info.isFile()) throw Error(fallbackName + "：不是文件");
      if (info.size > attachmentMaxBytes)
        throw Error(fallbackName + "：文件超过 " + formatBytes(attachmentMaxBytes) + "，无法添加");
      const name = cleanName(basename(real));
      const id = randomUUID();
      const { dir, file } = await copyInto(id, real, name, info.size);
      const record: StoredAttachment = {
        ...describe(name, info.size),
        id,
        file,
        owner: options.owner(),
      };
      // 分块接收期间有人取消时，副本目录可能已被清理
      const current = await lstat(join(dir, file)).catch(() => undefined);
      if (!current?.isFile()) throw Error(name + "：附件保存失败，请重新添加");
      draft.set(id, { ...record, id });
      return { index, name, ok: true, attachment: metadata({ ...record, id }) };
    } catch (error) {
      return {
        index,
        name: fallbackName,
        ok: false,
        error: error instanceof Error ? error.message : fallbackName + "：无法添加附件",
      };
    }
  }

  /** 整批导入：一次粘贴/选择只走这一处，超过上限的按单个文件报错。 */
  async function importPaths(paths: unknown): Promise<AttachmentImportResult[]> {
    if (!Array.isArray(paths) || paths.length === 0) return [];
    if (paths.length > 200) throw Error("一次最多添加 200 个文件");
    const seen = new Set<string>();
    const results: AttachmentImportResult[] = [];
    for (const [index, value] of paths.entries()) {
      const source = typeof value === "string" ? value : "";
      const name = cleanName(basename(source || ""));
      if (!source || seen.has(source)) {
        results.push({ index, name, ok: false, error: name + "：重复的粘贴内容已跳过" });
        continue;
      }
      seen.add(source);
      results.push(await importPath(source, index));
    }
    return results;
  }

  async function beginUpload(input: unknown) {
    const value = input as { name?: unknown; size?: unknown; mime?: unknown };
    const name = cleanName(String(value?.name ?? ""));
    const size = Number(value?.size);
    const mime = typeof value?.mime === "string" ? value.mime.slice(0, 128) : "";
    if (!name) throw Error("附件名称无效");
    if (!Number.isSafeInteger(size) || size < 0) throw Error("附件大小无效");
    if (size > attachmentMaxBytes) throw Error(name + "：文件超过 " + formatBytes(attachmentMaxBytes) + "，无法添加");
    if (draftCount() >= attachmentMaxCount) throw Error(name + "：一次最多添加 " + attachmentMaxCount + " 个附件");
    const id = randomUUID();
    const dir = join(options.root, id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = cleanName(name) || "附件";
    const handle = await open(join(dir, file), "w", 0o600);
    uploads.set(id, { id, name, file, dir, size, received: 0, mime, handle });
    return { id, chunkSize: attachmentChunkBytes };
  }

  async function writeChunk(id: string, offset: unknown, bytes: unknown) {
    const upload = uploads.get(String(id));
    if (!upload) throw Error("附件上传已失效，请重新添加");
    const at = Number(offset);
    if (!Number.isSafeInteger(at) || at !== upload.received) throw Error("附件上传顺序异常，请重新添加");
    const data =
      bytes instanceof Uint8Array
        ? bytes
        : bytes instanceof ArrayBuffer
          ? new Uint8Array(bytes)
          : undefined;
    if (!data?.length) throw Error("附件内容为空，请重新添加");
    if (data.length > attachmentChunkBytes) throw Error("附件分块过大，请重新添加");
    if (upload.received + data.length > upload.size) throw Error("附件内容超出声明大小，请重新添加");
    await upload.handle.write(data);
    upload.received += data.length;
  }

  async function finishUpload(id: string): Promise<TaskAttachment> {
    const upload = uploads.get(String(id));
    if (!upload) throw Error("附件上传已失效，请重新添加");
    uploads.delete(upload.id);
    await upload.handle.close().catch(() => undefined);
    try {
      if (upload.received !== upload.size) throw Error(upload.name + "：附件没有完整接收，请重新添加");
      const record: StoredAttachment = {
        ...describe(upload.name, upload.size),
        ...(upload.mime && !mediaFormat(upload.name) ? { mime: upload.mime } : {}),
        id: upload.id,
        file: upload.file,
        owner: options.owner(),
      };
      draft.set(record.id, record);
      return metadata(record);
    } catch (error) {
      await rm(upload.dir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  async function abortUpload(id: string) {
    const upload = uploads.get(String(id));
    if (!upload) return;
    uploads.delete(upload.id);
    await upload.handle.close().catch(() => undefined);
    await rm(upload.dir, { recursive: true, force: true }).catch(() => undefined);
  }

  /** 移除未发送的附件并回收副本。 */
  async function removeDraft(id: string) {
    const record = draft.get(String(id));
    if (!record) return;
    draft.delete(record.id);
    await rm(join(options.root, record.id), { recursive: true, force: true }).catch(() => undefined);
  }

  function clearDraft() {
    const records = [...draft.values()];
    draft.clear();
    for (const upload of uploads.values()) void upload.handle.close().catch(() => undefined);
    uploads.clear();
    for (const record of records)
      void rm(join(options.root, record.id), { recursive: true, force: true }).catch(() => undefined);
  }

  /**
   * 发送时把草稿附件转成任务绑定。
   *
   * 附件必须仍然存在、属于当前账号，并且副本没有被清理；任何一项不满足
   * 都让本轮提交失败，避免历史里出现打不开的卡片。
   */
  async function claim(ids: unknown): Promise<StoredAttachment[]> {
    if (ids === undefined) return [];
    if (!Array.isArray(ids) || ids.length > attachmentMaxCount) throw Error("附件数量超过上限");
    const records: StoredAttachment[] = [];
    for (const value of ids) {
      const id = String(value ?? "");
      const record = draft.get(id);
      if (!record) throw Error("附件已失效，请重新添加");
      if (!ownerMatches(record)) throw Error("附件属于另一个账号，请重新添加");
      const info = await lstat(join(options.root, record.id, record.file)).catch(() => undefined);
      if (!info?.isFile()) throw Error("附件副本已不可用，请重新添加：" + record.name);
      records.push(record);
    }
    // 同一批里重复的 ID 只保留一份副本，但历史里仍按一份展示
    return [...new Map(records.map((record) => [record.id, record])).values()];
  }

  /** 已发送的附件随消息保留；草稿副本在提交成功后由调用方回收登记。 */
  function releaseDraft(ids: string[]) {
    for (const id of ids) draft.delete(id);
  }

  function pathOf(id: string, file: string) {
    return join(options.root, id, cleanName(file));
  }

  async function readDraft(id: string) {
    const record = draft.get(String(id));
    if (!record) throw Error("附件已失效，请重新添加");
    if (!ownerMatches(record)) throw Error("附件属于另一个账号，请重新添加");
    return { record, path: pathOf(record.id, record.file) };
  }

  /** 启动时清掉没有任何任务记录的旧副本；草稿副本在退出时已经无人引用。 */
  async function pruneOrphans(referenced: Set<string>) {
    const entries = await readdir(options.root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (referenced.has(entry.name) || draft.has(entry.name) || uploads.has(entry.name)) continue;
      await rm(join(options.root, entry.name), { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** 任务被明确删除后，回收不再被其他任务引用的副本。 */
  async function purge(ids: string[], stillReferenced: (id: string) => boolean) {
    for (const id of ids) {
      if (stillReferenced(id)) continue;
      await rm(join(options.root, id), { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function saveAs(source: string, target: string) {
    await pipeline(createReadStream(source), createWriteStream(target, { mode: 0o600 }));
  }

  return {
    importPaths,
    beginUpload,
    writeChunk,
    finishUpload,
    abortUpload,
    removeDraft,
    clearDraft,
    claim,
    releaseDraft,
    readDraft,
    pathOf,
    pruneOrphans,
    purge,
    saveAs,
    draftCount,
  };
}
