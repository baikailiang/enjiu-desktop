/** 桌面端语音输入（听写）的跨进程契约。 */

/** 系统麦克风授权状态，取值来自 Electron `systemPreferences.getMediaAccessStatus`。 */
export type DictationPermission =
  | "granted"
  | "denied"
  | "restricted"
  | "not-determined"
  | "unknown";

export interface DictationEnvironment {
  /**
   * Windows 系统层面的麦克风权限。
   * 用它把「系统拒绝」和「没有设备 / 设备被占用」区分开，给用户不同的提示。
   */
  microphone: DictationPermission;
}

/** 听写失败的原因，桌面端据此决定能否直接重试刚录好的音频。 */
export type DictationFailure =
  | "permission"
  | "device"
  | "empty"
  | "format"
  | "too_large"
  | "busy"
  | "login"
  | "network"
  | "service"
  | "blocked"
  | "cancelled";

export interface DictationRequest {
  /** 本次录音编号：结果按它回传，迟到的结果据此丢弃。 */
  id: string;
  /** 开始录音时所在的草稿编号，用于把请求和输入框绑定。 */
  draft: string;
  /** 录音的 MIME，例如 `audio/webm;codecs=opus`。 */
  mime: string;
  /** 录完收齐的音频字节。 */
  bytes: Uint8Array;
}

export type DictationResult =
  | { ok: true; id: string; text: string }
  | { ok: false; id: string; code: DictationFailure; message: string };

/** 网络类失败可以原样重发刚录好的音频，不需要重新录。 */
export const retryableDictation = (code: DictationFailure) =>
  code === "network" || code === "service" || code === "busy";
