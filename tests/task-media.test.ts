import assert from "node:assert/strict";
import test from "node:test";
import { mediaSearch, mediaRead } from "../packages/agent-engine/media";
import { resolveTaskTools } from "../packages/capabilities";
import { attachmentFiles, mediaFormat, type TaskMedia } from "../packages/contracts/media";

const media: TaskMedia[] = [
  { id: "a".repeat(32), name: "铭牌.PNG", kind: "image", analysis: {
    durationMs: null, warnings: [], coverage: ["ocr"],
    evidence: [{ kind: "ocr", text: "验收批次 63021", startMs: null, endMs: null, speaker: null }],
  } },
  { id: "b".repeat(32), name: "会议.wav", kind: "audio", analysis: {
    durationMs: 95_000, warnings: [], coverage: ["speech"],
    evidence: [
      { kind: "speech", text: "项目背景", startMs: 0, endMs: 5000, speaker: "工程师" },
      { kind: "speech", text: "本周五完成验收", startMs: 72_140, endMs: 76_290, speaker: "工程师" },
    ],
  } },
];

test("media evidence can be searched across attachments and read with its original playback range", () => {
  assert.deepEqual(mediaFormat(media[0].name), { mime: "image/png", kind: "image" });
  assert.ok(attachmentFiles.test("会议.wav") && attachmentFiles.test("纪要.docx"));
  const { hits } = mediaSearch(media, { query: "验收" });
  assert.deepEqual(hits.map(x => x.name), ["铭牌.PNG", "会议.wav"]);
  const timeline = mediaSearch(media, { query: "", start: "01:10", end: "01:20" }).hits;
  assert.deepEqual(timeline.map(hit => hit.id), hits.slice(1).map(hit => hit.id));
  assert.equal(mediaRead(media, hits[1].id).startMs, 72_140);
  assert.equal(mediaRead(media, hits[1].id).speaker, "工程师");
  assert.throws(() => mediaRead(media.slice(0, 1), hits[1].id), /本轮媒体证据不存在/);
  const tools = resolveTaskTools({ bases: 0, hasWorkspace: true, fileAccess: true, mode: "do", enterpriseAvailable: false });
  assert.ok(!tools.some(tool => tool.startsWith("media_")));
});
