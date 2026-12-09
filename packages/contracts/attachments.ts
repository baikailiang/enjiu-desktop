/** 桌面端通用附件：粘贴或选择后先快照保存，发送时绑定到本轮任务。 */

export type AttachmentKind = "image" | "audio" | "video";

/** 草稿卡片与历史回显共用的附件信息；字节只留在主进程的副本里。 */
export interface TaskAttachment {
  id: string;
  name: string;
  size: number;
  mime?: string;
  kind?: AttachmentKind;
  /** 助手能否读取内容：文档走读取工具，媒体按现有规则授权解析。 */
  readable: boolean;
}

/** 一次粘贴/选择里单个文件的导入结果，按 `index` 对应输入顺序。 */
export interface AttachmentImportResult {
  index: number;
  name: string;
  ok: boolean;
  attachment?: TaskAttachment;
  error?: string;
}

/** 一轮任务最多携带的附件数，与现有文件授权上限保持一致。 */
export const attachmentMaxCount = 20;
/** 单个附件上限，与现有文件/媒体选择器保持一致。 */
export const attachmentMaxBytes = 32 * 1024 * 1024;
/** 没有磁盘路径时按这个大小分块传输。 */
export const attachmentChunkBytes = 1024 * 1024;
