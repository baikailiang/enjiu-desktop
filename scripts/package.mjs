import { build, Platform, Arch } from "electron-builder";
import { basename, dirname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, createReadStream, existsSync } from "node:fs";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { prepareMemoryCore } from "./prepare-memorycore.mjs";

const text = (value, max = 2000) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
function validateOptionalLoginUrl(name, path) {
  const value = text(process.env[name]);
  if (!value) return;
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      !url.pathname.replace(/\/$/, "").endsWith(path)) {
    throw Error(`${name} 必须是以 ${path} 结尾的 HTTPS 地址`);
  }
}
/* 学校配置在运行时由签名配置提供；构建时登录地址仅作为可选兜底。 */
validateOptionalLoginUrl("STEPLUME_LOGIN_WEB_URL", "/desktop/login");
validateOptionalLoginUrl("STEPLUME_LOGIN_API_URL", "/api/v1");

const pkg = JSON.parse(await readFile("package.json", "utf8"));
const brand = JSON.parse(await readFile("brand.config.json", "utf8"));
const config = JSON.parse(await readFile("update.config.json", "utf8"));
const version = String(pkg.version);
const outDir = text(process.env.STEPLUME_OUTPUT_DIR, 200) || "release";
const url = text(process.env.STEPLUME_UPDATE_URL) || text(config.url);
const channel =
  text(process.env.STEPLUME_UPDATE_CHANNEL, 32) ||
  text(config.channel, 32) ||
  "latest";
const publisherRows = process.env.STEPLUME_UPDATE_PUBLISHER
  ? [process.env.STEPLUME_UPDATE_PUBLISHER]
  : Array.isArray(config.publisher)
    ? config.publisher
    : [config.publisher];
const publisher = publisherRows
  .map((value) => text(value, 300))
  .filter(Boolean);
const requireSignature = config.requireSignature !== false;
if (url) {
  const parsed = new URL(url);
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  )
    throw Error("更新源必须是 HTTPS 根地址，且不能包含凭据、查询或锚点");
}

const notesFile = resolve("release-notes", version + ".md");
const releaseInfo = existsSync(notesFile)
  ? { releaseNotes: await readFile(notesFile, "utf8") }
  : undefined;
const publish = url
  ? [
      {
        provider: "generic",
        url: url.replace(/\/+$/, ""),
        channel,
        ...(publisher.length ? { publisherName: publisher } : {}),
      },
    ]
  : undefined;

const rcedit = resolve("scripts/tools/rcedit-x64.exe");
const brandIcon = resolve("apps/desktop/assets/brand.ico");
const electronSource = resolve("node_modules/electron/dist");
if (!existsSync(rcedit) || !existsSync(brandIcon) || !existsSync(join(electronSource, "electron.exe")))
  throw Error("打包缺少 rcedit、品牌图标或 Electron 运行时");
const memoryCore = await prepareMemoryCore();

// 依赖目录里不该随包发布的内容：V8 编译缓存（单个依赖就能产生上万个碎文件）、
// 源码映射、测试与示例目录。安装慢的根因就是碎文件数量，这里尽量压掉。
const junkFilter = [
  "**/*",
  "!**/.v8-cache{,/**}",
  "!**/*.map",
  "!**/{test,tests,__tests__,__mocks__,spec,example,examples,docs}/**",
  "!**/{.github,.git,.vscode,coverage}/**",
  // epsg-index 的 s/ 目录是「每个 EPSG 编码一个 JSON」的碎文件（8000+ 个），
  // 但 @file-viewer 只静态引用了 epsg-index/all.json，全仓库没有任何地方引用 s/ 下的文件，
  // 且这一整块只有地理 3D（LAS 点云/CityJSON）会用到。排除后正常文档/图片/Office 预览不受影响。
  "!**/epsg-index/s{,/**}",
];
const temporaryRoot = await realpath(tmpdir());
const electronDist = await mkdtemp(join(temporaryRoot, "steplume-electron-dist-"));

let files;
try {
  // Windows locks Electron's executable while the development app is open.
  await cp(electronSource, electronDist, { recursive: true });
  const electronExe = join(electronDist, "electron.exe");
  chmodSync(electronExe, 0o666);
  execFileSync(rcedit, [
    electronExe,
    "--set-icon", brandIcon,
    "--set-version-string", "ProductName", brand.productName,
    "--set-version-string", "FileDescription", brand.productName,
    "--set-version-string", "InternalName", brand.executableName,
    "--set-version-string", "OriginalFilename", brand.executableName + ".exe",
  ], { stdio: "inherit", windowsHide: true, timeout: 120000 });
  files = await build({
    targets: Platform.WINDOWS.createTarget(["nsis"], Arch.x64),
    config: {
      appId: brand.appId,
      productName: brand.productName,
      asar: false,
      protocols: [{ name: brand.protocolName, schemes: [brand.protocol] }],
      npmRebuild: false,
      // 语言包只保留中英文，去掉其余 50 多个 locale（约 44MB）
      electronLanguages: ["zh-CN", "en-US"],
      electronDist,
      directories: { output: outDir },
      files: ["build/**/*", "package.json", ...junkFilter.slice(1)],
      extraResources: [
        { from: memoryCore, to: "memorycore", filter: [...junkFilter, "!package-lock.json", "!node_modules{,/**}"] },
        // Electron Builder skips each source directory's root node_modules.
        { from: join(memoryCore, "node_modules"), to: "memorycore/node_modules", filter: junkFilter },
      ],
      afterPack: async ({ appOutDir }) => {
        const probe = await readFile(new URL("./check-packaged-runtime.mjs", import.meta.url));
        execFileSync(join(appOutDir, brand.executableName + ".exe"), ["--input-type=module", "-"], {
          cwd: join(appOutDir, "resources", "app"),
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NODE_PATH: "", NODE_OPTIONS: "" },
          input: probe, stdio: ["pipe", "inherit", "inherit"], windowsHide: true, timeout: 90000
        });
      },
      win: {
        executableName: brand.executableName,
        icon: "apps/desktop/assets/brand.ico",
        signAndEditExecutable: false,
      },
      nsis: {
        oneClick: false,
        installerIcon: "apps/desktop/assets/brand.ico",
        uninstallerIcon: "apps/desktop/assets/brand.ico",
        perMachine: true,
        allowToChangeInstallationDirectory: false,
        shortcutName: brand.appName,
        uninstallDisplayName: brand.productName,
        artifactName: brand.installerName.replace(".exe", ".${ext}"),
      },
      compression: "normal",
      ...(publish ? { publish } : {}),
      ...(releaseInfo ? { releaseInfo } : {}),
    },
  });
} catch (error) {
  if (/EBUSY|EPERM|resource busy|being used by another process/i.test(String(error)))
    throw Error(
      "构建输出目录被占用：" +
        outDir +
        "。请关闭占用该目录的程序后重试，或用 STEPLUME_OUTPUT_DIR 指定新目录。",
      { cause: error },
    );
  throw error;
} finally {
  const actual = await realpath(electronDist);
  if (!relative(temporaryRoot, dirname(actual)) && basename(actual).startsWith("steplume-electron-dist-"))
    await rm(actual, { recursive: true, force: true });
}

const installers = files.filter((file) => file.endsWith(".exe"));
for (const name of [
  "@deepseek-ai/dsh-llm",
  "@deepseek-ai/dsh-sdk-protocol",
  "@deepseek-ai/dsh-session",
  "@deepseek-ai/dsh-agent-team",
  "@deepseek-ai/dsh-tool-agent-team",
  "@deepseek-ai/dsh-subagent",
  "@deepseek-ai/dsh-subagent-spawn-in-process",
  "@deepseek-ai/dsh-tool-subagent",
  "@deepseek-ai/dsh-tool-subagent-control",
]) {
  if (
    !existsSync(join(outDir, "win-unpacked/resources/app/node_modules", name))
  )
    throw Error("打包缺少运行时依赖：" + name);
}
for (const file of installers) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  await writeFile(file + ".sha256", hash.digest("hex") + "\n");
}

if (publish) {
  if (requireSignature && publisher.length && !process.env.CSC_LINK)
    console.warn(
      "\n警告：已配置签名发布者但未设置 CSC_LINK，安装包未签名，客户端会拒绝安装该更新。",
    );
  if (!requireSignature)
    console.log("签名校验已按 update.config.json 关闭，构建未签名内部试用包。");
  const updateFile = resolve(outDir, channel + ".yml");
  const updateConfigFile = resolve(
    outDir + "/win-unpacked/resources/app-update.yml",
  );
  if (!existsSync(updateFile))
    throw Error("缺少更新清单：" + updateFile);
  if (!existsSync(updateConfigFile))
    throw Error("缺少安装包内更新配置：" + updateConfigFile);
  for (const installer of installers)
    if (!existsSync(installer + ".blockmap"))
      throw Error("缺少差分清单：" + installer + ".blockmap");
  console.log("\n更新发布文件已生成。上传顺序：");
  console.log("1. 安装包与差分清单（先确认可下载）");
  for (const installer of installers) {
    console.log("   " + installer);
    console.log("   " + installer + ".blockmap");
  }
  console.log("2. 版本清单（短缓存或每次重新验证）");
  console.log("   " + updateFile);
  console.log("3. 广播发布事件（仅触发检查）：");
  console.log(
    '   event: release\ndata: {"version":"' +
      version +
      '","channel":"' +
      channel +
      '"}',
  );
  if (requireSignature && !publisher.length)
    console.warn(
      "\n警告：未配置签名发布者，客户端不会强制校验安装包签名。正式发布请设置 update.config.json 的 publisher 或 STEPLUME_UPDATE_PUBLISHER。",
    );
} else {
  console.log(
    "\n未配置更新源：安装包将不支持自动更新。请在 update.config.json 填写 url 后重新运行 npm run dist:win。",
  );
}
