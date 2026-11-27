import { createRequire } from "node:module";
import { copyFile, mkdir } from "node:fs/promises";

const require = createRequire(import.meta.url);
const env = (name) => (process.env[name] ?? "").trim();

export const builds = [
  {
    name: "main",
    config: {
      entryPoints: ["apps/desktop/main.ts"],
      outfile: "build/main.js",
      bundle: true,
      external: [
        "@deepseek-ai/*",
        "electron",
        "electron-updater",
        "@modelcontextprotocol/*",
      ],
      alias: { exceljs: require.resolve("exceljs/dist/exceljs.min.js") },
      define: {
        __ENJIU_UPDATE_URL__: JSON.stringify(env("ENJIU_UPDATE_URL")),
        __ENJIU_UPDATE_FEED__: JSON.stringify(env("ENJIU_UPDATE_FEED")),
        __ENJIU_UPDATE_CHANNEL__: JSON.stringify(env("ENJIU_UPDATE_CHANNEL")),
        __ENJIU_UPDATE_PUBLISHER__: JSON.stringify(
          env("ENJIU_UPDATE_PUBLISHER"),
        ),
      },
      banner: {
        js: "import { createRequire } from 'node:module'; const require=createRequire(import.meta.url);",
      },
      platform: "node",
      format: "esm",
    },
  },
  {
    name: "preload",
    config: {
      entryPoints: ["apps/desktop/preload.ts"],
      outfile: "build/preload.cjs",
      bundle: true,
      external: ["electron"],
      platform: "node",
      format: "cjs",
    },
  },
  {
    name: "web-prompt",
    config: {
      entryPoints: ["apps/desktop/web-prompt.ts"],
      outfile: "build/web-prompt.js",
      bundle: true,
      platform: "browser",
      minify: true,
      define: { "process.env.NODE_ENV": '"production"' },
    },
  },
  {
    name: "web-prompt-preload",
    config: {
      entryPoints: ["apps/desktop/web-prompt-preload.ts"],
      outfile: "build/web-prompt-preload.cjs",
      bundle: true,
      external: ["electron"],
      platform: "node",
      format: "cjs",
    },
  },
  {
    name: "renderer",
    config: {
      entryPoints: ["apps/desktop/renderer.tsx"],
      outfile: "build/app.js",
      bundle: true,
      platform: "browser",
      jsx: "automatic",
      minify: true,
      define: { "process.env.NODE_ENV": '"production"' },
    },
  },
  {
    name: "tools",
    config: {
      entryPoints: ["packages/dsh-tools/plugin.ts"],
      outfile: "build/tools.mjs",
      bundle: true,
      packages: "external",
      platform: "node",
      format: "esm",
    },
  },
];

export async function copyStatic() {
  await mkdir("build", { recursive: true });
  await Promise.all([
    copyFile("apps/desktop/index.html", "build/index.html"),
    copyFile("apps/desktop/assets/brand.png", "build/brand.png"),
    copyFile("apps/desktop/assets/brand.ico", "build/brand.ico"),
    ...["1", "2", "3", "4", "5", "6", "7", "8", "9", "9plus"].map((value) =>
      copyFile(
        "apps/desktop/assets/badge-" + value + ".png",
        "build/badge-" + value + ".png",
      ),
    ),
    copyFile("apps/desktop/web-prompt.html", "build/web-prompt.html"),
    copyFile("apps/desktop/web-prompt.css", "build/web-prompt.css"),
  ]);
}