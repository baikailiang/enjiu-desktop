/**
 * Windows 剪贴板的文件列表（CF_HDROP）。
 *
 * Chromium 粘贴事件通常会把资源管理器复制的文件放进 `clipboardData.files`，
 * 但部分场景只留下 CF_HDROP。这里只在输入框粘贴且浏览器没有给出文件项时
 * 才读取原生剪贴板，避免干扰普通文本和网址的粘贴。
 */

import koffi from "koffi";

const CF_HDROP = 15;
const maxPaths = 200;

interface Api {
  OpenClipboard: (owner: unknown) => boolean;
  CloseClipboard: () => boolean;
  IsClipboardFormatAvailable: (format: number) => boolean;
  GetClipboardData: (format: number) => unknown;
  DragQueryFileW: (drop: unknown, index: number, buffer: Buffer | null, size: number) => number;
}

let api: Api | undefined;

function clipboardApi(): Api | undefined {
  if (process.platform !== "win32") return undefined;
  if (api) return api;
  try {
    const user32 = koffi.load("user32.dll");
    const shell32 = koffi.load("shell32.dll");
    api = {
      OpenClipboard: user32.func("bool __stdcall OpenClipboard(void *hWnd)"),
      CloseClipboard: user32.func("bool __stdcall CloseClipboard()"),
      IsClipboardFormatAvailable: user32.func("bool __stdcall IsClipboardFormatAvailable(uint32 format)"),
      GetClipboardData: user32.func("void *__stdcall GetClipboardData(uint32 format)"),
      DragQueryFileW: shell32.func(
        "uint32 __stdcall DragQueryFileW(void *hDrop, uint32 iFile, void *lpszFile, uint32 cch)",
      ),
    };
    return api;
  } catch {
    return undefined;
  }
}

function isNull(pointer: unknown) {
  if (pointer === null || pointer === undefined) return true;
  try {
    return koffi.address(pointer as never) === 0n;
  } catch {
    return false;
  }
}

/** 读取当前剪贴板里的文件路径；没有文件或读取失败时返回空数组。 */
export async function clipboardFilePaths(): Promise<string[]> {
  const win = clipboardApi();
  if (!win) return [];
  let opened = false;
  // 剪贴板可能正被其他程序占用，短暂重试几次再放弃
  for (let attempt = 0; attempt < 5 && !opened; attempt += 1) {
    opened = win.OpenClipboard(null);
    if (!opened) await new Promise((resolve) => setTimeout(resolve, 40));
  }
  if (!opened) return [];
  try {
    if (!win.IsClipboardFormatAvailable(CF_HDROP)) return [];
    const drop = win.GetClipboardData(CF_HDROP);
    if (isNull(drop)) return [];
    const count = win.DragQueryFileW(drop, 0xffffffff, null, 0);
    if (!count || count > maxPaths) return [];
    const paths: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const buffer = Buffer.alloc(32_768 * 2);
      const length = win.DragQueryFileW(drop, index, buffer, 32_768);
      if (!length) continue;
      paths.push(buffer.toString("utf16le", 0, length * 2));
    }
    return paths;
  } catch {
    return [];
  } finally {
    win.CloseClipboard();
  }
}
