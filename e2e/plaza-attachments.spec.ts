import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import type { PlazaItem } from "../packages/contracts/plaza";
import type { Start } from "../packages/contracts";

test("新建任务的本地附件与广场引用共存，移除引用同步更新任务请求", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-plaza-attachments-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const app = await electron.launch({
    args: [".", "--user-data-dir=" + profile, "--disable-gpu"],
    env,
  });

  const item: PlazaItem = {
    id: 31, title: "采购制度资料", description: "采购制度简介", type: "experience",
    course: "", about: "", authorId: null, author: "测试分享人", tags: [],
    mine: false, following: false, favorited: false, followers: 0,
    favorites: 0, views: 0, quotes: 0, documents: 0, featured: false,
  };
  const ref = "fixture-plaza-reference";
  try {
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await app.evaluate(({ ipcMain }, {item, ref}) => {
      const submissions: Start[] = [];
      Reflect.set(globalThis, "plazaAttachmentSubmissions", submissions);
      // 使用测试登录账号，避免打开广场时模拟出切换账号并清空草稿附件。
      for (const channel of ["plaza:list", "plaza:files", "plaza:reference", "attachments:pick", "submitTask"])
        ipcMain.removeHandler(channel);
      ipcMain.handle("plaza:list", () => ({ items: [item], total: 1, featured: [] }));
      ipcMain.handle("plaza:files", () => ({ files: [], folders: [], more: false }));
      ipcMain.handle("plaza:reference", () => ({
        kbId: item.id, title: item.title, name: item.title, version: "fixture-version", ref,
      }));
      ipcMain.handle("attachments:pick", () => [{
        index: 0, name: "采购台账.xlsx", ok: true,
        attachment: { id: "fixture-local", name: "采购台账.xlsx", size: 1024, readable: true },
      }]);
      ipcMain.handle("submitTask", (_event, request: Start) => {
        submissions.push(request);
        return Promise.reject(Error("测试已拦截发送"));
      });
    }, {item, ref});
    const prompt = "帮我总结采购要求";
    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    const composer = page.locator(".entry .task-composer");
    const editor = composer.getByRole("textbox");
    const plainText = (target: typeof editor) => target.evaluate(el => {
      const clone = el.cloneNode(true) as HTMLElement;
      clone.querySelectorAll(".inline-chip, .tchip").forEach(node => node.remove());
      return (clone.innerText || "").replace(/\u200b/g, "").replace(/\n+$/, "");
    });
    await editor.fill(prompt);
    await composer.getByRole("button", { name: /^添加文件、/ }).click();
    await page.getByRole("button", { name: "本地文件", exact: true }).click();

    const inlineCard = composer.locator(".inline-chip").filter({ hasText: "采购台账.xlsx" });
    await expect(inlineCard).toBeVisible();
    await expect(composer.getByRole("list", { name: "本轮附件" })).toHaveCount(0);
    await page.getByRole("button", { name: "知识广场", exact: true }).click();
    await page.locator(".plaza-card-open").filter({ hasText: "采购制度资料" }).click();
    await page.getByRole("button", { name: "引用知识简介到工作", exact: true }).click();

    const selection = composer.locator(".entry-selection");
    const quote = selection.locator(".selection-tag").filter({hasText: "广场 · " + item.title});
    await expect(quote).toBeVisible();
    await expect(inlineCard).toBeVisible();
    // 普通文档进入正文行内引用，广场引用仍在卡下方的引用区。示例组要跟随整个输入组件移动。
    const gap = await selection.evaluate(row => {
      const examples = row.closest(".entry")!.querySelector(".task-examples")!;
      return examples.getBoundingClientRect().top - row.getBoundingClientRect().bottom;
    });
    expect(Math.abs(gap - 50)).toBeLessThanOrEqual(1);
    expect(await plainText(editor)).toBe(prompt);

    await composer.getByRole("button", { name: "开始工作" }).click();
    await expect(page.getByText(/测试已拦截发送/)).toBeVisible();
    await quote.hover();
    await quote.getByRole("button", { name: "移出 广场 · " + item.title }).click();
    await expect(quote).toHaveCount(0);
    await expect(inlineCard).toBeVisible();
    await composer.getByRole("button", { name: "开始工作" }).click();

    const submissions: Start[] = await app.evaluate(() => Reflect.get(globalThis, "plazaAttachmentSubmissions"));
    expect(submissions).toHaveLength(2);
    expect(submissions[0].prompt).toBe(prompt);
    expect(submissions[0].plazaRefs).toEqual([ref]);
    expect(submissions[1].plazaRefs).toBeUndefined();
    expect(submissions[0].attachments).toEqual(["fixture-local"]);
    expect(submissions[1].attachments).toEqual(["fixture-local"]);
  } finally {
    await app.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
});
