import type { PageTextData, PageTextItem, TextRunStyleInfo, TextStyleInfo } from "../lib/types";

export interface TextLineSegment {
  page: number;
  text: string;
  x0: number;
  x1: number;
  yTop: number;
  yBottom: number;
  baseline: number;
  fontSize: number;
  fontName: string;
  bold: boolean;
  italic: boolean;
  items: PageTextItem[];
}

const CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]/;

export function isCjk(ch: string | undefined): boolean {
  return !!ch && CJK_RE.test(ch);
}

function isWordChar(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z0-9\u00C0-\u024F]/.test(ch);
}

function normalizeText(raw: string): string {
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/\s+/g, " ");
}

function joinItems(items: PageTextItem[]): string {
  let out = "";
  let prev: PageTextItem | null = null;
  for (const item of items) {
    const str = normalizeText(item.str);
    if (!str) continue;
    if (!str.trim()) {
      if (out && !out.endsWith(" ")) out += " ";
      prev = item;
      continue;
    }
    if (prev) {
      const gap = item.x - (prev.x + prev.width);
      const lastChar = out.trimEnd().slice(-1);
      const firstChar = str.trimStart()[0];
      const needSpace =
        gap > Math.max(0.18 * Math.min(item.fontSize, prev.fontSize), 0.8) &&
        (isWordChar(lastChar) || isWordChar(firstChar)) &&
        !isCjk(lastChar) &&
        !isCjk(firstChar);
      if (needSpace && !out.endsWith(" ") && !str.startsWith(" ")) out += " ";
    }
    if (out.endsWith(" ") && str.startsWith(" ")) out += str.slice(1);
    else out += str;
    prev = item;
  }
  return out.replace(/ +/g, " ").trim();
}

function detectStyle(item: PageTextItem, fontFamily?: string): { bold: boolean; italic: boolean } {
  const name = `${item.fontName || ""} ${fontFamily || ""}`;
  return {
    bold: /bold|black|heavy|semibold|demi|medium/i.test(name) && !/regular/i.test(name),
    italic: /italic|oblique/i.test(name),
  };
}

function detectRowTolerance(items: PageTextItem[]): number {
  const sizes = items.map((i) => i.fontSize).filter((s) => s > 0);
  if (sizes.length === 0) return 2;
  sizes.sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)];
  return Math.max(1.5, Math.min(4, median * 0.32));
}

/**
 * Build visual lines and line segments from positioned text items.
 * A row is split into segments when the horizontal gap is wider than ~1.6em,
 * which separates columns and table cells.
 */
export function buildLineSegments(page: PageTextData): TextLineSegment[] {
  const items = page.items.filter((item) => item.str && (item.str.trim().length > 0 || item.width > 0));
  if (items.length === 0) return [];
  const rowTol = detectRowTolerance(items);
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);

  interface Row {
    y: number;
    items: PageTextItem[];
  }
  const rows: Row[] = [];
  for (const item of sorted) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(item.y - last.y) <= rowTol) {
      last.items.push(item);
    } else {
      rows.push({ y: item.y, items: [item] });
    }
  }

  const segments: TextLineSegment[] = [];
  for (const row of rows) {
    const rowItems = row.items.sort((a, b) => a.x - b.x);
    let group: PageTextItem[] = [];
    const flush = () => {
      if (group.length === 0) return;
      const text = joinItems(group);
      if (text) {
        const fontSizes = group.map((g) => g.fontSize).sort((a, b) => a - b);
        const fontSize = fontSizes[Math.floor(fontSizes.length / 2)];
        const x0 = Math.min(...group.map((g) => g.x));
        const x1 = Math.max(...group.map((g) => g.x + g.width));
        const baseline = group[0].y;
        const style = detectStyle(group[0], page.styles[group[0].fontName]?.fontFamily);
        segments.push({
          page: page.pageNumber,
          text,
          x0,
          x1,
          yTop: baseline - fontSize * 0.85,
          yBottom: baseline + fontSize * 0.3,
          baseline,
          fontSize,
          fontName: group[0].fontName,
          bold: style.bold,
          italic: style.italic,
          items: [...group],
        });
      }
      group = [];
    };
    for (const item of rowItems) {
      if (group.length === 0) {
        group.push(item);
        continue;
      }
      const prev = group[group.length - 1];
      const gap = item.x - (prev.x + prev.width);
      const threshold = Math.max(Math.min(prev.fontSize, item.fontSize) * 1.6, 10);
      if (prev.hasEOL || gap > threshold) {
        flush();
        group.push(item);
      } else {
        group.push(item);
      }
    }
    flush();
  }
  return segments;
}

function runStyleChanged(a: TextRunStyleInfo, b: TextRunStyleInfo): boolean {
  if (a.baseFont !== b.baseFont || a.embeddedFontId !== b.embeddedFontId || a.standardFont !== b.standardFont) return true;
  if (a.bold !== b.bold || a.italic !== b.italic) return true;
  if (Math.abs((a.fontSize ?? 0) - (b.fontSize ?? 0)) > 0.15) return true;
  if (Math.abs((a.angle ?? 0) - (b.angle ?? 0)) > 1) return true;
  if (!a.color || !b.color) return a.color !== b.color;
  return Math.abs(a.color.r - b.color.r) > 0.015 || Math.abs(a.color.g - b.color.g) > 0.015 || Math.abs(a.color.b - b.color.b) > 0.015;
}

function joinRunText(runs: TextRunStyleInfo[]): string {
  let out = "";
  let prev: TextRunStyleInfo | null = null;
  for (const run of runs) {
    if (prev) {
      const gap = run.bounds.x0 - prev.bounds.x1;
      const lastChar = out.trimEnd().slice(-1);
      const firstChar = run.text.trimStart()[0];
      const needSpace = gap > Math.max(0.18 * Math.min(run.fontSize ?? 12, prev.fontSize ?? 12), 0.8) &&
        isWordChar(lastChar) && isWordChar(firstChar) && !isCjk(lastChar) && !isCjk(firstChar);
      if (needSpace && !out.endsWith(" ") && !run.text.startsWith(" ")) out += " ";
    }
    out += run.text;
    prev = run;
  }
  return out.replace(/ +/g, " ").trim();
}

export function splitSegmentByRunStyles(
  segment: TextLineSegment,
  runs: TextRunStyleInfo[],
): { segment: TextLineSegment; style: TextStyleInfo | null }[] {
  if (runs.length === 0) return [{ segment, style: null }];
  const vertical = runs.length > 1 && runs.every((run) => Math.abs(Math.sin((run.angle ?? 0) * Math.PI / 180)) > 0.7);
  const sorted = [...runs].sort((a, b) => vertical ? a.baseline.y - b.baseline.y : a.baseline.x - b.baseline.x);
  const groups: TextRunStyleInfo[][] = [];
  for (const run of sorted) {
    const group = groups[groups.length - 1];
    if (!group || runStyleChanged(group[group.length - 1], run)) groups.push([run]);
    else group.push(run);
  }
  return groups.map((group) => {
    const style: TextStyleInfo = { ...group[0], runIds: group.map((run) => run.id) };
    if (groups.length === 1) return { segment, style };
    const x0 = Math.min(...group.map((run) => run.bounds.x0));
    const x1 = Math.max(...group.map((run) => run.bounds.x1));
    const yTop = Math.min(...group.map((run) => run.bounds.y0));
    const yBottom = Math.max(...group.map((run) => run.bounds.y1));
    const items = segment.items.filter((item) => {
      const center = item.x + item.width / 2;
      return center >= x0 - 0.5 && center <= x1 + 0.5;
    });
    return {
      segment: {
        ...segment,
        text: joinRunText(group),
        x0,
        x1,
        yTop,
        yBottom,
        baseline: group[0].baseline.y,
        fontSize: group[0].fontSize ?? segment.fontSize,
        fontName: group[0].baseFont,
        bold: group[0].bold,
        italic: group[0].italic,
        items: items.length > 0 ? items : segment.items,
      },
      style,
    };
  });
}

interface ColumnSplit {
  hasColumns: boolean;
  gutterX?: number;
}

export function detectColumnSplit(segments: TextLineSegment[], pageWidth: number): ColumnSplit {
  if (segments.length < 4) return { hasColumns: false };
  const intervals = segments
    .map((s) => ({ x0: s.x0, x1: s.x1 }))
    .sort((a, b) => a.x0 - b.x0);
  const merged: { x0: number; x1: number }[] = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv.x0 <= last.x1 + 0.5) {
      last.x1 = Math.max(last.x1, iv.x1);
    } else {
      merged.push({ ...iv });
    }
  }
  let bestGap: { x0: number; x1: number; width: number } | null = null;
  for (let i = 0; i < merged.length - 1; i++) {
    const gapStart = merged[i].x1;
    const gapEnd = merged[i + 1].x0;
    const width = gapEnd - gapStart;
    if (gapStart < pageWidth * 0.18 || gapEnd > pageWidth * 0.82) continue;
    if (width < Math.max(16, pageWidth * 0.035)) continue;
    if (!bestGap || width > bestGap.width) bestGap = { x0: gapStart, x1: gapEnd, width };
  }
  if (!bestGap) return { hasColumns: false };
  const gutterX = (bestGap.x0 + bestGap.x1) / 2;
  const left = segments.filter((s) => s.x1 <= gutterX + 2);
  const right = segments.filter((s) => s.x0 >= gutterX - 2);
  const crossing = segments.filter((s) => s.x0 < gutterX - 2 && s.x1 > gutterX + 2);
  if (left.length >= 2 && right.length >= 2 && crossing.length <= Math.max(1, segments.length * 0.12)) {
    return { hasColumns: true, gutterX };
  }
  return { hasColumns: false };
}

/** Order line segments into reading order (left column before right column). */
export function orderSegments(
  segments: TextLineSegment[],
  pageWidth: number,
): { ordered: TextLineSegment[]; columns: number } {
  const split = detectColumnSplit(segments, pageWidth);
  if (!split.hasColumns || split.gutterX === undefined) {
    const ordered = [...segments].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
    return { ordered, columns: 1 };
  }
  const gutter = split.gutterX;
  const left = segments.filter((s) => s.x1 <= gutter + 2).sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  const right = segments.filter((s) => s.x0 >= gutter - 2).sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  const other = segments
    .filter((s) => !(s.x1 <= gutter + 2) && !(s.x0 >= gutter - 2))
    .sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  return { ordered: [...left, ...right, ...other], columns: 2 };
}

/** Merge ordered segments into paragraphs for plain-text export. */
export function segmentsToParagraphs(ordered: TextLineSegment[]): string[] {
  const paragraphs: string[] = [];
  let current: TextLineSegment[] = [];

  const flush = () => {
    if (current.length === 0) return;
    let text = "";
    for (let i = 0; i < current.length; i++) {
      const seg = current[i];
      let lineText = seg.text;
      if (i > 0) {
        const prev = current[i - 1];
        const prevText = prev.text;
        if (prevText.endsWith("-") && /[A-Za-z]/.test(prevText.slice(-2, -1) || "") && /^[a-z]/.test(lineText)) {
          text = text.slice(0, -1);
        } else {
          const lastChar = text.slice(-1);
          const firstChar = lineText[0];
          if (isWordChar(lastChar) && isWordChar(firstChar) && !isCjk(lastChar) && !isCjk(firstChar)) {
            text += " ";
          }
        }
      }
      text += lineText;
    }
    if (text.trim()) paragraphs.push(text.trim());
    current = [];
  };

  for (const seg of ordered) {
    if (current.length === 0) {
      current.push(seg);
      continue;
    }
    const prev = current[current.length - 1];
    const verticalGap = seg.baseline - prev.baseline;
    const sameColumn = Math.abs(seg.x0 - prev.x0) < Math.max(seg.fontSize * 0.8, 8);
    const sameSize = Math.abs(seg.fontSize - prev.fontSize) < 0.6;
    const continuation =
      verticalGap > 0 &&
      verticalGap <= prev.fontSize * 1.75 &&
      sameColumn &&
      sameSize &&
      // don't merge centered/right aligned lines into left paragraphs
      !(prev.x0 > 40 && seg.x0 > 40 && Math.abs(prev.x0 - seg.x0) > 14);
    // New heading-like line with noticeably larger font starts a paragraph
    const headingBreak = seg.fontSize > prev.fontSize * 1.15;
    if (continuation && !headingBreak) {
      current.push(seg);
    } else {
      flush();
      current.push(seg);
    }
  }
  flush();
  return paragraphs;
}

export interface PageTextSummary {
  paragraphs: string[];
  ordered: TextLineSegment[];
  columns: number;
  text: string;
}

export function pageToText(page: PageTextData): PageTextSummary {
  const segments = buildLineSegments(page);
  const { ordered, columns } = orderSegments(segments, page.width);
  const paragraphs = segmentsToParagraphs(ordered);
  return { paragraphs, ordered, columns, text: paragraphs.join("\n\n") };
}

export function extractPlainText(pages: PageTextData[]): string {
  const parts: string[] = [];
  for (const page of pages) {
    const summary = pageToText(page);
    parts.push(summary.text);
  }
  return parts.join("\n\n\f\n\n");
}
