export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** i;
  const d = i === 0 ? 0 : value >= 100 ? 0 : decimals;
  return `${value.toFixed(d)} ${units[i]}`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m} 分 ${s} 秒`;
}

export function formatDate(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatPercent(p: number): string {
  return `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
}

export function baseName(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(0, i) : name;
}

export function extensionOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function sanitizeFilename(name: string): string {
  return name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/** Apply a filename template. Supports {name}, {ext}, {date}, {index}. */
export function applyNameTemplate(
  template: string,
  inputName: string,
  options: { index?: number; ext?: string; fallbackExt?: string } = {},
): string {
  const base = baseName(inputName);
  const ext = options.ext ?? options.fallbackExt ?? extensionOf(inputName);
  const d = new Date();
  const date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const raw = (template || "{name}")
    .replaceAll("{name}", base)
    .replaceAll("{ext}", ext)
    .replaceAll("{date}", date)
    .replaceAll("{index}", String(options.index ?? 1));
  const clean = sanitizeFilename(raw);
  const hasExt = ext && clean.toLowerCase().endsWith(`.${ext.toLowerCase()}`);
  return hasExt ? clean : ext ? `${clean}.${ext}` : clean;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function formatRatio(before: number, after: number): string {
  if (!before || !after) return "—";
  const delta = (1 - after / before) * 100;
  if (Math.abs(delta) < 0.05) return "0%";
  return `${delta > 0 ? "−" : "+"}${Math.abs(delta).toFixed(1)}%`;
}

export function formatUnicodeChars(chars: Iterable<string>): string {
  return [...new Set(chars)].map((ch) => {
    const cp = ch.codePointAt(0);
    const code = cp === undefined ? "U+?" : `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
    const printable = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(ch) ? "不可见字符" : ch;
    return `${printable}（${code}）`;
  }).join("、");
}
