import { execFile } from "node:child_process";
import type { UpdateSignature } from "../../packages/contracts";
import {
  parseSignatureJson,
  publisherMatches,
} from "../../packages/updater";

const script =
  "$ErrorActionPreference='Stop';" +
  "$s=Get-AuthenticodeSignature -LiteralPath $env:STEPLUME_SIGNATURE_FILE;" +
  "[pscustomobject]@{Status=[string]$s.Status;" +
  "Subject=[string]$s.SignerCertificate.Subject}|ConvertTo-Json -Compress";

function inspect(file: string) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        windowsHide: true,
        timeout: 20000,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, STEPLUME_SIGNATURE_FILE: file },
      },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout))),
    );
  });
}

export async function inspectSignature(
  file: string,
  expected: string[],
): Promise<{ signature: UpdateSignature; ok: boolean }> {
  if (process.platform !== "win32")
    return { signature: "unknown", ok: expected.length === 0 };
  let raw: string;
  try {
    raw = await inspect(file);
  } catch {
    return { signature: "unknown", ok: expected.length === 0 };
  }
  const { status, subject } = parseSignatureJson(raw);
  if (!status) return { signature: "unknown", ok: expected.length === 0 };
  if (status.toLowerCase() !== "valid")
    return { signature: "unsigned", ok: expected.length === 0 };
  const verdict = publisherMatches(expected, status, subject);
  return { signature: "verified", ok: verdict.ok };
}