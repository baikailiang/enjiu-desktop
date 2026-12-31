import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const launcherSource = `using System;
using System.Diagnostics;
using System.Text;

class Program {
  static string Quote(string value) {
    if (value.Length > 0 && value.IndexOfAny(new[] { ' ', '\\t', '"' }) < 0) return value;
    var sb = new StringBuilder("\\"");
    int backslashes = 0;
    foreach (char c in value) {
      if (c == '\\\\') { backslashes++; continue; }
      if (c == '"') {
        sb.Append('\\\\', backslashes * 2 + 1);
        sb.Append('"');
        backslashes = 0;
        continue;
      }
      if (backslashes > 0) { sb.Append('\\\\', backslashes); backslashes = 0; }
      sb.Append(c);
    }
    sb.Append('\\\\', backslashes * 2);
    sb.Append('"');
    return sb.ToString();
  }

  static int Main(string[] args) {
    if (args.Length < 2) return 1;
    try {
      string target = args[0];
      string appPath = args[1];
      var arguments = new StringBuilder(Quote(appPath));
      for (int i = 2; i < args.Length; i++) {
        arguments.Append(' ');
        arguments.Append(Quote(args[i]));
      }
      var info = new ProcessStartInfo();
      info.FileName = target;
      info.Arguments = arguments.ToString();
      info.UseShellExecute = false;
      info.CreateNoWindow = true;
      info.WorkingDirectory = appPath;
      Process.Start(info);
      return 0;
    } catch {
      return 1;
    }
  }
}
`;

export function protocolLauncherPath() {
  if (process.platform !== "win32") return "";
  try {
    const brand = JSON.parse(readFileSync(resolve("brand.config.json"), "utf8"));
    if (!brand?.executableName) return "";
    return resolve("scripts", "tools", "protocol", brand.executableName + ".exe");
  } catch {
    return "";
  }
}

/**
 * Windows 浏览器打开 steplume:// 时会显示协议处理程序的可执行文件身份；
 * 开发环境若直接注册 electron.exe，会显示为 Electron。
 * 这里编译一个极小的品牌启动器，由它转发到 Electron 与当前应用目录。
 */
export function ensureProtocolLauncher() {
  if (process.platform !== "win32") return "";
  let brand;
  try {
    brand = JSON.parse(readFileSync(resolve("brand.config.json"), "utf8"));
  } catch {
    return "";
  }
  if (!brand?.executableName) return "";
  const dir = resolve("scripts", "tools", "protocol");
  const executable = join(dir, brand.executableName + ".exe");
  const marker = join(dir, "launcher.json");
  const expected = JSON.stringify({ productName: brand.productName, executableName: brand.executableName, appName: brand.appName });
  if (existsSync(executable)) {
    try {
      if (readFileSync(marker, "utf8") === expected) return executable;
    } catch {}
  }
  const csc = join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  if (!existsSync(csc)) return existsSync(executable) ? executable : "";
  try {
    mkdirSync(dir, { recursive: true });
    const source = join(dir, "launcher.cs");
    writeFileSync(source, launcherSource, "utf8");
    execFileSync(csc, ["/nologo", "/target:winexe", "/optimize+", "/out:" + executable, source], {
      stdio: "pipe",
      windowsHide: true,
      timeout: 60000,
    });
    const rcedit = resolve("scripts", "tools", "rcedit-x64.exe");
    if (existsSync(rcedit)) {
      const icon = resolve("apps", "desktop", "assets", "brand.ico");
      const args = [
        executable,
        "--set-version-string", "ProductName", brand.productName,
        "--set-version-string", "FileDescription", brand.productName,
        "--set-version-string", "InternalName", brand.executableName,
        "--set-version-string", "OriginalFilename", brand.executableName + ".exe",
        "--set-version-string", "CompanyName", brand.appName,
      ];
      if (existsSync(icon)) args.push("--set-icon", icon);
      execFileSync(rcedit, args, { stdio: "pipe", windowsHide: true, timeout: 60000 });
    }
    writeFileSync(marker, expected);
    rmSync(source, { force: true });
    return executable;
  } catch {
    rmSync(join(dir, "launcher.cs"), { force: true });
    return existsSync(executable) ? executable : "";
  }
}
