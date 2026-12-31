import { createPublicKey, verify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

declare const __STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY__: string;
declare const __STEPLUME_ALLOW_INSECURE_HTTP__: string;

export const SCHOOL_CONFIG_FORMAT = "steplume-school-config-1";
export const DESKTOP_LOGIN_PATH = "/desktop/login";
export const API_PREFIX = "/api/v1";
export const DEFAULT_UPDATE_PATH = "/steplume/updates";

export interface SchoolConfigPayload {
  format: typeof SCHOOL_CONFIG_FORMAT;
  schoolName: string;
  tenantCode: string;
  serviceBaseUrl: string;
  updateUrl: string;
  updateChannel: string;
  configVersion: number;
  issuedAt: string;
}

export interface SignedSchoolConfig {
  payload: SchoolConfigPayload;
  signature: { alg: "Ed25519"; value: string };
}

export interface DerivedSchoolUrls {
  webLoginUrl: string;
  apiBaseUrl: string;
  updateUrl: string;
}

export interface DesktopLoginConfig {
  web: string;
  endpoint: string;
  development: boolean;
  schoolName: string;
  configError?: string;
  tenantCode?: string;
  updateUrl?: string;
  updateChannel?: string;
  configVersion?: number;
  configSource?: "machine" | "cache" | "env" | "legacy";
  payload?: SchoolConfigPayload;
}

export interface LoadedSchoolConfig {
  payload: SchoolConfigPayload;
  envelope: SignedSchoolConfig;
  derived: DerivedSchoolUrls;
  source: "machine" | "cache" | "env";
}

export interface SchoolConfigPaths {
  machine: string;
  cache: string;
}

export interface SchoolConfigOptions {
  paths?: Partial<SchoolConfigPaths>;
}

function canonical(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return "{" + Object.keys(obj).filter((key) => obj[key] !== undefined).sort()
      .map((key) => JSON.stringify(key) + ":" + canonical(obj[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function isLocalHost(hostname: string) {
  return ["127.0.0.1", "localhost", "[::1]"].includes(hostname);
}

/** 测试环境开关：允许内网 IP 使用 http；公网地址仍然强制 HTTPS。 */
function insecureHttpAllowed(): boolean {
  const built = typeof __STEPLUME_ALLOW_INSECURE_HTTP__ === "undefined" ? "" : __STEPLUME_ALLOW_INSECURE_HTTP__.trim();
  const flag = (built || process.env.STEPLUME_ALLOW_INSECURE_HTTP || "").trim().toLowerCase();
  return flag === "1" || flag === "true";
}

function isPrivateHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "");
  return /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || /^127\./.test(host)
    || host === "::1"
    || host.endsWith(".local");
}

export function httpAllowed(hostname: string) {
  return isLocalHost(hostname) || (insecureHttpAllowed() && isPrivateHost(hostname));
}

export function normalizeServiceBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new Error("学校服务根地址格式无效");
  }
  const httpOk = url.protocol === "http:" && httpAllowed(url.hostname);
  if (url.protocol !== "https:" && !httpOk) throw new Error("学校服务根地址必须使用 HTTPS");
  if (url.username || url.password || url.search || url.hash) throw new Error("学校服务根地址不能包含凭据、查询参数或锚点");
  if (url.pathname && url.pathname !== "/") throw new Error("学校服务根地址只填写域名，不包含具体路径");
  return url.origin;
}

export function normalizeUpdateUrl(value: string, serviceBaseUrl: string): string {
  const text = String(value || "").trim();
  if (!text) return `${serviceBaseUrl}${DEFAULT_UPDATE_PATH}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("学校更新地址格式无效");
  }
  const httpOk = url.protocol === "http:" && httpAllowed(url.hostname);
  if (url.protocol !== "https:" && !httpOk) throw new Error("学校更新地址必须使用 HTTPS");
  if (url.username || url.password || url.search || url.hash) throw new Error("学校更新地址不能包含凭据、查询参数或锚点");
  const pathname = url.pathname.replace(/\/+$/, "");
  return url.origin + (pathname && pathname !== "/" ? pathname : "");
}

export function validateSchoolConfigPayload(payload: unknown): SchoolConfigPayload {
  if (!payload || typeof payload !== "object") throw new Error("学校配置格式无效");
  const raw = payload as Record<string, unknown>;
  if (raw.format !== SCHOOL_CONFIG_FORMAT) throw new Error("学校配置格式版本不受支持");
  const schoolName = String(raw.schoolName || "").trim();
  const tenantCode = String(raw.tenantCode || "").trim();
  if (!schoolName || schoolName.length > 80) throw new Error("学校名称无效");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(tenantCode)) throw new Error("租户标识格式无效");
  const serviceBaseUrl = normalizeServiceBaseUrl(String(raw.serviceBaseUrl || ""));
  const updateUrl = normalizeUpdateUrl(String(raw.updateUrl || ""), serviceBaseUrl);
  const updateChannel = String(raw.updateChannel || tenantCode).trim();
  if (!updateChannel || updateChannel.length > 64) throw new Error("更新通道无效");
  const configVersion = Number(raw.configVersion);
  if (!Number.isSafeInteger(configVersion) || configVersion < 1) throw new Error("配置版本号无效");
  const issuedAt = String(raw.issuedAt || "").trim();
  if (!issuedAt) throw new Error("配置签发时间无效");
  return {
    format: SCHOOL_CONFIG_FORMAT,
    schoolName,
    tenantCode,
    serviceBaseUrl,
    updateUrl,
    updateChannel,
    configVersion,
    issuedAt,
  };
}

export function deriveSchoolUrls(payload: SchoolConfigPayload): DerivedSchoolUrls {
  return {
    webLoginUrl: `${payload.serviceBaseUrl}${DESKTOP_LOGIN_PATH}`,
    apiBaseUrl: `${payload.serviceBaseUrl}${API_PREFIX}`,
    updateUrl: payload.updateUrl || `${payload.serviceBaseUrl}${DEFAULT_UPDATE_PATH}`,
  };
}

/** 验签只用一把公钥：构建注入优先，其次读运行环境变量（本地联调用）。 */
function configuredPublicKey(): string {
  const built = typeof __STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY__ === "undefined" ? "" : __STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY__.trim();
  return built || (process.env.STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY || "").trim();
}

export function verifySignedSchoolConfig(value: unknown, options?: SchoolConfigOptions): { payload: SchoolConfigPayload; envelope: SignedSchoolConfig } {
  if (!value || typeof value !== "object") throw new Error("学校配置格式无效");
  const envelope = value as { payload?: unknown; signature?: Record<string, unknown> };
  const signature = envelope.signature;
  if (!signature || signature.alg !== "Ed25519" || typeof signature.value !== "string") {
    throw new Error("学校配置签名无效");
  }
  const publicKeyText = configuredPublicKey();
  if (!publicKeyText) throw new Error("未配置学校配置验签公钥，无法验证签名（构建时注入 STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY）");
  const payload = validateSchoolConfigPayload(envelope.payload);
  let valid = false;
  try {
    const key = createPublicKey({ key: Buffer.from(publicKeyText, "base64"), format: "der", type: "spki" });
    valid = verify(null, Buffer.from(canonical(payload), "utf8"), key, Buffer.from(signature.value, "base64url"));
  } catch {
    valid = false;
  }
  if (!valid) throw new Error("学校配置签名校验失败");
  return {
    payload,
    envelope: { payload, signature: { alg: "Ed25519", value: signature.value } },
  };
}

export function defaultSchoolConfigPaths(): SchoolConfigPaths {
  if (process.platform === "win32") {
    const programData = process.env.ProgramData || "C:\\ProgramData";
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
    return {
      machine: join(programData, "Steplume", "school-config.json"),
      cache: join(localAppData, "Steplume", "school-config.cache.json"),
    };
  }
  if (process.platform === "darwin") {
    return {
      machine: "/Library/Application Support/Steplume/school-config.json",
      cache: join(homedir(), "Library", "Application Support", "Steplume", "school-config.cache.json"),
    };
  }
  return {
    machine: join(homedir(), ".config", "Steplume", "school-config.json"),
    cache: join(homedir(), ".config", "Steplume", "school-config.cache.json"),
  };
}

function readEnvelope(path: string, options?: SchoolConfigOptions): { envelope: SignedSchoolConfig; payload: SchoolConfigPayload; derived: DerivedSchoolUrls } | null {
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("学校配置文件不是有效 JSON");
  }
  const verified = verifySignedSchoolConfig(raw, options);
  return { envelope: verified.envelope, payload: verified.payload, derived: deriveSchoolUrls(verified.payload) };
}

export function writeUserSchoolConfigCache(envelope: SignedSchoolConfig, options?: SchoolConfigOptions): string {
  const path = options?.paths?.cache || defaultSchoolConfigPaths().cache;
  mkdirSync(dirname(path), { recursive: true });
  const temp = path + "." + process.pid + ".tmp";
  writeFileSync(temp, JSON.stringify(envelope, null, 2));
  renameSync(temp, path);
  return path;
}

export function loadSchoolConfig(options: { development: boolean } & SchoolConfigOptions = { development: false }): LoadedSchoolConfig | { error: string } | null {
  const verifyOptions: SchoolConfigOptions = { ...options };
  const paths = { ...defaultSchoolConfigPaths(), ...options.paths };
  const explicitPath = options.development ? process.env.STEPLUME_SCHOOL_CONFIG_PATH?.trim() : "";
  const machinePath = explicitPath || paths.machine;
  let base;
  try {
    base = readEnvelope(machinePath, verifyOptions);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "学校配置无效" };
  }
  let cached;
  try {
    cached = readEnvelope(paths.cache, verifyOptions);
  } catch {
    cached = null;
  }
  if (!base) return null;
  if (cached && cached.payload.tenantCode === base.payload.tenantCode && cached.payload.configVersion > base.payload.configVersion) {
    return { ...cached, source: "cache" };
  }
  return { ...base, source: explicitPath ? "env" : "machine" };
}

export function loginConfigFromPayload(payload: SchoolConfigPayload, development: boolean, source: DesktopLoginConfig["configSource"]): DesktopLoginConfig {
  const derived = deriveSchoolUrls(payload);
  return {
    web: derived.webLoginUrl,
    endpoint: derived.apiBaseUrl,
    development,
    schoolName: payload.schoolName,
    tenantCode: payload.tenantCode,
    updateUrl: derived.updateUrl,
    updateChannel: payload.updateChannel,
    configVersion: payload.configVersion,
    configSource: source,
    payload,
  };
}

export function loadDesktopLoginConfig(
  development: boolean,
  legacy: { web: string; endpoint: string; development: boolean },
  options?: SchoolConfigOptions,
): DesktopLoginConfig {
  const loaded = loadSchoolConfig({ development, ...options });
  if (loaded && "error" in loaded) {
    return {
      web: "",
      endpoint: "",
      development,
      schoolName: "Steplume",
      configError: "学校配置不可用：" + loaded.error + "，请联系学校管理员获取本校安装包",
    };
  }
  if (loaded) return loginConfigFromPayload(loaded.payload, development, loaded.source);
  if (development && legacy.web && legacy.endpoint) {
    return { ...legacy, schoolName: "Steplume", configSource: "legacy" };
  }
  if (development) {
    return { web: "", endpoint: "", development, schoolName: "Steplume", configSource: "legacy" };
  }
  return {
    web: "",
    endpoint: "",
    development,
    schoolName: "Steplume",
    configError: "未找到学校配置，请联系学校管理员获取本校安装包",
  };
}

export async function refreshSchoolConfig(
  current: SchoolConfigPayload,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    paths?: Partial<SchoolConfigPaths>;
    development?: boolean;
  } = {},
): Promise<{ envelope: SignedSchoolConfig; payload: SchoolConfigPayload; derived: DerivedSchoolUrls } | null> {
  const urls = deriveSchoolUrls(current);
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${urls.apiBaseUrl}/desktop-auth/config`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    return null;
  }
  let verified;
  try {
    verified = verifySignedSchoolConfig(raw);
  } catch {
    return null;
  }
  const next = verified.payload;
  if (next.tenantCode !== current.tenantCode || next.configVersion <= current.configVersion) return null;
  try {
    writeUserSchoolConfigCache(verified.envelope, { paths: options.paths });
  } catch {
    return null;
  }
  return { envelope: verified.envelope, payload: next, derived: deriveSchoolUrls(next) };
}

export function removeUserSchoolConfigCache(options?: SchoolConfigOptions): void {
  try {
    rmSync(options?.paths?.cache || defaultSchoolConfigPaths().cache, { force: true });
  } catch {}
}
