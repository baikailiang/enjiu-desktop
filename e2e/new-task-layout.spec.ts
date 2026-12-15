import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";

test("新建任务切换首帧位置连续，两种模式在切换结束后各自居中", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-entry-layout-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const app = await electron.launch({
    args: [".", "--user-data-dir=" + profile, "--disable-gpu"],
    env,
  });

  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const entry = page.locator(".entry");
    const editor = entry.getByRole("textbox");

    for (const viewport of [{ width: 800, height: 560 }, { width: 1600, height: 1000 }]) {
      await page.setViewportSize(viewport);
      await editor.fill("切换时保留草稿");

      const layout = await entry.evaluate(async (panel) => {
        const switcher = panel.querySelector<HTMLDivElement>(".entry-switch")!;
        const core = panel.querySelector<HTMLDivElement>(".entry-core")!;
        const [, work] = switcher.querySelectorAll("button");
        const read = () => {
          const area = panel.getBoundingClientRect();
          const switchBox = switcher.getBoundingClientRect();
          const coreBox = core.getBoundingClientRect();
          return {
            top: switchBox.top - area.top,
            bottom: area.bottom - coreBox.bottom,
            heading: coreBox.top,
          };
        };

        const ask = read();
        work.click();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const animations = [...switcher.getAnimations(), ...core.getAnimations()];
        for (const animation of animations) {
          animation.pause();
          animation.currentTime = 0;
        }
        const start = read();
        for (const animation of animations) {
          animation.currentTime = Number(animation.effect?.getTiming().duration) / 2;
        }
        const middle = read();
        animations.forEach((animation) => animation.finish());
        return { ask, start, middle, work: read() };
      });

      expect(layout.start.top).toBeCloseTo(layout.ask.top, 1);
      expect(layout.start.heading).toBeCloseTo(layout.ask.heading, 1);
      expect(layout.ask.top).toBeCloseTo(layout.ask.bottom, 1);
      expect(layout.work.top).toBeCloseTo(layout.work.bottom, 1);
      expect(layout.middle.top).toBeLessThan(layout.start.top);
      expect(layout.middle.top).toBeGreaterThan(layout.work.top);
      await expect(entry.locator(".taskcard-placeholder")).toHaveCount(3);
      await expect(editor).toHaveText("切换时保留草稿");

      await entry.getByRole("button", { name: "问一问" }).click();
      await entry.locator('.task-composer[data-mode="ask"]').waitFor();
      await entry.evaluate((panel) => Promise.all(panel.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    }
  } finally {
    await app.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
});
