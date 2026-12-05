import raw from "../../update.config.json";

declare const __STEPLUME_UPDATE_URL__: string;
declare const __STEPLUME_UPDATE_FEED__: string;
declare const __STEPLUME_UPDATE_CHANNEL__: string;
declare const __STEPLUME_UPDATE_PUBLISHER__: string;

const text = (value: unknown, max = 2000) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const baked = (value: unknown) => text(value);

function publishers(value: unknown): string[] {
  const rows = Array.isArray(value) ? value : [value];
  return rows
    .map((row) => text(row, 300))
    .filter((row) => row.length > 0);
}

const envPublisher = text(process.env.STEPLUME_UPDATE_PUBLISHER, 300);
const bakedPublisher = baked(__STEPLUME_UPDATE_PUBLISHER__);

export const updateConfig = {
  url:
    text(process.env.STEPLUME_UPDATE_URL) ||
    baked(__STEPLUME_UPDATE_URL__) ||
    text(raw.url),
  feed:
    text(process.env.STEPLUME_UPDATE_FEED) ||
    baked(__STEPLUME_UPDATE_FEED__) ||
    text(raw.feed),
  channel:
    text(process.env.STEPLUME_UPDATE_CHANNEL, 32) ||
    baked(__STEPLUME_UPDATE_CHANNEL__) ||
    text(raw.channel, 32) ||
    "latest",
  publisher: envPublisher
    ? [envPublisher]
    : bakedPublisher
      ? [bakedPublisher]
      : publishers(raw.publisher),
  startupDelayMs: 8000,
  intervalMs: 60 * 60 * 1000,
};