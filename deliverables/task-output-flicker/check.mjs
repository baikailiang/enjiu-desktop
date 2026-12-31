// 从仓库根目录执行 node --import tsx deliverables/task-output-flicker/check.mjs
// 使用已有的 build、独立用户目录、本地登录夹具和回环模型服务。失败时返回非零退出码。
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { electron } from "../../e2e/desktop-auth-fixture.ts";

const words = ["你好！", "很高兴见到你。", "今天有什么可以帮你的吗？"];
let lastDelay = 170;
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (!raw) return res.writeHead(404).end();
  const input = JSON.parse(raw);
  if (!input.stream) {
    res.writeHead(200, { "Content-Type": "application/json" });
    const content = JSON.stringify({ action: "normal", confidence: 1 });
    return res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const head = { id: randomUUID(), object: "chat.completion.chunk", created: 1, model: input.model };
  const send = (delta, finish_reason = null) =>
    res.write("data: " + JSON.stringify({ ...head, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
  await delay(180);
  for (const [i, content] of words.entries()) {
    send(i === 0 ? { role: "assistant", content } : { content });
    await delay(i === words.length - 1 ? lastDelay : 170);
  }
  send({}, "stop");
  res.end("data: [DONE]\n\n");
});

const parent = resolve(tmpdir());
const profile = await mkdtemp(join(parent, "steplume-reply-check-"));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
let app;
try {
  await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
  app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.locator(".app-body").waitFor();
  await page.evaluate(port => window.desk.configure({
    provider: "custom", model: "fixture-hello", apiKey: "fixture", enterprise: "", token: "",
    providers: { custom: { apiKey: "fixture", baseURL: "http://127.0.0.1:" + port + "/v1" } },
  }), server.address().port);
  await page.evaluate(() => {
    window.desk.onTaskLiveText(({text}) => window.replyCheck?.ipc.push([performance.now(), "live", text.length]));
    window.desk.subscribe(() => window.replyCheck?.ipc.push([performance.now(), "changed"]));
    function sample() {
      const trace = window.replyCheck;
      if (trace) {
        const turn = document.querySelector(".turn[data-run-id]");
        const wrap = turn?.querySelector(".reply-wrap");
        const prose = [...(wrap?.querySelectorAll(".task-prose") ?? [])].filter(node =>
          node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && node.innerText.trim());
        const text = prose.map(n => n.innerText).join("");
        const frame = {
          t: performance.now(),
          live: !!wrap?.querySelector("[data-live-answer] .task-prose"),
          final: !!wrap?.querySelector(".turn-result .task-prose"),
          mode: turn?.dataset.runMode,
          y: prose[0]?.getBoundingClientRect().top,
          h: wrap?.getBoundingClientRect().height,
          count: prose.length, text,
        };
        if (trace.frames.length || (frame.live && text)) trace.frames.push(frame);
      }
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  for (const ms of [170, 8]) {
    lastDelay = ms;
    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    const entry = page.locator(".entry .task-composer");
    await entry.getByRole("textbox").fill("你好");
    await page.evaluate(() => { window.replyCheck = { frames: [], ipc: [] }; });
    await entry.getByRole("button", { name: "开始工作", exact: true }).click();
    await page.locator(".turn-result .task-prose").first().waitFor({ timeout: 90000 });
    await page.waitForTimeout(200);
    const { frames, ipc } = await page.evaluate(() => {
      const result = window.replyCheck;
      window.replyCheck = null;
      return result;
    });
    const first = frames[0];
    if (!first || first.mode !== "do" || !frames.some(f => f.final)) {
      throw Error("未采到新建任务从流式到终稿的完整过程，本轮无效。");
    }
    const t = time => Math.round(time - first.t);
    const changes = frames.filter((x, i) => !i ||
      ["text", "count", "live", "final", "y", "h"].some(k => x[k] !== frames[i - 1][k]));
    console.log("末段到结束间隔 " + ms + " ms，以下时间相对首个流式正文帧。");
    console.table(changes.map(x => ({
      ms: t(x.t), 阶段: x.final ? "终稿" : x.live ? "流式" : x.text ? "进度" : "空白",
      字数: x.text.length, 正文块: x.count, 纵坐标: x.y, 回复区高度: x.h,
    })));
    console.log("通知", ipc.filter(([at]) => t(at) >= -100).map(([at, ...args]) => [t(at), ...args]));
    const blank = frames.filter(f => !f.text).length;
    const duplicate = frames.filter(f => f.count > 1).length;
    const regression = frames.filter((f, i) => i && !f.text.startsWith(frames[i - 1].text)).length;
    const moved = frames.some(f => f.text && (Math.abs(f.y - first.y) > 1 || Math.abs(f.h - first.h) > 1));
    const finalOK = frames.at(-1).final && frames.at(-1).text === words.join("");
    console.log({ blank, duplicate, regression, moved, finalOK });
    if (blank || duplicate || regression || moved || !finalOK) process.exitCode = 1;
  }
} finally {
  server.close();
  server.closeAllConnections();
  await app?.close().catch(() => {});
  if (dirname(profile) === parent && basename(profile).startsWith("steplume-reply-check-")) {
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
}
