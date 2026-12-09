import { execFile } from "node:child_process";
import { containWindowsProcessTree } from "./windows-job";
import { withRestrictedPowerShell } from "./windows-appcontainer";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { constants } from "node:fs";
import { copyFile, link, open, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { ApprovalMode } from "../contracts";
import type { FileOverwrite } from "./file-protection";
import type { SecurityOperation } from "./security-policy";

const maxTextBytes = 192 * 1024;

type Access = {
  mode: ApprovalMode;
  root: string;
  protectedRoots: readonly string[];
  readGrants?: readonly string[];
  signal: AbortSignal;
  confirm?: (message: string) => Promise<void>;
  review?: (operation: SecurityOperation) => Promise<void>;
  requiresApproval?: (operation: SecurityOperation) => boolean;
  visible?: (path: string) => boolean;
  ruleVersion?: () => number;
  trashFile?: (path: string) => Promise<void>;
  trackDelete?: (path: string) => { approval?: string; completed: () => void; release: () => void };
  overwrite?: (path: string, requiresApproval: boolean, action?: "overwrite" | "delete") => FileOverwrite;
};

async function review(access: Access, operation: SecurityOperation) {
  if (access.review) return access.review(operation);
  if (operation.defaultDecision === "block") throw Error(operation.reason);
  if (operation.defaultDecision === "ask") {
    if (!access.confirm) throw Error("操作缺少审批通道");
    await access.confirm(operation.message ?? operation.reason);
  }
}

function inside(root: string, path: string) {
  const part = relative(root, path);
  return part === "" || (!isAbsolute(part) && part.split(/[\\/]/, 1)[0] !== "..");
}

async function directory(path: string, visible?: Access["visible"]) {
  return (await readdir(path, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() || entry.isFile())
    .filter(entry => !visible || visible(join(path, entry.name)))
    .slice(0, 150)
    .map(entry => ({ name: entry.name, type: entry.isDirectory() ? "directory" : "file" }));
}

async function fileTarget(raw: string, root: string) {
  if (!raw || raw.length > 1024 || /[\x00-\x1f]/.test(raw) ||
      (process.platform === "win32" && (/^[\\/]{2}/.test(raw) || /^[a-z]:(?![\\/])/i.test(raw) ||
        raw.replace(/^[a-z]:/i, "").split(/[\\/]/).some(part =>
          /[:*?"<>|]/.test(part) || (/\.$| $/.test(part) && part !== "." && part !== "..") ||
          /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part)))))
    throw Error("文件路径无效");
  const path = resolve(root, raw);
  const parent = await realpath(dirname(path));
  const canonical = join(parent, basename(path));
  const info = await lstat(canonical, { bigint: true }).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (info?.isSymbolicLink() || (info && !info.isFile() && !info.isDirectory()))
    throw Error("请选择实际的文件或目录");
  return { path: canonical, info };
}

function identity(target: Awaited<ReturnType<typeof fileTarget>>) {
  const info = target.info;
  return info ? [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/") : "";
}

async function replaceExisting(path: string, data: string | Buffer, check: () => Promise<void>,
  signal: AbortSignal, record?: FileOverwrite) {
  const write = async () => {
    const temporary = join(dirname(path), ".steplume-" + randomUUID() + ".tmp");
    try {
      await writeFile(temporary, data, { flag: "wx", signal });
      await record?.prepare(data, check, signal);
      await check();
      signal.throwIfAborted();
      await rename(temporary, path);
      record?.complete();
    } finally {
      await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
  };
  if (record) await record.mutate(write);
  else await write();
}

export async function taskFile(args: Record<string, unknown>, access: Access, command?: string) {
  const { action, path, content } = args;
  if (args.paths !== undefined) {
    if (action !== "delete" || path !== undefined || command) throw Error("批量删除须使用 delete 和 paths");
    return deleteBatch(args.paths, access);
  }
  if (typeof path !== "string" || !["list", "read", "write", "delete"].includes(String(action)))
    throw Error("文件操作参数无效");
  const root = await realpath(access.root);
  const target = await fileTarget(path, root);
  if (action === "write" && /\.docx?$/i.test(target.path))
    throw Error("Word 文件请使用 create_word_report 生成，文件工具只能写入 UTF-8 文本");
  const existing = Boolean(target.info);
  const label = action === "list" ? "列出目录" : action === "read" ? "读取文件"
    : action === "delete" ? "删除文件" : existing ? "覆盖文件" : "创建文件";
  if (action === "write" && (typeof content !== "string" || Buffer.byteLength(content) > maxTextBytes))
    throw Error("文件内容须为 192 KiB 以内的 UTF-8 文本");
  if (action !== "write" && !existing) throw Error("文件或目录不存在");
  if (action === "list" && !target.info?.isDirectory()) throw Error("目标不是目录");
  if (action !== "list" && target.info && !target.info.isFile()) throw Error("目标不是普通文件");

  const protectedPath = access.protectedRoots.some(privateRoot => inside(privateRoot, target.path) ||
    (action === "list" && inside(target.path, privateRoot)));
  const writing = action === "write" || action === "delete";
  const granted = action === "read" && access.readGrants?.some(file => relative(file, target.path) === "");
  const destructive = action === "delete" || (action === "write" && existing);
  const version = access.ruleVersion?.();
  const needsApproval = access.mode !== "full" && (destructive || Boolean(command && access.mode === "always") ||
    (!inside(root, target.path) && !granted));
  const operation: SecurityOperation = {
    tool: command ? "task_command" : "task_file",
    restrictedCommand: command?.split(/\s+/, 1)[0],
    target: target.path,
    defaultDecision: protectedPath && (access.mode !== "full" || writing) ? "block" : needsApproval ? "ask" : "allow",
    reason: protectedPath && (access.mode !== "full" || writing) ? "此路径属于应用数据或包含应用数据"
      : destructive ? "修改现有文件前核对目标" : needsApproval ? "操作需要确认"
      : granted ? "本轮已选文件的读取权限" : access.mode === "full" ? "本轮完全访问已授权" : "工作区内低风险操作",
    files: [{ path: target.path, action: action === "delete" ? "delete"
      : action === "write" ? (existing ? "overwrite" : "create") : "read" }],
    sessionKey: action === "read" && !inside(root, target.path) && needsApproval ? "read:" + target.path : undefined,
    message: label + "？\n\n路径：" + target.path + (command ? "\n命令：" + command : "") +
      (action === "write" && typeof content === "string" ? "\n写入字节数：" + Buffer.byteLength(content) : ""),
  };
  const check = async () => {
    if (access.ruleVersion?.() !== version) throw Error("安全规则已变化，请重新执行并核对");
    const latest = await fileTarget(path, root);
    if (target.path !== latest.path || identity(target) !== identity(latest))
      throw Error("目标已变化，请重新核对");
  };
  if (destructive && operation.defaultDecision !== "block") {
    const deletion = action === "delete" ? access.trackDelete?.(target.path) : undefined;
    if (deletion?.approval) {
      operation.defaultDecision = "ask";
      operation.reason = "本轮累计删除达到审批阈值";
      operation.message += "\n\n" + deletion.approval;
    }
    const requiresApproval = access.requiresApproval?.(operation) ?? needsApproval;
    const record = access.overwrite?.(target.path, requiresApproval, action === "delete" ? "delete" : "overwrite");
    if (record)
      operation.message += "\n安全规则：" + label + "前需要确认。确认后先备份原版，可在安全中心恢复。";
    try {
      await review(access, operation);
      record?.approved();
      if (action === "delete") {
        const remove = async () => {
          await record?.prepare(null, check, access.signal);
          await check();
          access.signal.throwIfAborted();
          if (access.trashFile) {
            try {
              await access.trashFile(target.path);
            } catch (error) {
              const removed = await lstat(target.path).then(() => false, failure => failure.code === "ENOENT");
              if (removed) {
                record?.complete();
                deletion?.completed();
              }
              throw error;
            }
          } else await unlink(target.path);
          record?.complete();
          deletion?.completed();
        };
        if (record) await record.mutate(remove);
        else await remove();
      } else await replaceExisting(target.path, content as string, check, access.signal, record);
      return "已" + label + " " + target.path;
    } catch (error) {
      await record?.failed();
      throw error;
    } finally {
      deletion?.release();
    }
  }

  await review(access, operation);
  if (access.ruleVersion?.() !== version) throw Error("安全规则已变化，请重新执行并核对");
  if (needsApproval || writing) await check();
  access.signal.throwIfAborted();
  if (action === "list") return JSON.stringify(await directory(target.path, access.visible));
  if (action === "read") {
    const file = await open(target.path, "r");
    try {
      const info = await file.stat({ bigint: true });
      if (!info.isFile() || info.dev !== target.info?.dev || info.ino !== target.info?.ino)
        throw Error("目标已变化，请重新核对");
      const buffer = Buffer.alloc(maxTextBytes + 1);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead > maxTextBytes) throw Error("文件超过 192 KiB，请通过资料工具或终端读取");
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead));
    } finally {
      await file.close();
    }
  }
  await writeFile(target.path, content as string, { flag: "wx" });
  return "已" + label + " " + target.path;
}

async function deleteBatch(raw: unknown, access: Access) {
  if (typeof raw !== "string" || raw.length > 16_000) throw Error("批量删除须提供文件路径数组");
  let paths: unknown;
  try { paths = JSON.parse(raw); } catch { throw Error("批量删除路径不是有效的 JSON 数组"); }
  if (!Array.isArray(paths) || paths.length < 2 || paths.length > 100 || paths.some(path => typeof path !== "string"))
    throw Error("每批须选择 2 至 100 个工作区文件");
  const root = await realpath(access.root);
  const targets = await Promise.all(paths.map(path => fileTarget(path, root)));
  const version = access.ruleVersion?.();
  if (targets.some(target => !target.info?.isFile() || !inside(root, target.path) ||
      access.protectedRoots.some(folder => inside(folder, target.path))))
    throw Error("批量删除仅支持工作区内已存在的普通文件");
  const names = targets.map(target => target.path);
  if (new Set(names.map(path => process.platform === "win32" ? path.toLowerCase() : path)).size !== names.length)
    throw Error("批量删除清单包含重复文件");
  if (names.join("\n").length > 16_000) throw Error("批量删除清单过长，请缩小范围");
  await review(access, {
    tool: "task_file", target: "批量删除 " + names.length + " 个文件 · " + root, defaultDecision: "ask",
    reason: "批量删除须预览并确认全部文件",
    files: names.map(path => ({ path, action: "delete" })),
    message: "删除以下 " + names.length + " 个文件？\n\n" + names.join("\n") + "\n\n删除前会备份原版。",
  });
  const deleted: string[] = [];
  try {
    for (const target of targets) {
      await taskFile({ action: "delete", path: target.path }, { ...access, requiresApproval: () => true,
        review: async operation => {
          if (operation.defaultDecision === "block") throw Error(operation.reason);
          const current = await fileTarget(target.path, root);
          if (access.ruleVersion?.() !== version || relative(target.path, current.path) ||
              identity(target) !== identity(current)) throw Error("规则或文件已变化，请重新核对");
        } });
      deleted.push(target.path);
    }
  } catch (error) {
    if (!deleted.length) throw error;
    throw Error("已删除 " + deleted.length + " 个，其余未执行：" + (error instanceof Error ? error.message : String(error)));
  }
  return JSON.stringify({ deleted });
}

function commandEnvironment() {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ["SystemRoot", "WINDIR", "PATH", "PATHEXT", "COMSPEC", "TEMP", "TMP",
    "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemDrive", "HOMEDRIVE", "HOMEPATH", "ProgramFiles", "ProgramData"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

function runPowerShell(command: string, root: string, signal: AbortSignal) {
  if (process.platform !== "win32") throw Error("当前系统尚未提供任务 PowerShell");
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const exe = join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const wrapper = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " +
    "$ProgressPreference = 'SilentlyContinue'; " +
    "$command = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())); " +
    "& ([ScriptBlock]::Create($command)); $succeeded = $?; " +
    "if ($LASTEXITCODE -is [int]) { exit $LASTEXITCODE }; if (!$succeeded) { exit 1 }";
  const encoded = Buffer.from(wrapper, "utf16le").toString("base64");
  // Pass user command text only after the child is in the job. Its stdin uses ASCII.
  const instruction = Buffer.from(command, "utf8").toString("base64");
  return new Promise<string>((resolveResult, reject) => {
    let closeTree: (() => void) | undefined;
    let failure: unknown;
    const stop = () => closeTree?.();
    const child = execFile(exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      { cwd: root, env: commandEnvironment(), windowsHide: true, maxBuffer: maxTextBytes, encoding: "utf8" },
      (error, stdout, stderr) => {
        stop();
        signal.removeEventListener("abort", stop);
        clearTimeout(timer);
        if (signal.aborted) return reject(signal.reason);
        if (failure) return reject(failure);
        if (error && typeof error.code !== "number") return reject(Error("PowerShell 执行失败：" + (error.code ?? "无法启动")));
        resolveResult(JSON.stringify({ exitCode: error?.code ?? 0, stdout, stderr }));
      });
    const timer = setTimeout(() => { failure = Error("PowerShell 执行超时"); stop(); }, 60_000);
    try {
      if (!child.pid || !child.stdin) throw Error("无法启动 PowerShell");
      closeTree = containWindowsProcessTree(child.pid);
      signal.addEventListener("abort", stop, { once: true });
      signal.throwIfAborted();
      child.once("exit", stop);
      child.stdin.on("error", () => { failure = Error("无法向 PowerShell 发送命令"); stop(); });
      child.stdin.end(instruction);
    } catch (error) {
      failure = error;
      child.kill();
      stop();
    }
  });
}

function commandFiles(raw: unknown) {
  if (raw === undefined) return [];
  if (typeof raw !== "string") throw Error("终端文件清单须是 JSON 字符串数组");
  let files: unknown;
  try { files = JSON.parse(raw); }
  catch { throw Error("终端文件清单须是 JSON 字符串数组"); }
  if (!Array.isArray(files) || files.length > 64 || !files.every((item): item is string =>
    typeof item === "string" && item.length > 0 && item.length <= 260 && !isAbsolute(item) &&
    !item.split(/[\\/]/).some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".steplume-tmp") &&
    !item.includes(":")))
    throw Error("终端文件清单最多包含 64 个工作区相对文件路径");
  return [...new Map(files.map(file => [file.replaceAll("\\", "/").toLowerCase(), file])).values()];
}

const maxTransfer = 32 * 1024 * 1024;

async function readCommandFile(target: Awaited<ReturnType<typeof fileTarget>>, bytesLeft: number) {
  const handle = await open(target.path, "r");
  try {
    const latest = await handle.stat({ bigint: true });
    if (!latest.isFile() || identity({ path: target.path, info: latest }) !== identity(target))
      throw Error("终端文件在执行期间发生变化");
    if (latest.size > BigInt(bytesLeft)) throw Error("终端文件传输总量超过 32 MiB");
    const buffer = Buffer.alloc(Number(latest.size));
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) throw Error("终端文件在执行期间发生变化");
      offset += bytesRead;
    }
    if (identity({ path: target.path, info: await handle.stat({ bigint: true }) }) !== identity(target))
      throw Error("终端文件在执行期间发生变化");
    return buffer;
  } finally { await handle.close(); }
}

async function runRestrictedCommand(command: string, access: Access, inputs: string[], outputs: string[]) {
  if (process.platform !== "win32") throw Error("当前系统不提供受限 PowerShell");
  const root = await realpath(access.root);
  const inspect = async (path: string) => {
    const target = await fileTarget(path, root);
    if (relative(resolve(root, path), target.path) || !inside(root, target.path) ||
      access.protectedRoots.some(dir => inside(dir, target.path)) ||
      (target.info && (!target.info.isFile() || target.info.nlink !== 1n)))
      throw Error("终端文件必须位于工作区，并且是普通文件");
    return { ...target, name: path };
  };
  const sources = await Promise.all(inputs.map(inspect));
  if (sources.some(source => !source.info)) throw Error("终端输入文件不存在");
  const destinations = await Promise.all(outputs.map(inspect));
  const records = new Map<string, FileOverwrite>();
  const version = access.ruleVersion?.();
  let hostData: string | undefined;
  const recheck = async (target: Awaited<ReturnType<typeof inspect>>) => {
    if (access.ruleVersion?.() !== version) throw Error("安全规则已变化，请重新执行并核对");
    const check = await inspect(target.name);
    if (relative(target.path, check.path) || identity(check) !== identity(target))
      throw Error("工作区文件已变化，请重新核对后执行：" + target.name);
  };
  try {
    for (const destination of destinations) {
      if (!destination.info) continue;
      const record = access.overwrite?.(destination.path, true);
      if (record) records.set(destination.path, record);
    }
    const message = "在受限 PowerShell 中执行？\n\n" + command + "\n工作区：" + root +
      "\n读取副本：" + (inputs.join("、") || "无") +
      "\n执行成功后写回：" + (destinations.map(file => file.name + (file.info ? "（覆盖）" : "（新建）")).join("、") || "无") +
      (records.size ? "\n安全规则：覆盖已有文件前需要确认。写回前先备份原版，可在安全中心恢复。" : "") +
      "\n终端联网已关闭；网页访问另行审批。";
    await review(access, {
      tool: "task_command", complexCommand: true, target: destinations.map(file => file.path).join("、") || root,
      defaultDecision: "ask", reason: records.size ? "受限终端将写回并覆盖已有文件" : "通用终端命令需要确认",
      message, files: [
        ...sources.map(file => ({ path: file.path, action: "read" as const })),
        ...destinations.map(file => ({ path: file.path, action: file.info ? "overwrite" as const : "create" as const })),
      ],
    });
    for (const record of records.values()) record.approved();
    access.signal.throwIfAborted();
    hostData = await mkdtemp(join(tmpdir(), "steplume-task-shell-"));
    return await withRestrictedPowerShell(command, hostData, access.signal, async sandbox => {
      let bytesLeft = maxTransfer;
      for (const output of destinations)
        await mkdir(dirname(join(sandbox, output.name)), { recursive: true });
      for (const target of sources) {
        await recheck(target);
        access.signal.throwIfAborted();
        const buffer = await readCommandFile(target, bytesLeft);
        bytesLeft -= buffer.length;
        const path = join(sandbox, target.name);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, buffer, { flag: "wx" });
      }
    }, async (result, sandbox) => {
      if (result.exitCode !== 0 || !destinations.length) return JSON.stringify(result);

      let bytesLeft = maxTransfer;
      const exported = [];
      for (const destination of destinations) {
        await recheck(destination);
        const source = await fileTarget(destination.name, sandbox);
        if (relative(join(sandbox, destination.name), source.path) ||
          !source.info?.isFile() || source.info.nlink !== 1n)
          throw Error("受限终端没有生成可写回的普通文件：" + destination.name);
        const buffer = await readCommandFile(source, bytesLeft);
        bytesLeft -= buffer.length;
        exported.push({ destination, buffer });
      }

      const saved: string[] = [];
      try {
        for (const { destination, buffer } of exported) {
          access.signal.throwIfAborted();
          if (destination.info) {
            await replaceExisting(destination.path, buffer, () => recheck(destination), access.signal, records.get(destination.path));
            saved.push(destination.name);
            continue;
          }
          const temporary = join(dirname(destination.path), ".steplume-" + randomUUID() + ".tmp");
          try {
            await writeFile(temporary, buffer, { flag: "wx" });
            await recheck(destination);
            access.signal.throwIfAborted();
            try { await link(temporary, destination.path); }
            catch (error) {
              if (!["EPERM", "ENOTSUP", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
              await copyFile(temporary, destination.path, constants.COPYFILE_EXCL);
            }
            saved.push(destination.name);
          } finally { await rm(temporary, { force: true }); }
        }
      } catch (error) {
        if (!saved.length) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw Error(message + "。已写回：" + saved.join("、"), { cause: error });
      }
      return JSON.stringify({ ...result, saved });
    });
  } finally {
    try {
      await Promise.all(Array.from(records.values(), record => record.failed()));
    } finally {
      if (hostData) await rm(hostData, { recursive: true, force: true });
    }
  }
}

export async function taskCommand(raw: unknown, access: Access, files: { inputs?: unknown; outputs?: unknown } = {}) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 8000 || raw.includes("\0"))
    throw Error("命令长度无效");
  const command = raw.trim();
  access.signal.throwIfAborted();
  if (access.mode === "full") {
    await review(access, { tool: "task_command", target: access.root, defaultDecision: "allow",
      reason: "本轮完全访问已授权。直接终端操作仅记录调用，文件写入与联网不受工具级规则管控", fullTerminal: true });
    return runPowerShell(command, access.root, access.signal);
  }

  const inputs = commandFiles(files.inputs);
  const outputs = commandFiles(files.outputs);
  if (inputs.length || outputs.length) return runRestrictedCommand(command, access, inputs, outputs);
  const name = command.toLowerCase();
  if (name === "get-location" || name === "get-date") {
    await review(access, { tool: "task_command", restrictedCommand: name, target: name, defaultDecision: access.mode === "always" ? "ask" : "allow",
      reason: access.mode === "always" ? "终端命令按档位需确认" : "只读取工作区或时间",
      message: "执行命令？\n\n" + command + "\n工作区：" + access.root });
    access.signal.throwIfAborted();
    return name === "get-location" ? access.root : new Date().toISOString();
  }

  // This grammar maps simple cmdlets to checked file operations. The shell never parses it.
  const match = /^(Get-ChildItem|Get-Content|Remove-Item)(?:[ \t]+-LiteralPath[ \t]+(?:'((?:[^'\r\n]|'')*)'|"([^"\x24\x60\r\n]+)"|([^\s\x24\x60;|&"']+)))?$/i.exec(command);
  const paths = match && (match[2]?.replaceAll("''", "'") ?? match[3] ?? match[4]);
  if (match?.[1].toLowerCase() === "get-childitem")
    return taskFile({ action: "list", path: paths ?? "." }, access, command);
  if (match && paths !== null && paths !== undefined) {
    const action = match[1].toLowerCase() === "get-content" ? "read" : "delete";
    return taskFile({ action, path: paths }, access, command);
  }
  return runRestrictedCommand(command, access, inputs, outputs);
}

const privateIPv4 = new BlockList();
for (const [subnet, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) privateIPv4.addSubnet(subnet, bits);
const publicIPv6 = new BlockList();
publicIPv6.addSubnet("2000::", 3, "ipv6");
const reservedIPv6 = new BlockList();
reservedIPv6.addSubnet("2001::", 32, "ipv6");
reservedIPv6.addSubnet("2001:db8::", 32, "ipv6");
reservedIPv6.addSubnet("2002::", 16, "ipv6");

const maxPageBytes = 2 * 1024 * 1024;

export async function approvedPublicPage(url: URL, signal: AbortSignal, beforeRequest?: () => Promise<void>): Promise<Response | undefined> {
  if (url.protocol !== "https:" || url.port || isIP(url.hostname) || !url.hostname.includes(".") ||
      /(?:^|\.)(?:local|localhost|internal|home\.arpa)\.?$/i.test(url.hostname)) return;
  const addresses = await lookup(url.hostname, { all: true }).catch(() => []);
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(({ address, family }) => family === 4
    ? privateIPv4.check(address)
    : !publicIPv6.check(address, "ipv6") || reservedIPv6.check(address, "ipv6"))) return;

  await beforeRequest?.();
  // Use the address that was checked above, while preserving the original TLS server name.
  const { address, family } = addresses[0];
  return new Promise((resolveResult, reject) => {
    const req = request(url, {
      signal, family, agent: false,
      lookup: (_hostname, _options, callback) => callback(null, address, family),
      headers: { "user-agent": "SteplumeDesktop/0.2 (read-only material reader)" },
    }, incoming => {
      const status = incoming.statusCode;
      if (!status || status < 200 || status > 599) {
        incoming.destroy();
        return reject(Error("网页返回了无效状态"));
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      if (status >= 300 || [204, 205].includes(status)) {
        incoming.destroy();
        return resolveResult(new Response(null, { status, headers }));
      }
      let length = 0;
      const chunks: Buffer[] = [];
      incoming.on("error", reject);
      incoming.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > maxPageBytes) incoming.destroy(Error("网页内容超过 2 MiB"));
        else chunks.push(chunk);
      });
      incoming.on("end", () => resolveResult(new Response(Uint8Array.from(Buffer.concat(chunks)), { status, headers })));
    });
    req.on("error", reject);
    req.end();
  });
}

export async function readPageText(response: Response) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > maxPageBytes) {
        await reader.cancel().catch(() => {});
        throw Error("网页内容超过 2 MiB，请提供更具体的页面");
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}
