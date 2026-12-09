/**
 * 任务执行计时：进入长等待交互时暂停，最后一个交互结算后按剩余时间恢复。
 *
 * 只记录「还剩多少执行时间」，不改变任务本身的执行逻辑；暂停期间不会触发时限。
 */
export type RunDeadline = {
  /** 暂停计时，记录当前剩余时间。 */
  pause: () => void;
  /** 按剩余时间恢复计时；剩余时间已耗尽时立即到期。 */
  resume: () => void;
  /** 改用新的时限并重新开始计时。 */
  extend: (ms: number) => void;
  /** 停止计时，不再触发。 */
  stop: () => void;
  /** 当前剩余时间（毫秒）；暂停期间保持不变。 */
  remaining: () => number;
};

export function createRunDeadline(ms: number, fire: () => void): RunDeadline {
  let remaining = Math.max(0, ms);
  let startedAt = 0;
  let handle: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const clear = () => {
    if (handle !== undefined) clearTimeout(handle);
    handle = undefined;
  };
  const run = () => {
    if (stopped) return;
    if (remaining <= 0) {
      stopped = true;
      fire();
      return;
    }
    startedAt = Date.now();
    handle = setTimeout(() => {
      handle = undefined;
      remaining = 0;
      stopped = true;
      fire();
    }, remaining);
  };

  run();

  return {
    pause() {
      if (stopped || handle === undefined) return;
      clear();
      remaining = Math.max(0, remaining - (Date.now() - startedAt));
    },
    resume() {
      if (stopped || handle !== undefined) return;
      run();
    },
    extend(next) {
      clear();
      stopped = false;
      remaining = Math.max(0, next);
      run();
    },
    stop() {
      stopped = true;
      clear();
    },
    remaining() {
      return handle === undefined ? remaining : Math.max(0, remaining - (Date.now() - startedAt));
    },
  };
}
