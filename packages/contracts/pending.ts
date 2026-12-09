/**
 * 待处理事项：一次需要用户回复的交互（审批、追问、专家选项、网页人工操作）。
 *
 * 记录由主进程登记和结算，渲染进程只负责展示。`interactionId` 是唯一定位标识；
 * 一个任务同时等多条回复时，每条记录都可以单独定位、单独处理。
 * 「仅查看卡片或关闭通知」不会改变状态，只有回答、拒绝、超时或取消才会结算。
 */
export type PendingKind =
  | "approval"
  | "question"
  | "expert-options"
  | "expert-scope"
  | "web-credentials"
  | "web-takeover";

/**
 * waiting        等待回复
 * answered       已回复（含允许、拒绝与填写内容）
 * timed-out      等待超时，可补充后继续或重新预览
 * cancelled      任务停止或取消
 * interrupted    应用退出或异常重启，执行已中断
 * resumed        已通过「补充后继续」或「重新预览并确认」发起新一轮
 */
export type PendingState =
  | "waiting"
  | "answered"
  | "timed-out"
  | "cancelled"
  | "interrupted"
  | "resumed";

/** 超时或中断后可以走哪条继续链路；none 表示只保留记录，由用户在原会话自行发起。 */
export type PendingRecovery = "supplement" | "repreview" | "none";

export interface PendingItem {
  /** 与 interaction.* 事件的 ref 一致。 */
  id: string;
  run: string;
  session: string;
  kind: PendingKind;
  /** 任务名，用于侧栏待处理列表。 */
  title: string;
  /** 事项摘要（问题或审批的第一行），不含文件路径与操作详情。 */
  prompt: string;
  createdAt: number;
  /** 截止时间；网页人工操作沿用任务剩余执行时限。 */
  expiresAt: number;
  state: PendingState;
  settledAt?: number;
  /** 结算记录，例如「已允许本次操作」「审批已超时」。 */
  result?: string;
  /** 批量文件审批对应的预览批次，重新预览时从该批次读取操作计划。 */
  batchId?: string;
  /** 等待回复的等待时长（毫秒），用于展示已等待时间。 */
  waitedMs: number;
  recover: PendingRecovery;
}

export const pendingKindLabels: Record<PendingKind, string> = {
  approval: "操作审批",
  question: "补充信息",
  "expert-options": "选择处理方式",
  "expert-scope": "能力核对",
  "web-credentials": "网页登录",
  "web-takeover": "网页人工验证",
};

/** 等待系统按回复结算的状态；其余状态都是已结算。 */
export const isPendingWaiting = (state: PendingState) => state === "waiting";

/** 超时或中断后仍可从侧栏找到并继续的状态。 */
export const isPendingRecoverable = (state: PendingState) =>
  state === "waiting" || state === "timed-out" || state === "interrupted";

/** 审批沿用现有 110 秒；追问和普通选择默认等 15 分钟。 */
export const approvalWaitMs = 110_000;
export const questionWaitMs = 15 * 60_000;
