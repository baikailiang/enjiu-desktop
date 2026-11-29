import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

interface VaultEntry {
  accessToken?: string;
  expiresAt?: number;
  apiKey?: string;
  headers?: Record<string, string>;
}

interface EncryptedEntry {
  iv: string;
  tag: string;
  ct: string;
}

interface VaultFile {
  version: 1;
  scheme: "aes-256-gcm";
  kdf: "hkdf-sha256";
  salt: string;
  userIdCheck: string;
  keyCheck: string;
  createdAt: number;
  entries: Record<string, EncryptedEntry>;
}

export interface ConnectorVaultOptions {
  root: string;
  owner: string;
  protect: (value: string) => Buffer;
  unprotect: (value: Buffer) => string;
}

const INFO = "enjiu-connector-vault-v1";

function b64(value: Buffer) {
  return value.toString("base64");
}

function check(masterKey: Buffer, kind: string, value: string, salt: string) {
  return createHmac("sha256", masterKey)
    .update(kind + ":" + value + ":" + salt)
    .digest("hex");
}

function derive(masterKey: Buffer, salt: string) {
  return Buffer.from(hkdfSync("sha256", masterKey, Buffer.from(salt, "base64"), INFO, 32));
}

function encrypt(key: Buffer, value: unknown): EncryptedEntry {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return { iv: b64(iv), tag: b64(cipher.getAuthTag()), ct: b64(ct) };
}

function decrypt(key: Buffer, entry: EncryptedEntry): VaultEntry {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(entry.iv, "base64"));
  decipher.setAuthTag(Buffer.from(entry.tag, "base64"));
  const raw = Buffer.concat([
    decipher.update(Buffer.from(entry.ct, "base64")),
    decipher.final(),
  ]).toString("utf8");
  const value = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("连接器凭据内容无效");
  return value as VaultEntry;
}

export function createConnectorVault(options: ConnectorVaultOptions) {
  const owner = options.owner.trim();
  if (!owner) throw Error("连接器凭据缺少账号身份");
  const root = join(options.root, "vaults", owner);
  const keyFile = join(root, "master.key");
  const vaultFile = join(root, "vault.json");
  mkdirSync(root, { recursive: true });

  let masterKey: Buffer;
  if (existsSync(keyFile)) {
    try {
      masterKey = Buffer.from(options.unprotect(readFileSync(keyFile)), "base64");
    } catch {
      throw Error("连接器主密钥无法解密，请重新登录或重置连接器凭据");
    }
  } else {
    masterKey = randomBytes(32);
    writeAtomic(keyFile, options.protect(b64(masterKey)));
  }
  if (masterKey.length !== 32) throw Error("连接器主密钥无效");

  let data: VaultFile;
  if (existsSync(vaultFile)) {
    try {
      data = JSON.parse(readFileSync(vaultFile, "utf8")) as VaultFile;
    } catch {
      throw Error("连接器凭据保险箱损坏，请重置连接器凭据");
    }
  } else {
    const salt = b64(randomBytes(16));
    data = {
      version: 1,
      scheme: "aes-256-gcm",
      kdf: "hkdf-sha256",
      salt,
      userIdCheck: check(masterKey, "user", owner, salt),
      keyCheck: check(masterKey, "key", "vault", salt),
      createdAt: Date.now(),
      entries: {},
    };
    writeAtomic(vaultFile, data);
  }
  if (
    data.version !== 1 ||
    data.scheme !== "aes-256-gcm" ||
    data.kdf !== "hkdf-sha256" ||
    typeof data.salt !== "string" ||
    !data.entries ||
    typeof data.entries !== "object"
  )
    throw Error("连接器凭据保险箱格式无效");
  if (check(masterKey, "user", owner, data.salt) !== data.userIdCheck)
    throw Error("连接器凭据保险箱与当前账号不匹配");
  if (check(masterKey, "key", "vault", data.salt) !== data.keyCheck)
    throw Error("连接器主密钥校验失败");
  const key = derive(masterKey, data.salt);

  function write() {
    writeAtomic(vaultFile, data);
  }

  function read(slug: string): VaultEntry {
    const entry = data.entries[slug];
    if (!entry) return {};
    return decrypt(key, entry);
  }

  function writeEntry(slug: string, value: VaultEntry) {
    if (!/^[a-z][a-z0-9-]{2,48}$/.test(slug)) throw Error("连接器标识无效");
    data.entries[slug] = encrypt(key, value);
    write();
  }

  function patch(slug: string, value: Partial<VaultEntry>) {
    const current = read(slug);
    const next: VaultEntry = { ...current, ...value };
    if (value.headers !== undefined)
      next.headers = { ...(current.headers ?? {}), ...value.headers };
    writeEntry(slug, next);
  }

  return {
    root,
    owner,
    getAccessToken(slug: string) {
      const value = read(slug);
      if (!value.accessToken) return undefined;
      return {
        token: value.accessToken,
        expiresAt: value.expiresAt ?? 0,
      };
    },
    setAccessToken(slug: string, token: string, expiresAt = 0) {
      patch(slug, { accessToken: token, expiresAt });
    },
    getApiKey(slug: string) {
      return read(slug).apiKey;
    },
    setApiKey(slug: string, apiKey: string) {
      patch(slug, { apiKey });
    },
    getHeaders(slug: string) {
      return { ...(read(slug).headers ?? {}) };
    },
    setHeader(slug: string, header: string, value: string) {
      patch(slug, { headers: { [header]: value } });
    },
    remove(slug: string) {
      delete data.entries[slug];
      write();
    },
    clear() {
      data.entries = {};
      write();
    },
  };
}

function writeAtomic(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = path + "." + randomUUID() + ".tmp";
  writeFileSync(temp, typeof value === "string" || Buffer.isBuffer(value)
    ? value
    : JSON.stringify(value, null, 2));
  renameSync(temp, path);
}

export type ConnectorVault = ReturnType<typeof createConnectorVault>;
