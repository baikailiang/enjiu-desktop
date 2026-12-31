import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { copyFile, cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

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
        "koffi",
        "sharp",
        "@modelcontextprotocol/*",
        "pdfjs-dist/*",
      ],
      alias: { exceljs: require.resolve("exceljs/dist/exceljs.min.js") },
      define: {
        __STEPLUME_LOGIN_WEB_URL__: JSON.stringify(env("STEPLUME_LOGIN_WEB_URL")),
        __STEPLUME_LOGIN_API_URL__: JSON.stringify(env("STEPLUME_LOGIN_API_URL")),
        __STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY__: JSON.stringify(env("STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY")),
        __STEPLUME_ALLOW_INSECURE_HTTP__: JSON.stringify(env("STEPLUME_ALLOW_INSECURE_HTTP")),
        __STEPLUME_UPDATE_URL__: JSON.stringify(env("STEPLUME_UPDATE_URL")),
        __STEPLUME_UPDATE_FEED__: JSON.stringify(env("STEPLUME_UPDATE_FEED")),
        __STEPLUME_UPDATE_CHANNEL__: JSON.stringify(env("STEPLUME_UPDATE_CHANNEL")),
        __STEPLUME_UPDATE_PUBLISHER__: JSON.stringify(
          env("STEPLUME_UPDATE_PUBLISHER"),
        ),
      },
      banner: {
        js: "import { createRequire as createBundleRequire } from 'node:module'; const require=createBundleRequire(import.meta.url);",
      },
      platform: "node",
      format: "esm",
    },
  },
  {
    name: "skill-action-worker",
    config: {
      entryPoints: ["packages/agent-engine/skill-action-worker.mjs"],
      outfile: "build/skill-action-worker.mjs",
      bundle: true,
      packages: "external",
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
      entryPoints: { app: "apps/desktop/renderer.tsx" },
      outdir: "build",
      chunkNames: "chunks/[name]-[hash]",
      format: "esm",
      splitting: true,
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

export function prepareFileViewerAssets() {
  // Workers, WASM and fonts are resolved next to the renderer at runtime.
  if (!existsSync("build/file-viewer/flyfish-viewer-assets.json")) {
    console.log("[build] copying file-viewer runtime assets…");
    execSync("npx --no-install file-viewer-copy-assets ./build/file-viewer", { stdio: "inherit" });
  }
}

export async function copyStatic() {
  await mkdir("build", { recursive: true });
  const font = dirname(require.resolve("@fontsource/noto-sans-sc/400.css"));
  const fontOut = "build/pdf-font";
  await mkdir(join(fontOut, "files"), { recursive: true });
  const pdfjs = dirname(require.resolve("pdfjs-dist/package.json"));
  const pdfjsOut = join("build", "pdfjs");
  const pdfjsVersion = require("pdfjs-dist/package.json").version;
  const pdfjsMarker = join(pdfjsOut, ".version");
  const pdfjsCopied =
    existsSync(pdfjsMarker) && readFileSync(pdfjsMarker, "utf8") === pdfjsVersion;
  if (!pdfjsCopied) {
    await cp(join(pdfjs, "cmaps"), join(pdfjsOut, "cmaps"), { recursive: true, force: true });
    await cp(join(pdfjs, "standard_fonts"), join(pdfjsOut, "standard_fonts"), { recursive: true, force: true });
    writeFileSync(pdfjsMarker, pdfjsVersion);
  }
  await Promise.all([
    copyFile("apps/desktop/index.html", "build/index.html"),
    copyFile("apps/desktop/startup.js", "build/startup.js"),
    copyFile("apps/desktop/assets/brand.png", "build/brand.png"),
    copyFile("apps/desktop/assets/login-mascot.png", "build/login-mascot.png"),
    copyFile("apps/desktop/assets/task-hero.png", "build/task-hero.png"),
    copyFile("apps/desktop/assets/brand.ico", "build/brand.ico"),
    cp("apps/desktop/assets/icons", "build/icons", { recursive: true, force: true }),
    cp("apps/desktop/assets/illustrations", "build/illustrations", { recursive: true, force: true }),
    ...["1", "2", "3", "4", "5", "6", "7", "8", "9", "9plus"].map((value) =>
      copyFile(
        "apps/desktop/assets/badge-" + value + ".png",
        "build/badge-" + value + ".png",
      ),
    ),
    copyFile("apps/desktop/web-prompt.html", "build/web-prompt.html"),
    copyFile("apps/desktop/web-prompt.css", "build/web-prompt.css"),
    copyFile("apps/desktop/pdf-print.html", "build/pdf-print.html"),
    copyFile("apps/desktop/pdf-print.css", "build/pdf-print.css"),
    copyFile(join(font, "LICENSE"), join(fontOut, "LICENSE")),
    ...["400.css", "700.css"].map(async name => {
      const css = await readFile(join(font, name), "utf8");
      await writeFile(join(fontOut, name), css.replace(/, url\([^)]*\.woff\) format\('woff'\)/g, ""));
    }),
    ...(await readdir(join(font, "files"))).filter(name => /-(400|700)-normal\.woff2$/.test(name))
      .map(name => copyFile(join(font, "files", name), join(fontOut, "files", name))),
  ]);
}
