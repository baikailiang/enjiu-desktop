import {
  createSseParser,
  parseReleaseNotice,
} from "../../packages/updater";

const retryFloor = 5000;
const retryCeiling = 120000;

export class ReleaseFeed {
  private abort?: AbortController;
  private stopped = false;

  constructor(
    private options: {
      url: string;
      channel: string;
      onRelease: (version: string) => void;
      log: (message: string) => void;
    },
  ) {}

  start() {
    if (!this.options.url || this.stopped) return;
    void this.run();
  }

  stop() {
    this.stopped = true;
    this.abort?.abort();
  }

  private async run() {
    let delay = retryFloor;
    while (!this.stopped) {
      const controller = new AbortController();
      this.abort = controller;
      try {
        const response = await fetch(this.options.url, {
          headers: { accept: "text/event-stream" },
          redirect: "follow",
          signal: controller.signal,
        });
        if (!response.ok || !response.body)
          throw Error("发布通知连接返回 HTTP " + response.status);
        delay = retryFloor;
        const parse = createSseParser((event, data) => {
          if (event !== "release") return;
          const notice = parseReleaseNotice(data, this.options.channel);
          if (!notice) return;
          this.options.log("收到新版本发布通知 " + notice.version);
          this.options.onRelease(notice.version);
        });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done || this.stopped) break;
          parse(decoder.decode(value, { stream: true }));
        }
        if (!this.stopped) this.options.log("发布通知连接已关闭");
      } catch (error) {
        if (this.stopped) return;
        this.options.log(
          "发布通知连接失败：" +
            (error instanceof Error ? error.message : String(error)),
        );
      }
      if (this.stopped) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay + Math.random() * 1000);
        controller.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      delay = Math.min(delay * 2, retryCeiling);
    }
  }
}