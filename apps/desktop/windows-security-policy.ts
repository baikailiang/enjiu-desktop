import koffi from "koffi";
import { normaliseSecurityRules, type ManagedSecurityRules } from "../../packages/agent-engine/security-policy";

export function parseManagedSecurityRules(text: string): ManagedSecurityRules {
  const raw = JSON.parse(text);
  if (!raw || !Number.isSafeInteger(raw.version) || raw.version < 1)
    throw Error("设备安全策略版本无效");
  return { ...normaliseSecurityRules(raw), version: raw.version, managed: true };
}

export function loadManagedSecurityRules(): ManagedSecurityRules | undefined {
  if (process.platform !== "win32") return;
  const machine = -2147483646; // Sign-extended HKEY_LOCAL_MACHINE predefined handle.
  const stringIn64BitView = 0x00000002 | 0x00010000;
  try {
    const registry = koffi.load("advapi32.dll");
    const read = registry.func("int32 __stdcall RegGetValueW(intptr_t, str16, str16, uint32, void *, void *, void *)");
    const size = Buffer.alloc(4);
    const query = (data: Buffer | null) => read(machine, "SOFTWARE\\Policies\\Enjiu\\Desktop", "SecurityRules",
      stringIn64BitView, null, data, size);
    const status = query(null);
    if (status === 2 || status === 3) return;
    const bytes = size.readUInt32LE();
    if (status !== 0 || bytes < 2 || bytes > 512 * 1024) throw Error("托管策略读取失败");
    const data = Buffer.alloc(bytes);
    if (query(data) !== 0) throw Error("托管策略读取失败");
    return parseManagedSecurityRules(data.toString("utf16le", 0, size.readUInt32LE()).replace(/\0+$/, ""));
  } catch {
    return {
      version: 0, managed: true, disableFullAccess: true, protectedDirectories: [], blockedSites: [], blockedTools: [],
      configurationError: "无法读取设备安全策略，请联系设备管理员",
    };
  }
}
