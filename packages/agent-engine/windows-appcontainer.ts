import koffi from "koffi";
import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { containWindowsProcessTree } from "./windows-job";

function native() {
  const kernel = koffi.load("kernel32.dll");
  const security = koffi.load("advapi32.dll");
  const userenv = koffi.load("userenv.dll");
  const handle = koffi.pointer("void");
  const startup = koffi.struct({
    cb: "uint32", reserved: handle, desktop: handle, title: handle,
    x: "uint32", y: "uint32", width: "uint32", height: "uint32",
    charX: "uint32", charY: "uint32", fill: "uint32", flags: "uint32",
    showWindow: "uint16", reservedBytes: "uint16", reservedBuffer: handle,
    stdin: handle, stdout: handle, stderr: handle,
  });
  const startupEx = koffi.struct({ startup, attributes: handle });
  const processInfo = koffi.struct({
    process: handle, thread: handle, processId: "uint32", threadId: "uint32",
  });
  const capabilities = koffi.struct({
    sid: handle, entries: handle, count: "uint32", reserved: "uint32",
  });
  const getError = kernel.func("uint32 __stdcall GetLastError()");
  const check = (ok: unknown, context: string) => {
    if (!ok) throw Error(context + "（Windows " + getError() + "）");
  };
  return {
    handle, startupEx, capabilities, check,
    createProfile: userenv.func("int __stdcall CreateAppContainerProfile(str16, str16, str16, void *, uint32, _Out_ void **)"),
    deleteProfile: userenv.func("int __stdcall DeleteAppContainerProfile(str16)"),
    folder: userenv.func("int __stdcall GetAppContainerFolderPath(str16, _Out_ void **)"),
    formatSid: security.func("int __stdcall ConvertSidToStringSidW(void *, _Out_ void **)"),
    freeSid: security.func("void * __stdcall FreeSid(void *)"),
    openToken: security.func("int __stdcall OpenProcessToken(void *, uint32, _Out_ void **)"),
    tokenInfo: security.func("int __stdcall GetTokenInformation(void *, int, void *, uint32, _Out_ uint32 *)"),
    free: kernel.func("void * __stdcall LocalFree(void *)"),
    initAttributes: kernel.func("int __stdcall InitializeProcThreadAttributeList(void *, uint32, uint32, _Inout_ size_t *)"),
    update: kernel.func("int __stdcall UpdateProcThreadAttribute(void *, uint32, size_t, void *, size_t, void *, void *)"),
    deleteAttributes: kernel.func("void __stdcall DeleteProcThreadAttributeList(void *)"),
    openHandle: kernel.func("void * __stdcall CreateFileW(str16, uint32, uint32, void *, uint32, uint32, void *)"),
    inherit: kernel.func("int __stdcall SetHandleInformation(void *, uint32, uint32)"),
    create: kernel.func("CreateProcessW", "int", [
      "str16", "void *", "void *", "void *", "int", "uint32", "void *", "str16",
      koffi.pointer(startupEx), koffi.out(koffi.pointer(processInfo)),
    ]),
    close: kernel.func("int __stdcall CloseHandle(void *)"),
    terminate: kernel.func("int __stdcall TerminateProcess(void *, uint32)"),
    resume: kernel.func("uint32 __stdcall ResumeThread(void *)"),
    wait: kernel.func("uint32 __stdcall WaitForSingleObject(void *, uint32)"),
    exitCode: kernel.func("int __stdcall GetExitCodeProcess(void *, _Out_ uint32 *)"),
  };
}

let api: ReturnType<typeof native> | undefined;
type Native = ReturnType<typeof native>;

function wideString(pointer: unknown) {
  let value = "";
  for (let offset = 0; offset < 65536; offset += 2) {
    const unit = koffi.decode(pointer, offset, "uint16");
    if (!unit) return value;
    value += String.fromCharCode(unit);
  }
  throw Error("无效的 Windows 沙箱路径");
}

function containerFolder(win: Native, sid: unknown) {
  const sidText = [null];
  win.check(win.formatSid(sid, sidText), "无法读取 PowerShell 沙箱标识");
  try {
    const folder = [null];
    const code = win.folder(wideString(sidText[0]), folder);
    if (code !== 0) throw Error("无法定位 PowerShell 沙箱目录（Windows " + (code >>> 0) + "）");
    try { return wideString(folder[0]); }
    finally { win.free(folder[0]); }
  } finally { win.free(sidText[0]); }
}

const maxOutput = 192 * 1024;
const handleListAttribute = 0x20002;
const appContainerAttribute = 0x20009;
const launchSuspended = 0x00000004;
const unicodeEnvironment = 0x00000400;
const extendedStartup = 0x00080000;
const noConsoleWindow = 0x08000000;
const tokenIsAppContainer = 29;
const waitTimeout = 258;

function checkedFile(win: Native, path: string, permissions: number, disposition: number) {
  // CreateFileW signals failure with INVALID_HANDLE_VALUE, unlike the other handle APIs.
  const file = win.openHandle(path, permissions, 7, null, disposition, 0x80, null);
  win.check(file && koffi.address(file) !== 0xffffffffffffffffn, "无法打开沙箱进程输入输出");
  try {
    win.check(win.inherit(file, 1, 1), "无法配置沙箱进程输入输出");
    return file;
  } catch (error) {
    win.close(file);
    throw error;
  }
}

function requireAppContainer(win: Native, process: unknown) {
  const token = [null];
  win.check(win.openToken(process, 8, token), "无法检查 PowerShell 沙箱进程");
  try {
    const enabled = Buffer.alloc(4);
    win.check(win.tokenInfo(token[0], tokenIsAppContainer, enabled, enabled.length, [0]), "无法核验 PowerShell 沙箱");
    if (enabled.readUInt32LE() !== 1) throw Error("受限 PowerShell 未获得 AppContainer，操作已终止");
  } finally { win.close(token[0]); }
}

async function run(win: Native, sid: unknown, command: string, directory: string, data: string, signal: AbortSignal, timeoutMs: number) {
  const system = process.env.SystemRoot ?? "C:\Windows";
  const powershell = join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const stdoutPath = join(data, "stdout");
  const stderrPath = join(data, "stderr");
  const temp = join(directory, ".steplume-tmp");
  await mkdir(temp, { recursive: true });
  signal.throwIfAborted();
  const handles: unknown[] = [];
  const size = [0];
  win.initAttributes(null, 2, 0, size);
  const attributes = Buffer.alloc(Number(size[0]));
  win.check(win.initAttributes(attributes, 2, 0, size), "无法配置 Windows 沙箱启动属性");
  const contained = Buffer.alloc(koffi.sizeof(win.capabilities));
  koffi.encode(contained, win.capabilities, { sid, entries: null, count: 0, reserved: 0 });
  const info = {} as { process: unknown; thread: unknown; processId: number };
  let stop: (() => void) | undefined;
  try {
    const stdin = checkedFile(win, "NUL", 0x80000000, 3);
    handles.push(stdin);
    const stdout = checkedFile(win, stdoutPath, 0x40000000, 2);
    handles.push(stdout);
    const stderr = checkedFile(win, stderrPath, 0x40000000, 2);
    handles.push(stderr);
    const stdio = Buffer.alloc(koffi.sizeof(win.handle) * handles.length);
    for (const [index, handle] of handles.entries()) koffi.encode(stdio, index * koffi.sizeof(win.handle), win.handle, handle);
    win.check(win.update(attributes, 0, appContainerAttribute, contained, contained.length, null, null), "无法启用 AppContainer");
    win.check(win.update(attributes, 0, handleListAttribute, stdio, stdio.length, null, null), "无法设置沙箱进程的句柄范围");

    const script = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " +
      "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; " +
      "$workspace = '" + directory.replaceAll("'", "''") + "'; " +
      "New-PSDrive -Name Workspace -PSProvider FileSystem -Root $workspace | Out-Null; " +
      "Set-Location Workspace:\\; [Environment]::CurrentDirectory = $workspace; & { " + command +
      "\n}; $success = $?; if ($LASTEXITCODE -is [int]) { exit $LASTEXITCODE }; if (!$success) { exit 1 }";
    const commandLine = Buffer.from('"' + powershell +
      '" -NoLogo -NoProfile -NonInteractive -EncodedCommand ' +
      Buffer.from(script, "utf16le").toString("base64") + "\0", "utf16le");
    const environment = Buffer.from([
      "APPDATA=" + directory, "LOCALAPPDATA=" + directory,
      "PATH=" + join(system, "System32") + ";" + join(system, "System32", "WindowsPowerShell", "v1.0"),
      "SystemDrive=" + system.slice(0, 2), "SystemRoot=" + system,
      "TEMP=" + temp, "TMP=" + temp, "USERPROFILE=" + directory,
      "WINDIR=" + system, "", "",
    ].join("\0"), "utf16le");
    const flags = launchSuspended | unicodeEnvironment | extendedStartup | noConsoleWindow;
    win.check(win.create(powershell, commandLine, null, null, 1, flags, environment, directory, {
      startup: { cb: koffi.sizeof(win.startupEx), flags: 0x100, stdin, stdout, stderr },
      attributes,
    }, info), "无法启动受限 PowerShell");
    requireAppContainer(win, info.process);
    stop = containWindowsProcessTree(info.processId);
    win.check(win.resume(info.thread) !== 0xffffffff, "无法启动受限 PowerShell 线程");

    const deadline = Date.now() + timeoutMs;
    const checkOutput = async () => {
      if ((await stat(stdoutPath)).size + (await stat(stderrPath)).size > maxOutput)
        throw Error("受限 PowerShell 输出超过 192 KiB");
    };
    let processState = win.wait(info.process, 0);
    while (processState === waitTimeout) {
      signal.throwIfAborted();
      if (Date.now() >= deadline) throw Error("受限 PowerShell 执行超时");
      await checkOutput();
      await delay(75, undefined, { signal });
      processState = win.wait(info.process, 0);
    }
    win.check(processState === 0, "无法等待受限 PowerShell 结束");
    const exit = [0];
    win.check(win.exitCode(info.process, exit), "无法读取受限 PowerShell 结果");
    stop();
    await checkOutput();
    const [stdoutText, stderrText] = await Promise.all([readFile(stdoutPath), readFile(stderrPath)]);
    if (stdoutText.length + stderrText.length > maxOutput) throw Error("受限 PowerShell 输出超过 192 KiB");
    return { exitCode: exit[0], stdout: stdoutText.toString("utf8"), stderr: stderrText.toString("utf8") };
  } finally {
    if (stop) stop();
    else if (info.process) win.terminate(info.process, 1);
    if (info.process) {
      win.wait(info.process, 1000);
      win.close(info.process);
    }
    if (info.thread) win.close(info.thread);
    for (const handle of handles) win.close(handle);
    win.deleteAttributes(attributes);
  }
}

export async function withRestrictedPowerShell<T>(
  command: string,
  hostData: string,
  signal: AbortSignal,
  prepare: (directory: string) => Promise<void>,
  finish: (result: Awaited<ReturnType<typeof run>>, directory: string) => Promise<T>,
  timeoutMs = 65_000,
) {
  if (process.platform !== "win32") throw Error("当前系统不提供 Windows AppContainer");
  const win = api ??= native();
  const name = "Steplume.Task." + randomUUID();
  const sid = [null];
  const code = win.createProfile(name, "Steplume 任务终端", "Steplume 受限 PowerShell", null, 0, sid);
  if (code !== 0) throw Error("无法创建 Windows 任务沙箱（Windows " + (code >>> 0) + "）");
  try {
    const directory = join(containerFolder(win, sid[0]), "workspace");
    await mkdir(directory, { recursive: true });
    await access(directory);
    await prepare(directory);
    const result = await run(win, sid[0], command, directory, hostData, signal, timeoutMs);
    signal.throwIfAborted();
    return await finish(result, directory);
  } finally {
    win.freeSid(sid[0]);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (win.deleteProfile(name) === 0) break;
      if (attempt < 2) await delay(40);
    }
  }
}
