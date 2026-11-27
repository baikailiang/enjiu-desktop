import { build, Platform, Arch } from "electron-builder";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";

const text = (value, max = 2000) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const config = JSON.parse(await readFile("update.config.json", "utf8"));
const version = String(pkg.version);
const outDir = text(process.env.ENJIU_OUTPUT_DIR, 200) || "release";
const url = text(process.env.ENJIU_UPDATE_URL) || text(config.url);
const channel =
  text(process.env.ENJIU_UPDATE_CHANNEL, 32) ||
  text(config.channel, 32) ||
  "latest";
const publisherRows = process.env.ENJIU_UPDATE_PUBLISHER
  ? [process.env.ENJIU_UPDATE_PUBLISHER]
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

let files;
try {
  files = await build({
    targets: Platform.WINDOWS.createTarget(["nsis"], Arch.x64),
    config: {
      appId: "cn.enjiu.workbench",
      productName: "恩久工作台",
      asar: false,
      protocols: [{ name: "Enjiu Expert", schemes: ["enjiu"] }],
      npmRebuild: false,
      electronDist: resolve("node_modules/electron/dist"),
      directories: { output: outDir },
      files: ["build/**/*", "package.json"],
      afterPack: async ({ appOutDir }) => {
        const probe = await readFile(new URL("./check-packaged-runtime.mjs", import.meta.url));
        execFileSync(join(appOutDir, "Enjiu Workbench.exe"), ["--input-type=module", "-"], {
          cwd: join(appOutDir, "resources", "app"),
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NODE_PATH: "", NODE_OPTIONS: "" },
          input: probe, stdio: ["pipe", "inherit", "inherit"], windowsHide: true, timeout: 90000
        });
      },
      win: {
        executableName: "Enjiu Workbench",
        icon: "apps/desktop/assets/brand.ico",
        signAndEditExecutable: true,
      },
      nsis: {
        oneClick: false,
        installerIcon: "apps/desktop/assets/brand.ico",
        uninstallerIcon: "apps/desktop/assets/brand.ico",
        perMachine: false,
        allowToChangeInstallationDirectory: true,
        shortcutName: "恩久工作台",
        artifactName: "EnjiuMind-Setup-x64.${ext}",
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
        "。请关闭占用该目录的程序后重试，或用 ENJIU_OUTPUT_DIR 指定新目录。",
      { cause: error },
    );
  throw error;
}

const installers = files.filter((file) => file.endsWith(".exe"));
for (const name of [
  "@deepseek-ai/dsh-llm",
  "@deepseek-ai/dsh-sdk-protocol",
  "@deepseek-ai/dsh-session",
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
      "\n警告：未配置签名发布者，客户端不会强制校验安装包签名。正式发布请设置 update.config.json 的 publisher 或 ENJIU_UPDATE_PUBLISHER。",
    );
} else {
  console.log(
    "\n未配置更新源：安装包将不支持自动更新。请在 update.config.json 填写 url 后重新运行 npm run dist:win。",
  );
}
