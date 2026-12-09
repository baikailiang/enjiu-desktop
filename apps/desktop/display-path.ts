/**
 * 目录展示用的路径：Windows 路径统一成反斜杠，避免出现 `D://a//b` 这类写法。
 * 非 Windows 路径（macOS / Linux）原样返回。
 */
export function displayPath(path: string) {
  const windows = /^[A-Za-z]:[\\/]/.test(path) || path.includes("\\") || path.startsWith("//");
  if (!windows) return path;
  const unc = path.startsWith("\\\\") || path.startsWith("//");
  const normalized = path.replace(/\//g, "\\").replace(/\\{2,}/g, "\\");
  return unc ? "\\" + normalized : normalized;
}
