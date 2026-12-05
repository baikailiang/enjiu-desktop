import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";

const text = (value, max = 2000) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const fail = (message) => {
  console.error("\n正式发布校验失败：" + message);
  process.exit(1);
};
const config = JSON.parse(await readFile("update.config.json", "utf8"));
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const brand = JSON.parse(await readFile("brand.config.json", "utf8"));
const outDir = text(process.env.STEPLUME_OUTPUT_DIR, 200) || "release";
const channel =
  text(process.env.STEPLUME_UPDATE_CHANNEL, 32) ||
  text(config.channel, 32) ||
  "latest";
const url = text(process.env.STEPLUME_UPDATE_URL) || text(config.url);
const requireSignature = config.requireSignature !== false;
const publisherRows = process.env.STEPLUME_UPDATE_PUBLISHER
  ? [process.env.STEPLUME_UPDATE_PUBLISHER]
  : Array.isArray(config.publisher)
    ? config.publisher
    : [config.publisher];
const publisher = publisherRows
  .map((value) => text(value, 300))
  .filter(Boolean);
const installer = resolve(outDir, brand.installerName);
if (!existsSync(installer))
  fail("找不到安装包 " + installer + "，请先运行 npm run dist:win");
if (!url)
  fail("未配置更新源。请在 update.config.json 填写正式 HTTPS 更新根地址。");
if (requireSignature && !publisher.length)
  fail(
    "未配置签名发布者。请在 update.config.json 填写固定 publisher，或设置 STEPLUME_UPDATE_PUBLISHER。",
  );

const signature = await new Promise((resolveRun) => {
  execFile(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$s=Get-AuthenticodeSignature -LiteralPath $env:STEPLUME_SIGN_FILE;" +
        "[pscustomobject]@{Status=[string]$s.Status;" +
        "Subject=[string]$s.SignerCertificate.Subject}|ConvertTo-Json -Compress",
    ],
    {
      windowsHide: true,
      timeout: 20000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, STEPLUME_SIGN_FILE: installer },
    },
    (error, stdout) =>
      resolveRun(error ? { status: "ERROR" } : JSON.parse(stdout.trim() || "{}")),
  );
});
const signed = String(signature.Status).toLowerCase() === "valid";
if (requireSignature && !signed)
  fail(
    "安装包签名无效（" +
      (signature.Status || "未签名") +
      "）。请设置 CSC_LINK 和 CSC_KEY_PASSWORD 后重新打包。",
  );
if (requireSignature && signed) {
  const subject = String(signature.Subject || "").toLowerCase();
  const missing = publisher.filter(
    (name) => !subject.includes(name.toLowerCase()),
  );
  if (missing.length)
    fail(
      "签名发布者不匹配，缺少：" +
        missing.join("、") +
        "。当前证书：" +
        (signature.Subject || "未知"),
    );
}
if (!requireSignature)
  console.log(
    "安装包签名：按配置跳过（" +
      (signed ? signature.Subject : "未签名内部试用") +
      "）",
  );
else console.log("安装包签名：通过（" + signature.Subject + "）");

const sha256 = createHash("sha256");
for await (const chunk of createReadStream(installer)) sha256.update(chunk);
const digest = sha256.digest("hex");
const hashFile = installer + ".sha256";
if (!existsSync(hashFile) || (await readFile(hashFile, "utf8")).trim().toLowerCase() !== digest)
  fail("安装包 SHA-256 文件缺失或与文件不一致");
console.log("安装包 SHA-256：" + digest);

const updateFile = resolve(outDir, channel + ".yml");
if (!existsSync(updateFile))
  fail("缺少更新清单 " + updateFile);
const manifest = await readFile(updateFile, "utf8");
const versionMatch = /^version:\s*(.+)$/m.exec(manifest);
if (!versionMatch || versionMatch[1].trim() !== String(pkg.version))
  fail("更新清单版本与 package.json 不一致");
const fileMatch =
  /-\s+url:\s*(.+)\r?\n\s+sha512:\s*(.+)\r?\n\s+size:\s*(\d+)/.exec(manifest);
if (!fileMatch)
  fail("更新清单格式无法识别");
const manifestUrl = fileMatch[1].trim();
const manifestSha = fileMatch[2].trim();
const manifestSize = Number(fileMatch[3]);
if (decodeURIComponent(manifestUrl) !== brand.installerName)
  fail("更新清单指向的文件名不是 " + brand.installerName + "：" + manifestUrl);
const sha512 = createHash("sha512");
for await (const chunk of createReadStream(installer)) sha512.update(chunk);
const actual512 = sha512.digest("base64");
if (actual512 !== manifestSha) fail("更新清单 SHA-512 与安装包不一致");
if (manifestSize !== (await stat(installer)).size)
  fail("更新清单中的文件大小与安装包不一致");
if (!existsSync(installer + ".blockmap"))
  fail("缺少差分清单 " + installer + ".blockmap");

const appUpdateFile = resolve(outDir, "win-unpacked/resources/app-update.yml");
if (!existsSync(appUpdateFile))
  fail("安装包内缺少 app-update.yml");
const appUpdate = await readFile(appUpdateFile, "utf8");
if (requireSignature)
  for (const name of publisher)
    if (!appUpdate.toLowerCase().includes(name.toLowerCase()))
      fail("安装包内 app-update.yml 缺少发布者 " + name);
if (!appUpdate.includes(url.replace(/\/+$/, "")))
  fail("安装包内 app-update.yml 的更新地址与 update.config.json 不一致");

console.log("更新清单：通过（" + manifestUrl + "）");
console.log("更新地址：" + url.replace(/\/+$/, "") + "/" + channel + ".yml");
console.log("发布顺序：先上传安装包与 .blockmap，再上传 " + channel + ".yml");
console.log("\n版本 " + pkg.version + " 的正式发布校验已通过。");
