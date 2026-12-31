import { createHash, createPublicKey, verify } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
const command = args[0];
const flags = new Map();
for (let index = 1; index < args.length; index++) {
  const token = args[index];
  if (!token.startsWith("--")) continue;
  flags.set(token.slice(2), args[index + 1] && !args[index + 1].startsWith("--") ? args[++index] : "true");
}
const required = (name) => {
  const value = flags.get(name);
  if (!value) throw Error("缺少参数 --" + name);
  return value;
};

function canonical(value) {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (typeof value === "object") {
    return "{" + Object.keys(value).filter((key) => value[key] !== undefined).sort()
      .map((key) => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

/** 测试环境开关：允许内网 IP 使用 http；公网地址仍然强制 HTTPS。与 apps/desktop/school-config.ts 保持一致。 */
function insecureHttpAllowed() {
  const flag = (process.env.STEPLUME_ALLOW_INSECURE_HTTP || "").trim().toLowerCase();
  return flag === "1" || flag === "true";
}

function isPrivateHost(hostname) {
  const host = String(hostname || "").trim().toLowerCase();
  if (host === "localhost" || host.endsWith(".local")) return true;
  const matched = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!matched) return false;
  const [first, second] = [Number(matched[1]), Number(matched[2])];
  if (first === 10 || first === 127) return true;
  if (first === 192 && second === 168) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  return false;
}

function assertServiceBaseUrlAllowed(serviceBaseUrl) {
  const value = String(serviceBaseUrl || "");
  if (/^https:\/\//.test(value)) return;
  if (/^http:\/\//.test(value) && insecureHttpAllowed()) {
    let host = "";
    try {
      host = new URL(value).hostname;
    } catch {
      host = "";
    }
    if (isPrivateHost(host)) return;
  }
  throw Error("学校服务根地址必须使用 HTTPS");
}

async function loadSignedConfig(path) {
  const raw = JSON.parse(await readFile(path, "utf8"));
  if (!raw || typeof raw !== "object" || !raw.payload || !raw.signature) throw Error("学校配置缺少签名信封");
  const payload = raw.payload;
  if (payload.format !== "steplume-school-config-1") throw Error("学校配置格式不受支持");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(String(payload.tenantCode || ""))) throw Error("租户标识无效");
  if (!/^https:\/\//.test(String(payload.serviceBaseUrl || "")) && !/^http:\/\/(127\.0\.0\.1|localhost)/.test(String(payload.serviceBaseUrl || "")))
    assertServiceBaseUrlAllowed(payload.serviceBaseUrl);
  const publicKey = process.env.STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY?.trim();
  if (!publicKey) throw Error("分发必须通过 STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY 配置学校配置验签公钥");
  if (raw.signature.alg !== "Ed25519") throw Error("学校配置签名无效");
  const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
  if (!verify(null, Buffer.from(canonical(payload), "utf8"), key, Buffer.from(String(raw.signature.value || ""), "base64url")))
    throw Error("学校配置签名校验失败");
  return { raw, payload };
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function findMakensis() {
  const configured = process.env.MAKENSIS_EXE?.trim();
  if (configured && existsSync(configured)) return configured;
  const cacheRoots = [
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "electron-builder", "Cache", "nsis"),
    join(process.env.HOME || "", ".cache", "electron-builder", "nsis"),
  ].filter(Boolean);
  for (const root of cacheRoots) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root)) {
      const candidate = join(root, entry, "makensis.exe");
      if (existsSync(candidate)) return candidate;
    }
  }
  try {
    const output = execFileSync(process.platform === "win32" ? "where" : "which", ["makensis"], { encoding: "utf8" });
    const first = output.split(/\r?\n/)[0].trim();
    if (first && existsSync(first)) return first;
  } catch {}
  throw Error("未找到 makensis，请安装 NSIS 或设置 MAKENSIS_EXE");
}

async function buildWindowsWrapper() {
  if (process.platform !== "win32") throw Error("Windows 学校包装器需要在 Windows 构建机上生成");
  const configPath = resolve(required("config"));
  const corePath = resolve(required("core"));
  const outDir = resolve(required("out"));
  if (!existsSync(corePath)) throw Error("核心安装包不存在：" + corePath);
  const { payload } = await loadSignedConfig(configPath);
  const makensis = findMakensis();
  await mkdir(outDir, { recursive: true });
  const outFile = join(outDir, `Steplume-${payload.tenantCode.replace(/^tenant-/, "")}-Setup-x64.exe`);
  const work = mkdtempSync(join(tmpdir(), "steplume-wrapper-"));
  const nsiPath = join(work, "wrapper.nsi");
  const nsisPath = (path) => path.replace(/\//g, "\\");
  const tenant = payload.tenantCode;
  const schoolName = payload.schoolName.replace(/"/g, "");
  const nsi = `\uFEFFUnicode true
RequestExecutionLevel admin
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
Name "Steplume"
OutFile "${nsisPath(outFile)}"
InstallDir "$PROGRAMFILES64\\Steplume"
BrandingText "Steplume"
Page instfiles

Function .onInit
  nsExec::Exec 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { if (Test-Path $\\"C:\\ProgramData\\Steplume\\school-config.json$\\") { $$j = Get-Content -Raw -Encoding UTF8 $\\"C:\\ProgramData\\Steplume\\school-config.json$\\" | ConvertFrom-Json; if ($$j.payload.tenantCode -and $$j.payload.tenantCode -ne $\\"${tenant}$\\") { exit 2 } } } catch {}; exit 0"'
  Pop $0
  \${If} $0 == 2
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "本机已安装其他学校版本的 Steplume。继续将卸载并切换为 ${schoolName}，原学校登录配置和会话将被清除。是否继续？" IDYES switchSchool
    Quit
    switchSchool:
    nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Remove-Item -Force -ErrorAction SilentlyContinue $\\"C:\\ProgramData\\Steplume\\school-config.json$\\", $\\"C:\\Users\\*\\AppData\\Local\\Steplume\\school-config.cache.json$\\", $\\"C:\\Users\\*\\AppData\\Roaming\\Steplume\\connector-account.enc$\\", $\\"C:\\Users\\*\\AppData\\Roaming\\Steplume\\desktop-login-pending.enc$\\""'
    Pop $0
  \${EndIf}
FunctionEnd

Section "Install"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  DetailPrint "正在解压安装组件（约 578MB）…"
  File "/oname=core-setup.exe" "${nsisPath(corePath)}"

  ; 内层核心安装器是静默安装（/S），既没有窗口也没有进度条。
  ; 这里用磁盘剩余空间变化估算进度、用 tasklist 判断它何时结束，
  ; 让用户看得到"还在动"，不会误以为卡死。
  \${GetRoot} "$INSTDIR" $R0
  \${DriveSpace} "$R0\\" "/D=F /S=M" $R1
  StrCpy $R2 0
  DetailPrint "正在安装核心文件（约 2.4GB、8 万多个文件），窗口暂时无响应属正常，请不要关闭…"
  Exec '"$PLUGINSDIR\\core-setup.exe" /S'

  wait_core:
    Sleep 1000
    \${DriveSpace} "$R0\\" "/D=F /S=M" $R3
    IntOp $R4 $R1 - $R3
    \${If} $R4 < 0
      StrCpy $R4 0
    \${EndIf}
    IntOp $R5 $R4 * 98
    IntOp $R5 $R5 / 2400
    \${If} $R5 > 98
      StrCpy $R5 98
    \${EndIf}
    \${If} $R5 > $R2
      StrCpy $R2 $R5
      GetDlgItem $R6 $HWNDPARENT 1004
      SendMessage $R6 \${PBM_SETPOS} $R5 0
      DetailPrint "已写入约 $R4 MB（约 $R5%）…"
    \${EndIf}
    nsExec::Exec 'cmd /c tasklist /FI "IMAGENAME eq core-setup.exe" /NH | find /C /I "core-setup" >nul'
    Pop $R7
    \${If} $R7 != 0
      Goto core_done
    \${EndIf}
    Goto wait_core

  core_done:
  \${IfNot} \${FileExists} "$INSTDIR\\resources\\app-update.yml"
    MessageBox MB_ICONSTOP "核心安装程序未能完成，请重试或联系学校管理员。"
    Abort
  \${EndIf}
  CreateDirectory "$WINDIR\\..\\ProgramData\\Steplume"
  SetOutPath "$WINDIR\\..\\ProgramData\\Steplume"
  SetFileAttributes "$WINDIR\\..\\ProgramData\\Steplume\\school-config.json" NORMAL
  File "/oname=school-config.json" "${nsisPath(configPath)}"
  SetFileAttributes "$WINDIR\\..\\ProgramData\\Steplume\\school-config.json" READONLY
SectionEnd
`;
  try {
    writeFileSync(nsiPath, nsi, "utf8");
    execFileSync(makensis, [nsiPath], { stdio: "inherit", windowsHide: true, timeout: 120000 });
    const result = { platform: "windows", tenantCode: tenant, packagePath: outFile, sha256: sha256File(outFile) };
    console.log(JSON.stringify(result));
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function buildMacPkg() {
  if (process.platform !== "darwin") throw Error("macOS 学校安装包需要在 macOS 构建机上生成");
  const configPath = resolve(required("config"));
  const appPath = resolve(required("app"));
  const outDir = resolve(required("out"));
  const version = required("version");
  if (!existsSync(appPath)) throw Error("找不到已签名的 Steplume.app：" + appPath);
  const { payload } = await loadSignedConfig(configPath);
  const arch = required("arch");
  await mkdir(outDir, { recursive: true });
  const outFile = join(outDir, `Steplume-${payload.tenantCode.replace(/^tenant-/, "")}-${arch}.pkg`);
  const work = mkdtempSync(join(tmpdir(), "steplume-pkg-"));
  const root = join(work, "root");
  const scripts = join(work, "scripts");
  try {
    await cp(appPath, join(root, "Applications", "Steplume.app"), { recursive: true, verbatimSymlinks: true });
    await mkdir(join(root, "Library", "Application Support", "Steplume"), { recursive: true });
    await cp(configPath, join(root, "Library", "Application Support", "Steplume", "school-config.json"));
    await mkdir(scripts, { recursive: true });
    const preinstall = `#!/bin/bash
set -e
CONFIG="/Library/Application Support/Steplume/school-config.json"
if [ -f "$CONFIG" ]; then
  EXISTING=$(/usr/bin/sed -n 's/.*"tenantCode"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$CONFIG" | head -1)
  if [ -n "$EXISTING" ] && [ "$EXISTING" != "${payload.tenantCode}" ]; then
    rm -f "$CONFIG"
    rm -f /Users/*/Library/Application\\ Support/Steplume/school-config.cache.json
    rm -f /Users/*/Library/Application\\ Support/Steplume/connector-account.enc
    rm -f /Users/*/Library/Application\\ Support/Steplume/desktop-login-pending.enc
  fi
fi
exit 0
`;
    const postinstall = `#!/bin/bash
set -e
chmod 644 "/Library/Application Support/Steplume/school-config.json" || true
chown root:wheel "/Library/Application Support/Steplume/school-config.json" || true
exit 0
`;
    writeFileSync(join(scripts, "preinstall"), preinstall, { mode: 0o755 });
    writeFileSync(join(scripts, "postinstall"), postinstall, { mode: 0o755 });
    const component = join(work, "component.pkg");
    execFileSync("pkgbuild", [
      "--root", root, "--scripts", scripts,
      "--identifier", `cn.longrace.steplume.${payload.tenantCode}`,
      "--version", version, "--install-location", "/", component,
    ], { stdio: "inherit" });
    execFileSync("productbuild", ["--package", component, outFile], { stdio: "inherit" });
    const signIdentity = process.env.STEPLUME_MAC_INSTALLER_SIGN?.trim();
    if (signIdentity) {
      const signed = outFile + ".signed";
      execFileSync("productsign", ["--sign", signIdentity, outFile, signed], { stdio: "inherit" });
      await cp(signed, outFile);
      await rm(signed, { force: true });
    }
    if (process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID) {
      execFileSync("xcrun", [
        "notarytool", "submit", outFile, "--wait",
        "--apple-id", process.env.APPLE_ID,
        "--password", process.env.APPLE_APP_SPECIFIC_PASSWORD,
        "--team-id", process.env.APPLE_TEAM_ID,
      ], { stdio: "inherit" });
      execFileSync("xcrun", ["stapler", "staple", outFile], { stdio: "inherit" });
    } else {
      console.warn("未配置 APPLE_ID/APPLE_APP_SPECIFIC_PASSWORD/APPLE_TEAM_ID，跳过 macOS pkg 公证。");
    }
    const result = { platform: "macos", tenantCode: payload.tenantCode, packagePath: outFile, sha256: sha256File(outFile) };
    console.log(JSON.stringify(result));
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function buildUpdateBundle() {
  const platform = required("platform");
  const arch = required("arch");
  const coreDir = resolve(required("core-dir"));
  const outDir = resolve(required("out"));
  if (!["windows", "macos"].includes(platform)) throw Error("platform 只能是 windows 或 macos");
  if (!["x64", "arm64", "universal"].includes(arch)) throw Error("arch 无效");
  if (!existsSync(coreDir)) throw Error("核心产物目录不存在：" + coreDir);
  const target = join(outDir, platform === "windows" ? "win" : "mac", arch);
  await mkdir(target, { recursive: true });
  if (platform === "windows") {
    const manifest = join(coreDir, "latest.yml");
    if (!existsSync(manifest)) {
      throw Error("Windows 核心产物缺少 latest.yml：" + readdirSync(coreDir).join(", "));
    }
    const manifestText = await readFile(manifest, "utf8");
    const manifestPath = manifestText.match(/^path:\s*['"]?([^'"\r\n]+?)['"]?\s*$/m)?.[1]?.trim() || "";
    const manifestUrl = manifestText.match(/^\s*-\s*url:\s*['"]?([^'"\r\n]+?)['"]?\s*$/m)?.[1]?.trim() || "";
    const referencedName = manifestPath || manifestUrl;
    if (referencedName && !/^[^/\\]+\.exe$/i.test(referencedName)) {
      throw Error("latest.yml 中的安装包文件名无效：" + referencedName);
    }
    const installerName = referencedName || ["Steplume-Core-Setup-x64.exe", "Steplume-Setup-x64.exe"].find((name) => existsSync(join(coreDir, name)));
    if (!installerName) {
      throw Error("Windows 核心产物缺少安装包：" + readdirSync(coreDir).join(", "));
    }
    const installer = join(coreDir, installerName);
    const blockmap = installer + ".blockmap";
    if (!existsSync(installer) || !existsSync(blockmap)) {
      throw Error("Windows 核心产物缺少安装包或 blockmap：" + readdirSync(coreDir).join(", "));
    }
    await cp(installer, join(target, installerName));
    await cp(blockmap, join(target, `${installerName}.blockmap`));
    await cp(manifest, join(target, "latest.yml"));
  } else {
    const files = readdirSync(coreDir);
    const manifest = files.find((name) => name === "latest-mac.yml" || name.includes("mac.yml"));
    const zip = files.find((name) => name.endsWith(".zip"));
    if (!manifest || !zip) throw Error("macOS 核心产物缺少 zip 或 latest-mac.yml：" + files.join(", "));
    await cp(join(coreDir, zip), join(target, zip));
    await cp(join(coreDir, manifest), join(target, "latest-mac.yml"));
  }
  const result = {
    platform,
    arch,
    bundleDir: target,
    manifestUrl: join(target, platform === "windows" ? "latest.yml" : "latest-mac.yml"),
  };
  const resultFile = join(outDir, `update-${platform}-${arch}.json`);
  await writeFile(resultFile, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
}

if (command === "wrapper") await buildWindowsWrapper();
else if (command === "pkg") await buildMacPkg();
else if (command === "update-bundle") await buildUpdateBundle();
else {
  console.error("用法：node scripts/school-distribution.mjs <wrapper|pkg|update-bundle> ...");
  process.exit(1);
}
