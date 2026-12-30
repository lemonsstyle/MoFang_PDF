import { AppError } from "./rpc";

/** Parse "1-3, 5, 8-" into zero-based page indices, preserving order and de-duplicating. */
export function parsePageRange(spec: string, pageCount: number): number[] {
  const normalized = (spec || "").replace(/[，、；;]/g, ",").replace(/[—–~～]/g, "-").trim();
  if (!normalized || normalized.toLowerCase() === "all" || normalized === "全部") {
    return Array.from({ length: pageCount }, (_, i) => i);
  }
  const result: number[] = [];
  const seen = new Set<number>();
  for (const rawPart of normalized.split(",")) {
    const part = rawPart.trim();
    if (!part) continue;
    const m = part.match(/^(\d+)?\s*(?:-\s*(\d+)?)?$/);
    if (!m) throw new AppError(`页码格式无法识别：「${part}」。示例：1-3, 5, 8-`, "BAD_RANGE");
    const hasDash = part.includes("-");
    let start = m[1] ? Number(m[1]) : 1;
    let end = hasDash ? (m[2] ? Number(m[2]) : pageCount) : start;
    if (!hasDash && !m[1]) throw new AppError(`页码格式无法识别：「${part}」`, "BAD_RANGE");
    if (start < 1 || end < 1 || start > pageCount || end > pageCount) {
      throw new AppError(`页码超出范围：文档共 ${pageCount} 页，「${part}」无效。`, "BAD_RANGE");
    }
    if (start > end) [start, end] = [end, start];
    for (let p = start; p <= end; p++) {
      if (!seen.has(p - 1)) {
        seen.add(p - 1);
        result.push(p - 1);
      }
    }
  }
  if (result.length === 0) throw new AppError("没有选择任何页面。", "BAD_RANGE");
  return result;
}

export function parseRangeGroups(spec: string, pageCount: number): number[][] {
  const normalized = (spec || "").replace(/[；;]/g, ",").replace(/[，、]/g, ",").replace(/[—–~～]/g, "-").trim();
  if (!normalized) throw new AppError("请输入页码范围，例如：1-3, 4, 5-8", "BAD_RANGE");
  return normalized
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => parsePageRange(part, pageCount));
}
