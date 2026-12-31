import {
  PDFDict,
  PDFDocument,
  PDFName,
  StandardFonts,
  type PDFFont,
  type PDFRef,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { AppError } from "../lib/rpc";
import type { StandardFontName, TextBounds, TextRunStyleInfo, TextStyleInfo } from "../lib/types";
import { loadPdf, savePdf } from "./pdfOps";
import { buildTtfSubset, isTrueTypeFont } from "./ttfSubset";
import { hasNonLatin } from "./fonts";
import { formatUnicodeChars } from "../lib/format";
import type { EmbeddedFontData } from "../lib/types";
import { drawCenteredImage, getPageGeometry } from "./pageGeometry";
import { multiply } from "./contentStream";
import {
  applyBytePatches,
  indexPageTextObjects,
  runCodeRangeForTarget,
  runMatchScore,
  viewportRectToUserBounds,
  viewportToUserPoint,
  type Matrix,
  type PageTextIndex,
  type StreamContext,
  type StringElementSpan,
  type TextRun,
} from "./pdfTextObjects";

export type TextEditFontKey = "sans" | "sans-bold" | "serif" | "serif-bold" | "kai" | "fangsong";

export interface TextStyleRange {
  /** Code-point offsets in the full replacement text, end exclusive. */
  start: number;
  end: number;
  color?: { r: number; g: number; b: number };
  fontKey?: TextEditFontKey;
  useOriginalFont?: boolean;
  customFontId?: string;
  missingFontId?: string;
  standardFont?: StandardFontName;
  embeddedFontId?: string;
  unboldFontKey?: TextEditFontKey;
  unboldUseOriginalFont?: boolean;
  unboldCustomFontId?: string;
}

export interface TextEditSpec {
  /** 0-based page index. */
  pageNumber: number;
  mode?: "replace" | "insert";
  /** Scanned / image-layer lines cover the underlying bitmap instead of reusing an invisible text operator. */
  forceCover?: boolean;
  /** Exact stream run IDs returned by textEdit.inspectStyles. */
  runIds?: string[];
  /** Original text run bounds in PDF.js viewport coordinates (scale 1, y down). */
  bounds: TextBounds;
  /** Original location before dragging; bounds is the destination when this is present. */
  sourceBounds?: TextBounds;
  /** Drag displacement in viewport coordinates (scale 1, y down). */
  offsetX?: number;
  offsetY?: number;
  /** Baseline anchor x in viewport coordinates. */
  anchorX: number;
  /** Baseline y in viewport coordinates. */
  baselineY: number;
  originalText: string;
  newText: string;
  fontKey: TextEditFontKey;
  /** Reuse the font already active at the target location (default true). */
  useOriginalFont?: boolean;
  /** Original standard PDF font to reuse when its encoding covers the replacement. */
  standardFont?: StandardFontName;
  embeddedFontId?: string;
  /** Visual font size in points. */
  fontSize: number;
  customFontSize?: number;
  color: { r: number; g: number; b: number };
  /** Character-local style overrides; unset fields inherit the main edit style. */
  styleRanges?: TextStyleRange[];
  coverColor: { r: number; g: number; b: number };
  autoShrink: boolean;
  wrap: boolean;
  align: "left" | "center" | "right";
  viewportTransform: [number, number, number, number, number, number];
  pageViewWidth: number;
  pageViewHeight: number;
  pageRotation: number;
  /** User-imported / matched full font used for every character (overrides useOriginalFont when set without useOriginalFont). */
  customFontId?: string;
  /** User-matched full font used ONLY for characters missing from the embedded subset font. */
  missingFontId?: string;
  /** Extra baseline angle in degrees (user-space CCW) for standalone / cover text (e.g. skewed scan). */
  angle?: number;
  /** Horizontal scale percent for standalone text. */
  hScale?: number;
  /** Original ink width in viewport points for fitting replacement text horizontally on scans. */
  targetWidth?: number;
  /** Pre-inpainted textured background patch drawn beneath cover text (bounds in viewport coordinates). */
  coverImage?: {
    bounds: TextBounds;
    imageBytes: Uint8Array;
    imageMime: "image/png" | "image/jpeg";
  };
}

export interface ImageEditSpec {
  pageNumber: number;
  bounds: TextBounds;
  imageBytes: Uint8Array;
  imageMime: "image/png" | "image/jpeg";
  name?: string;
}

export interface TextEditResult {
  index: number;
  page: number;
  mode: "insert" | "object" | "cover" | "failed";
  message?: string;
  lines: string[];
  fontSize: number;
  fontName?: string;
  fontSource?: "embedded" | "standard" | "fallback" | "mixed";
  uncoveredChars?: string[];
}

export interface ApplyTextEditsResult {
  bytes: Uint8Array;
  results: TextEditResult[];
  removedOps: number;
  imageCount: number;
}

export interface TextEditRuntimeOptions {
  loadFontBytes?: (key: TextEditFontKey) => Promise<Uint8Array>;
  userFonts?: Record<string, Uint8Array>;
}

interface LineSequence {
  ops: string;
  widthText: number;
  usedFallback: boolean;
  missingCount: number;
  fontSource: "embedded" | "standard" | "fallback";
  fontName: string;
  pureBytes?: Uint8Array;
  size?: number;
}

interface PreparedEdit {
  lines: string[];
  sequences: LineSequence[];
  size: number;
  anyFallback: boolean;
  missingCount: number;
  fontSource: TextEditResult["fontSource"];
  fontName: string;
}

/* ------------------------------------------------------------------ */
/* Small utilities                                                     */
/* ------------------------------------------------------------------ */

function fmt(n: number): string {
  if (!Number.isFinite(n)) return "0";
  return String(Math.round(n * 10000) / 10000);
}

function toHex(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
  return `<${s}>`;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}



function isInvisibleRun(run: TextRun): boolean {
  return run.renderingMode === 3 || run.renderingMode === 7;
}

function measureOriginalCodeWidth(run: TextRun, bytes: Uint8Array, size: number): number {
  const codec = run.codec;
  const bcl = codec.kind === "type0" ? codec.codeLength : 1;
  let w = 0;
  for (let i = 0; i + bcl <= bytes.length; i += bcl) {
    let code = 0;
    for (let k = 0; k < bcl; k++) code = (code << 8) | bytes[i + k];
    const wordExtra = codec.kind === "simple" && code === 0x20 ? run.wordSpace || 0 : 0;
    w += ((codec.widthOfCode(code) / 1000) * size + (run.charSpace || 0) + wordExtra) * run.hScale;
  }
  return w;
}

function byteRangeOfCodes(run: TextRun, c0: number, c1: number): { bStart: number; bEnd: number } {
  const bStart = c0 < run.codes.length ? run.codes[c0].byteOffset : run.bytes.length;
  const last = Math.min(c1, run.codes.length) - 1;
  const bEnd = last >= Math.max(0, c0) ? run.codes[last].byteOffset + run.codes[last].byteLength : bStart;
  return { bStart, bEnd };
}

function cursorAtCode(run: TextRun, index: number): number {
  if (index <= 0) return run.codes.length ? run.codes[0].cursorStart : 0;
  if (index < run.codes.length) return run.codes[index].cursorStart;
  return run.textWidth;
}

function textMatrixAt(run: TextRun, localX: number, localY: number): Matrix {
  return multiply([1, 0, 0, 1, localX, localY], run.tm);
}

function userToViewportPoint(transform: [number, number, number, number, number, number], x: number, y: number): { x: number; y: number } {
  const [a, b, c, d, e, f] = transform;
  return { x: a * x + c * y + e, y: b * x + d * y + f };
}

function standaloneEditForRun(edit: TextEditSpec, run: TextRun): TextEditSpec {
  const baseline = userToViewportPoint(edit.viewportTransform, run.baselineStart.x, run.baselineStart.y);
  const axisStart = viewportToUserPoint(edit.viewportTransform, 0, 0);
  const axisEnd = viewportToUserPoint(edit.viewportTransform, 1, 0);
  const axisAngle = Math.atan2(axisEnd.y - axisStart.y, axisEnd.x - axisStart.x) * 180 / Math.PI;
  const runAngle = Math.atan2(run.direction.y, run.direction.x) * 180 / Math.PI;
  return {
    ...edit,
    anchorX: baseline.x + (edit.offsetX ?? 0),
    baselineY: baseline.y + (edit.offsetY ?? 0),
    fontSize: edit.customFontSize && edit.customFontSize > 0 ? edit.customFontSize : run.visualFontSize,
    angle: runAngle - axisAngle,
  };
}

function matrixNumbers(m: Matrix): string {
  return `${fmt(m[0])} ${fmt(m[1])} ${fmt(m[2])} ${fmt(m[3])} ${fmt(m[4])} ${fmt(m[5])} Tm`;
}

function measureApproxWidth(text: string, size: number, run: TextRun): number {
  let w = 0;
  for (const ch of text) {
    const enc = run.codec.encode(ch);
    if (enc.missing.length === 0) {
      w += measureOriginalCodeWidth(run, enc.bytes, size);
    } else {
      w += ((hasNonLatin(ch) ? 0.95 : 0.5) * size + (run.charSpace || 0)) * run.hScale;
    }
  }
  return w;
}

function wrapTextSync(text: string, size: number, run: TextRun, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    if (!para) {
      out.push("");
      continue;
    }
    if (measureApproxWidth(para, size, run) <= maxWidth) {
      out.push(para);
      continue;
    }
    let current = "";
    for (let i = 0; i < para.length; i++) {
      const ch = para[i];
      const candidate = current + ch;
      if (measureApproxWidth(candidate, size, run) > maxWidth && current.length > 0) {
        const lastSpace = current.lastIndexOf(" ");
        if (lastSpace > 0 && /[A-Za-z0-9]/.test(ch) && /[A-Za-z0-9]/.test(current[lastSpace - 1] || "")) {
          out.push(current.slice(0, lastSpace).trimEnd());
          current = current.slice(lastSpace + 1) + ch;
        } else {
          out.push(current);
          current = ch;
        }
      } else {
        current = candidate;
      }
    }
    if (current) out.push(current);
  }
  return out.length > 0 ? out : [""];
}

/* ------------------------------------------------------------------ */
/* Minimal character diff (prefix/suffix trim + LCS on middle)         */
/* ------------------------------------------------------------------ */

interface DiffOp {
  type: "equal" | "del" | "ins";
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

function mergeDiffOps(ops: DiffOp[]): DiffOp[] {
  const out: DiffOp[] = [];
  for (const op of ops) {
    if (op.a1 === op.a0 && op.b1 === op.b0) continue;
    const prev = out[out.length - 1];
    if (prev && prev.type === op.type && prev.a1 === op.a0 && prev.b1 === op.b0) {
      prev.a1 = op.a1;
      prev.b1 = op.b1;
    } else {
      out.push({ ...op });
    }
  }
  return out;
}

export function diffCodePoints(a: string[], b: string[]): DiffOp[] {
  let start = 0;
  const minLen = Math.min(a.length, b.length);
  while (start < minLen && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const ops: DiffOp[] = [];
  if (start > 0) ops.push({ type: "equal", a0: 0, a1: start, b0: 0, b1: start });

  const n = endA - start;
  const m = endB - start;
  if (n === 0 && m > 0) {
    ops.push({ type: "ins", a0: endA, a1: endA, b0: start, b1: endB });
  } else if (m === 0 && n > 0) {
    ops.push({ type: "del", a0: start, a1: endA, b0: endB, b1: endB });
  } else if (n * m <= 200_000) {
    const cols = m + 1;
    const dp = new Uint32Array((n + 1) * cols);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * cols + j] = a[start + i] === b[start + j]
          ? dp[(i + 1) * cols + j + 1] + 1
          : Math.max(dp[(i + 1) * cols + j], dp[i * cols + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        ops.push({ type: "equal", a0: start + i, a1: start + i + 1, b0: start + j, b1: start + j + 1 });
        i++;
        j++;
      } else if (i < n && (j === m || dp[(i + 1) * cols + j] >= dp[i * cols + j + 1])) {
        ops.push({ type: "del", a0: start + i, a1: start + i + 1, b0: start + j, b1: start + j });
        i++;
      } else {
        ops.push({ type: "ins", a0: start + i, a1: start + i, b0: start + j, b1: start + j + 1 });
        j++;
      }
    }
  } else if (n > 0 || m > 0) {
    ops.push({ type: "del", a0: start, a1: endA, b0: start, b1: endB });
    if (m > 0) ops.push({ type: "ins", a0: endA, a1: endA, b0: start, b1: endB });
  }

  if (endA < a.length) {
    ops.push({ type: "equal", a0: endA, a1: a.length, b0: endB, b1: b.length });
  }

  return mergeDiffOps(ops);
}

function computeEditHunks(a: string[], b: string[]): { a0: number; a1: number; text: string }[] {
  const ops = diffCodePoints(a, b);
  const hunks: { a0: number; a1: number; text: string }[] = [];
  let cur: { a0: number; a1: number; text: string } | null = null;
  for (const op of ops) {
    if (op.type === "equal") {
      if (cur) hunks.push(cur);
      cur = null;
      continue;
    }
    const text = b.slice(op.b0, op.b1).join("");
    if (!cur) cur = { a0: op.a0, a1: op.a1, text };
    else {
      cur.a1 = Math.max(cur.a1, op.a1);
      cur.text += text;
    }
  }
  if (cur) hunks.push(cur);
  return hunks;
}

/* ------------------------------------------------------------------ */
/* Font pool & session                                                 */
/* ------------------------------------------------------------------ */

type GlyphMetricSet = {
  hasGlyphForCodePoint: (cp: number) => boolean;
  characterSet?: number[];
  glyphForCodePoint?: (cp: number) => { path?: { commands?: unknown[] } };
};

function metricsHaveGlyph(metrics: GlyphMetricSet, cp: number): boolean {
  if (metrics.characterSet && !metrics.characterSet.includes(cp)) return false;
  if (!metrics.characterSet && !metrics.hasGlyphForCodePoint(cp)) return false;
  if (metrics.glyphForCodePoint) {
    const glyph = metrics.glyphForCodePoint(cp);
    if (glyph.path?.commands && glyph.path.commands.length === 0) return false;
  }
  return true;
}

function coversAllCharacters(text: string, safeText: string): boolean {
  const covered = new Set(Array.from(safeText));
  for (const ch of text) {
    if (!/\s/.test(ch) && !covered.has(ch)) return false;
  }
  return true;
}

function normalizeCompatibilityIdeographs(text: string): string {
  return Array.from(text, (ch) => {
    const cp = ch.codePointAt(0)!;
    return (cp >= 0x2f00 && cp <= 0x2fdf) || (cp >= 0xf900 && cp <= 0xfaff) ? ch.normalize("NFKC") : ch;
  }).join("");
}

class FontPool {
  readonly standardFonts = new Map<StandardFonts, PDFFont>();
  readonly fullFontBytes = new Map<string, Uint8Array>();
  readonly fullFontMetrics = new Map<string, GlyphMetricSet | null>();
  readonly subsetEntries = new Map<string, { font: PDFFont; metrics: GlyphMetricSet | null }[]>();
}

class EditSession {
  readonly standardFonts: Map<StandardFonts, PDFFont>;
  private streamFontKeys = new Map<string, Map<PDFFont, string>>();
  private fontSeq = 0;
  readonly uncovered = new Set<string>();

  constructor(
    readonly doc: PDFDocument,
    readonly index: PageTextIndex,
    readonly fontBytes: Partial<Record<TextEditFontKey, Uint8Array>>,
    readonly originalFonts: Record<string, Uint8Array>,
    readonly options: TextEditRuntimeOptions,
    readonly onPageDirty: (pageNumber: number) => void,
    readonly pageNumber: number,
    readonly pool: FontPool,
  ) {
    this.standardFonts = pool.standardFonts;
  }

  private metricsForBytes(key: string, bytes: Uint8Array, cache = true): GlyphMetricSet | null {
    const map = cache ? this.pool.fullFontMetrics : null;
    if (map?.has(key)) return map.get(key)!;
    let m: GlyphMetricSet | null = null;
    try { m = fontkit.create(bytes) as unknown as GlyphMetricSet; } catch { m = null; }
    map?.set(key, m);
    return m;
  }

  async getBundledFullBytes(key: TextEditFontKey): Promise<Uint8Array> {
    const ck = `bundled:${key}`;
    let bytes = this.pool.fullFontBytes.get(ck) || this.fontBytes[key];
    if (!bytes && this.options.loadFontBytes) bytes = await this.options.loadFontBytes(key);
    if (!bytes) throw new AppError("缺少可嵌入的中文字体资源。", "FONT_MISSING");
    this.pool.fullFontBytes.set(ck, bytes);
    return bytes;
  }

  private async getSubsetFontForText(cacheKey: string, fullBytes: Uint8Array, text: string): Promise<{ font: PDFFont; safeText: string; metrics: GlyphMetricSet | null } | null> {
    const fullMetrics = this.metricsForBytes(`full:${cacheKey}:${fullBytes.byteLength}`, fullBytes);
    let safeText = "";
    for (const ch of text) {
      if (/\s/.test(ch)) {
        safeText += ch;
        continue;
      }
      const ok = fullMetrics ? metricsHaveGlyph(fullMetrics, ch.codePointAt(0)!) : true;
      if (ok) safeText += ch;
    }
    if (!safeText.replace(/\s+/g, "")) return null;

    const list = this.pool.subsetEntries.get(cacheKey) || [];
    for (const entry of list) {
      const m = entry.metrics;
      let all = true;
      for (const ch of safeText) {
        if (/\s/.test(ch)) continue;
        if (m && !metricsHaveGlyph(m, ch.codePointAt(0)!)) { all = false; break; }
      }
      if (all) return { font: entry.font, safeText, metrics: m };
    }

    let subBytes = fullBytes;
    if (isTrueTypeFont(fullBytes)) {
      subBytes = buildTtfSubset(fullBytes, safeText);
    }
    const font = await this.doc.embedFont(subBytes, { subset: false });
    const metrics = this.metricsForBytes(`sub:${subBytes.byteLength}:${subBytes[0]}`, subBytes, false);
    list.push({ font, metrics });
    this.pool.subsetEntries.set(cacheKey, list);
    return { font, safeText, metrics };
  }

  async getBundledSubsetFont(key: TextEditFontKey, text: string): Promise<{ font: PDFFont; safeText: string }> {
    const fullBytes = await this.getBundledFullBytes(key);
    const res = await this.getSubsetFontForText(`bundled:${key}`, fullBytes, text);
    if (!res) {
      const std = await this.getStandardFont(StandardFonts.Helvetica);
      return { font: std, safeText: "" };
    }
    return { font: res.font, safeText: res.safeText };
  }

  async getUserSubsetFont(id: string | undefined, text: string): Promise<{ font: PDFFont; safeText: string } | undefined> {
    if (!id) return undefined;
    const bytes = this.options.userFonts?.[id];
    if (!bytes || bytes.length === 0) return undefined;
    const res = await this.getSubsetFontForText(`user:${id}`, bytes, text);
    return res ? { font: res.font, safeText: res.safeText } : undefined;
  }

  async getOriginalSubsetFont(id: string | undefined, text: string): Promise<{ font: PDFFont; safeText: string } | undefined> {
    if (!id) return undefined;
    const bytes = this.originalFonts[id];
    if (!bytes || bytes.length === 0) return undefined;
    const res = await this.getSubsetFontForText(`original:${id}`, bytes, text);
    if (!res?.metrics) return undefined;
    return { font: res.font, safeText: res.safeText };
  }

  reportUncovered(text: string, safeText: string): void {
    const covered = new Set(Array.from(safeText));
    for (const ch of text) {
      if (!/\s/.test(ch) && !covered.has(ch)) this.uncovered.add(ch);
    }
  }

  async getStandardFont(name: StandardFonts): Promise<PDFFont> {
    let font = this.standardFonts.get(name);
    if (font) return font;
    font = await this.doc.embedFont(name);
    this.standardFonts.set(name, font);
    return font;
  }

  registerFont(streamId: string, font: PDFFont): string {
    let map = this.streamFontKeys.get(streamId);
    if (!map) {
      map = new Map();
      this.streamFontKeys.set(streamId, map);
    }
    const existing = map.get(font);
    if (existing) return existing;
    const sctx = this.index.streams.get(streamId);
    const usedKeys = new Set(Array.from(map.values()));
    let key = `MFFont${++this.fontSeq}`;
    while (
      sctx?.resources?.lookupMaybe(PDFName.of("Font"), PDFDict)?.has(PDFName.of(key)) ||
      sctx?.addedFonts.has(key) ||
      usedKeys.has(key)
    ) {
      key = `MFFont${++this.fontSeq}`;
    }
    map.set(font, key);
    sctx?.addedFonts.set(key, font.ref as any);
    this.onPageDirty(this.pageNumber);
    return key;
  }

  private standardForRun(run: TextRun | undefined, edit: TextEditSpec): StandardFonts {
    const stdPref = edit.standardFont && !/Symbol|Zapf/.test(edit.standardFont) &&
      Object.values(StandardFonts).includes(edit.standardFont as StandardFonts)
      ? (edit.standardFont as StandardFonts)
      : undefined;
    if (stdPref && (edit.standardFont?.startsWith("Helvetica") || edit.standardFont?.startsWith("Times") || edit.standardFont?.startsWith("Courier"))) {
      return stdPref;
    }
    if (run?.codec.monospace) return run.codec.bold ? StandardFonts.CourierBold : StandardFonts.Courier;
    if (run) {
      if (run.codec.serif) {
        if (run.codec.bold && run.codec.italic) return StandardFonts.TimesRomanBoldItalic;
        if (run.codec.italic) return StandardFonts.TimesRomanItalic;
        return run.codec.bold ? StandardFonts.TimesRomanBold : StandardFonts.TimesRoman;
      }
      return run.codec.bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica;
    }
    return edit.fontKey.startsWith("serif")
      ? (edit.fontKey.endsWith("bold") ? StandardFonts.TimesRomanBold : StandardFonts.TimesRoman)
      : (edit.fontKey.endsWith("bold") ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
  }

  async resolveMissingFont(
    text: string,
    edit: TextEditSpec,
    run: TextRun | undefined,
    allowMissingUserFont = true,
  ): Promise<{ font: PDFFont; safeText: string; source: "standard" | "fallback" }> {
    if (allowMissingUserFont && edit.missingFontId) {
      try {
        const userRes = await this.getUserSubsetFont(edit.missingFontId, text);
        if (userRes && coversAllCharacters(text, userRes.safeText)) {
          return { font: userRes.font, safeText: userRes.safeText, source: "fallback" };
        }
      } catch {
        // A malformed user font must not block the remaining fallback chain.
      }
    }
    if (edit.useOriginalFont !== false && edit.embeddedFontId) {
      try {
        const original = await this.getOriginalSubsetFont(edit.embeddedFontId, text);
        if (original && coversAllCharacters(text, original.safeText)) {
          return { font: original.font, safeText: original.safeText, source: "fallback" };
        }
      } catch {
        // Some embedded subset programs cannot be embedded a second time; use a clean fallback font.
      }
    }
    if (!hasNonLatin(text)) {
      const stdName = this.standardForRun(run, edit);
      try {
        const font = await this.getStandardFont(stdName);
        font.encodeText(text);
        return { font, safeText: text, source: "standard" };
      } catch {
        // Character outside WinAnsi: fall through to bundled font.
      }
    }
    const preferred = edit.fontKey || "sans";
    const keys: TextEditFontKey[] = [
      preferred,
      "sans", "serif", "sans-bold", "serif-bold", "kai", "fangsong",
    ].filter((key, index, all) => all.indexOf(key) === index) as TextEditFontKey[];
    let first: { font: PDFFont; safeText: string } | undefined;
    for (const key of keys) {
      if (!this.fontBytes[key] && !this.pool.fullFontBytes.has(`bundled:${key}`) && !this.options.loadFontBytes) continue;
      const candidate = await this.getBundledSubsetFont(key, text);
      if (!first) first = candidate;
      if (coversAllCharacters(text, candidate.safeText)) {
        return { font: candidate.font, safeText: candidate.safeText, source: "fallback" };
      }
    }
    const normalized = normalizeCompatibilityIdeographs(text);
    if (normalized !== text) {
      if (allowMissingUserFont && edit.missingFontId) {
        try {
          const userRes = await this.getUserSubsetFont(edit.missingFontId, normalized);
          if (userRes && coversAllCharacters(normalized, userRes.safeText)) {
            return { font: userRes.font, safeText: userRes.safeText, source: "fallback" };
          }
        } catch {
        }
      }
      if (edit.useOriginalFont !== false && edit.embeddedFontId) {
        try {
          const original = await this.getOriginalSubsetFont(edit.embeddedFontId, normalized);
          if (original && coversAllCharacters(normalized, original.safeText)) {
            return { font: original.font, safeText: original.safeText, source: "fallback" };
          }
        } catch {
        }
      }
      for (const key of keys) {
        if (!this.fontBytes[key] && !this.pool.fullFontBytes.has(`bundled:${key}`) && !this.options.loadFontBytes) continue;
        const candidate = await this.getBundledSubsetFont(key, normalized);
        if (coversAllCharacters(normalized, candidate.safeText)) {
          return { font: candidate.font, safeText: candidate.safeText, source: "fallback" };
        }
      }
    }
    const bundled = first || await this.getBundledSubsetFont(preferred, text);
    this.reportUncovered(text, bundled.safeText);
    return { font: bundled.font, safeText: bundled.safeText, source: "fallback" };
  }
}

/* ------------------------------------------------------------------ */
/* Encoding text into operators                                        */
/* ------------------------------------------------------------------ */

function splitStyledText(text: string, edit: TextEditSpec, styleOffset: number): { text: string; edit: TextEditSpec }[] {
  const chars = Array.from(text);
  const ranges = (edit.styleRanges || [])
    .map((range) => ({ ...range, start: Math.max(styleOffset, range.start), end: Math.min(styleOffset + chars.length, range.end) }))
    .filter((range) => range.end > range.start)
    .sort((a, b) => a.start - b.start);
  if (ranges.length === 0) return [{ text, edit }];
  const parts: { text: string; edit: TextEditSpec }[] = [];
  let cursor = styleOffset;
  const append = (start: number, end: number, range?: TextStyleRange) => {
    if (end <= start) return;
    const partText = chars.slice(start - styleOffset, end - styleOffset).join("");
    parts.push({
      text: partText,
      edit: range ? {
        ...edit,
        color: range.color ?? edit.color,
        fontKey: range.fontKey ?? edit.fontKey,
        useOriginalFont: range.useOriginalFont ?? edit.useOriginalFont,
        customFontId: "customFontId" in range ? range.customFontId : edit.customFontId,
        missingFontId: "missingFontId" in range ? range.missingFontId : edit.missingFontId,
        standardFont: "standardFont" in range ? range.standardFont : edit.standardFont,
        embeddedFontId: "embeddedFontId" in range ? range.embeddedFontId : edit.embeddedFontId,
        styleRanges: undefined,
      } : edit,
    });
  };
  for (const range of ranges) {
    append(cursor, range.start);
    append(range.start, range.end, range);
    cursor = range.end;
  }
  append(cursor, styleOffset + chars.length);
  return parts;
}

async function buildSequencePart(
  text: string,
  edit: TextEditSpec,
  run: TextRun,
  size: number,
  session: EditSession,
): Promise<LineSequence> {
  const streamId = run.streamId;
  const codec = run.codec;
  const customRes = edit.customFontId ? await session.getUserSubsetFont(edit.customFontId, text).catch(() => undefined) : undefined;
  const useOrigFont = edit.customFontId && !customRes ? edit.useOriginalFont !== false : edit.useOriginalFont !== false && !edit.customFontId;

  const colChanged = edit.color && (
    Math.abs(edit.color.r - run.color.r) > 0.02 ||
    Math.abs(edit.color.g - run.color.g) > 0.02 ||
    Math.abs(edit.color.b - run.color.b) > 0.02
  );
  const colWrap = (inner: string): string => colChanged
    ? `${fmt(edit.color.r)} ${fmt(edit.color.g)} ${fmt(edit.color.b)} rg ${inner} ${fmt(run.color.r)} ${fmt(run.color.g)} ${fmt(run.color.b)} rg`
    : inner;

  const origTz = run.hScale * 100;

  if (!useOrigFont) {
    const fb = customRes
      ? { font: customRes.font, safeText: customRes.safeText }
      : await session.getBundledSubsetFont(edit.fontKey || "sans", text);
    const safeText = fb.safeText;
    session.reportUncovered(text, safeText);
    if (!safeText) return { ops: "<> Tj", widthText: 0, usedFallback: false, missingCount: 0, fontSource: "fallback", fontName: fb.font.name };
    const key = session.registerFont(streamId, fb.font);
    const hex = fb.font.encodeText(safeText).toString();
    const widthText = (fb.font.widthOfTextAtSize(safeText, size) + (run.charSpace || 0) * Array.from(safeText).length) * run.hScale;
    return {
      ops: colWrap(`/${key} ${fmt(size)} Tf ${hex} Tj /${run.fontName} ${fmt(run.fontSize)} Tf`),
      widthText,
      usedFallback: true,
      missingCount: 0,
      fontSource: "fallback",
      fontName: fb.font.name,
    };
  }

  const groups: { orig: boolean; text: string; bytes: number[] }[] = [];
  // Word-aware segmentation: never switch fonts in the middle of a Latin word.
  const units: string[] = [];
  const tokenRe = /[A-Za-z0-9_'’\-]+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|[^A-Za-z0-9_'’\-]/gu;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(text)) !== null) units.push(m[0]);
  for (const unit of units) {
    const chars = Array.from(unit);
    const flags = chars.map((ch) => codec.encode(ch).missing.length === 0);
    const unitAllOk = flags.every(Boolean);
    if (unitAllOk || chars.length === 1) {
      const ok = unitAllOk;
      const bytes: number[] = [];
      for (const ch of chars) for (const b of codec.encode(ch).bytes) bytes.push(b);
      const last = groups[groups.length - 1];
      if (chars.length === 1 && last && last.orig === ok) {
        last.text += unit;
        for (const b of bytes) last.bytes.push(b);
      } else {
        groups.push({ orig: ok, text: unit, bytes });
      }
    } else {
      // Mixed-coverage word or CJK cluster: keep the whole edited cluster on one fallback font.
      const bytes: number[] = [];
      let canOrig = true;
      for (const ch of chars) {
        const enc = codec.encode(ch);
        if (enc.missing.length > 0) { canOrig = false; break; }
        for (const b of enc.bytes) bytes.push(b);
      }
      if (canOrig) {
        groups.push({ orig: true, text: unit, bytes });
        continue;
      }
      const last = groups[groups.length - 1];
      if (last && !last.orig) last.text += unit;
      else groups.push({ orig: false, text: unit, bytes: [] });
    }
  }

  const ops: string[] = [];
  let widthText = 0;
  let usedFallback = false;
  let hasOrig = false;
  let fallbackOnlyStandard = true;
  let missingCount = 0;
  let lastFontName = codec.baseFont;
  let lastTag: string | null = null;
  let currentTz = origTz;

  const switchFont = (res: string, tfSize: number, tz: number) => {
    const tag = `${res}@${fmt(tfSize)}@${fmt(tz)}`;
    if (lastTag !== tag) {
      ops.push(`/${res} ${fmt(tfSize)} Tf`);
      if (Math.abs(tz - currentTz) > 0.05) {
        ops.push(`${fmt(tz)} Tz`);
        currentTz = tz;
      }
      lastTag = tag;
    }
  };

  const pureOnly = groups.every((g) => g.orig);
  if (pureOnly) {
    const allBytes = new Uint8Array(groups.reduce((s, g) => s + g.bytes.length, 0));
    let off = 0;
    for (const g of groups) {
      allBytes.set(g.bytes, off);
      off += g.bytes.length;
    }
    widthText = measureOriginalCodeWidth(run, allBytes, size);
    const sizeChanged = Math.abs(size - run.fontSize) > 0.01;
    ops.push(`/${run.fontName} ${fmt(size)} Tf`);
    ops.push(`${toHex(allBytes)} Tj`);
    if (sizeChanged) ops.push(`/${run.fontName} ${fmt(run.fontSize)} Tf`);
    return {
      ops: colWrap(ops.join(" ")),
      widthText,
      usedFallback: false,
      missingCount: 0,
      fontSource: "embedded",
      fontName: codec.baseFont,
      pureBytes: !sizeChanged && !colChanged ? allBytes : undefined,
      size,
    };
  }

  for (const g of groups) {
    if (g.orig) {
      hasOrig = true;
      switchFont(run.fontName, size, origTz);
      const bytes = new Uint8Array(g.bytes);
      ops.push(`${toHex(bytes)} Tj`);
      widthText += measureOriginalCodeWidth(run, bytes, size);
    } else {
      usedFallback = true;
      const fb = await session.resolveMissingFont(g.text, edit, run, true);
      if (fb.source !== "standard") fallbackOnlyStandard = false;
      const safeText = fb.safeText;
      if (safeText) {
        const key = session.registerFont(streamId, fb.font);
        const nChars = Math.max(1, Array.from(safeText).length);
        const fbAdvance = fb.font.widthOfTextAtSize(safeText, size) * run.hScale;
        const origAvgAdvance = run.codes.length > 0 ? run.textWidth / run.codes.length : size * 0.5 * run.hScale;
        const fbAvgAdvance = fbAdvance / nChars;
        const rawTz = fbAvgAdvance > 0.1 ? (origAvgAdvance / fbAvgAdvance) * 100 : origTz;
        const tz = Math.abs(rawTz - origTz) >= 3 && !run.codec.monospace
          ? Math.max(origTz * 0.82, Math.min(origTz * 1.22, rawTz))
          : origTz;
        switchFont(key, size, tz);
        ops.push(`${fb.font.encodeText(safeText).toString()} Tj`);
        widthText += fbAdvance + (run.charSpace || 0) * nChars * run.hScale;
        lastFontName = fb.font.name;
      }
      missingCount += Array.from(g.text).length;
    }
  }

  // Restore original font (and horizontal scale) so following operators in the same BT keep their style.
  if (usedFallback || size !== run.fontSize) {
    ops.push(`/${run.fontName} ${fmt(run.fontSize)} Tf`);
    if (Math.abs(currentTz - origTz) > 0.05) ops.push(`${fmt(origTz)} Tz`);
  }
  const fontSource: LineSequence["fontSource"] = !usedFallback
    ? "embedded"
    : hasOrig ? "fallback" : fallbackOnlyStandard ? "standard" : "fallback";
  return {
    ops: colWrap(ops.join(" ") || "<> Tj"),
    widthText,
    usedFallback,
    missingCount,
    fontSource,
    fontName: usedFallback ? lastFontName : codec.baseFont,
  };
}

async function buildSequence(
  text: string,
  edit: TextEditSpec,
  run: TextRun,
  size: number,
  session: EditSession,
  styleOffset = 0,
): Promise<LineSequence> {
  const styledParts = splitStyledText(text, edit, styleOffset);
  if (styledParts.length === 1) return buildSequencePart(styledParts[0].text, styledParts[0].edit, run, size, session);
  const sequences: LineSequence[] = [];
  for (const part of styledParts) {
    if (part.text) sequences.push(await buildSequencePart(part.text, part.edit, run, size, session));
  }
  const anyFallback = sequences.some((seq) => seq.usedFallback);
  const hasOriginal = sequences.some((seq) => !seq.usedFallback);
  const standardOnly = sequences.every((seq) => !seq.usedFallback || seq.fontSource !== "fallback");
  return {
    ops: sequences.map((seq) => seq.ops).join(" ") || "<> Tj",
    widthText: sequences.reduce((sum, seq) => sum + seq.widthText, 0),
    usedFallback: anyFallback,
    missingCount: sequences.reduce((sum, seq) => sum + seq.missingCount, 0),
    fontSource: !anyFallback ? "embedded" : hasOriginal ? "fallback" : standardOnly ? "standard" : "fallback",
    fontName: sequences[sequences.length - 1]?.fontName ?? run.codec.baseFont,
  };
}

async function prepareForRun(
  edit: TextEditSpec,
  run: TextRun,
  session: EditSession,
): Promise<PreparedEdit> {
  const visualScale = run.fontSize > 0 && run.visualFontSize > 0 ? run.visualFontSize / run.fontSize : 1;
  let size = edit.customFontSize && edit.customFontSize > 0
    ? edit.customFontSize / visualScale
    : run.fontSize || edit.fontSize || 12;
  const scaleX = Math.hypot(run.base[0], run.base[1]) || 1;
  const availTextWidth = Math.max(4, edit.bounds.x1 - edit.bounds.x0) / scaleX;

  let lines: string[];
  if (edit.wrap) {
    lines = wrapTextSync(edit.newText ?? "", size, run, availTextWidth);
    if (edit.autoShrink) {
      let guard = 0;
      while (guard++ < 8 && size > 4) {
        const tooWide = lines.some((l) => measureApproxWidth(l, size, run) > availTextWidth + 0.5);
        if (!tooWide) break;
        size = Math.max(4, size * 0.92);
        lines = wrapTextSync(edit.newText ?? "", size, run, availTextWidth);
      }
    }
  } else {
    lines = (edit.newText ?? "").split(/\r?\n/);
    if (lines.length === 0) lines = [""];
    if (edit.autoShrink && lines.length === 1 && lines[0]) {
      const natural = measureApproxWidth(lines[0], size, run);
      const limit = Math.max(run.textWidth, availTextWidth);
      if (natural > limit && natural > 0) size = Math.max(4, size * (limit / natural));
    }
  }

  const sequences: LineSequence[] = [];
  let lineSearchStart = 0;
  for (const line of lines) {
    const lineStart = edit.newText.indexOf(line, lineSearchStart);
    const safeLineStart = lineStart >= 0 ? lineStart : lineSearchStart;
    const styleOffset = Array.from(edit.newText.slice(0, safeLineStart)).length;
    lineSearchStart = safeLineStart + line.length + 1;
    sequences.push(
      line
        ? await buildSequence(line, edit, run, size, session, styleOffset)
        : { ops: "<> Tj", widthText: 0, usedFallback: false, missingCount: 0, fontSource: "embedded", fontName: run.codec.baseFont },
    );
  }

  const anyFallback = sequences.some((s) => s.usedFallback);
  const hasOrigCovered = lines.some((l) => {
    for (const ch of l) if (run.codec.canEncodeChar(ch)) return true;
    return false;
  });
  const fallbackNames = sequences.filter((s) => s.usedFallback).map((s) => s.fontName);
  const fontName = anyFallback ? fallbackNames[0] || run.codec.baseFont : run.codec.baseFont;
  const fontSource: TextEditResult["fontSource"] = !anyFallback
    ? "embedded"
    : hasOrigCovered
      ? "mixed"
      : sequences.every((s) => s.fontSource !== "fallback") ? "standard" : "fallback";

  return {
    lines,
    sequences,
    size,
    anyFallback,
    missingCount: sequences.reduce((s, x) => s + x.missingCount, 0),
    fontSource,
    fontName,
  };
}

/* ------------------------------------------------------------------ */
/* Resources and standalone operators                                  */
/* ------------------------------------------------------------------ */

function buildStreamResources(doc: PDFDocument, sctx: StreamContext): PDFRef {
  const baseRes = sctx.resources;
  const res = baseRes ? baseRes.clone() : (doc.context.obj({}) as PDFDict);
  if (sctx.addedFonts.size > 0) {
    const origFont = baseRes?.lookupMaybe(PDFName.of("Font"), PDFDict);
    const fontDict = origFont ? origFont.clone() : (doc.context.obj({}) as PDFDict);
    for (const [key, ref] of sctx.addedFonts.entries()) fontDict.set(PDFName.of(key), ref as any);
    res.set(PDFName.of("Font"), doc.context.register(fontDict));
  }
  if (sctx.addedXObjects.size > 0) {
    const origX = baseRes?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    const xDict = origX ? origX.clone() : (doc.context.obj({}) as PDFDict);
    for (const [key, ref] of sctx.addedXObjects.entries()) xDict.set(PDFName.of(key), ref);
    res.set(PDFName.of("XObject"), doc.context.register(xDict));
  }
  return doc.context.register(res);
}


function buildCoverPolygonOps(edit: TextEditSpec): string {
  const t = edit.viewportTransform;
  const p0 = viewportToUserPoint(t, edit.bounds.x0, edit.bounds.y0);
  const p1 = viewportToUserPoint(t, edit.bounds.x1, edit.bounds.y0);
  const p2 = viewportToUserPoint(t, edit.bounds.x1, edit.bounds.y1);
  const p3 = viewportToUserPoint(t, edit.bounds.x0, edit.bounds.y1);
  const c = edit.coverColor;
  return `q ${fmt(c.r)} ${fmt(c.g)} ${fmt(c.b)} rg ${fmt(p0.x)} ${fmt(p0.y)} m ${fmt(p1.x)} ${fmt(p1.y)} l ${fmt(p2.x)} ${fmt(p2.y)} l ${fmt(p3.x)} ${fmt(p3.y)} l h f Q`;
}

async function buildCoverImageOps(
  doc: PDFDocument,
  edit: TextEditSpec,
  pageCtx: StreamContext | undefined,
  seqSeed: number,
): Promise<{ ops: string; key: string } | null> {
  if (!edit.coverImage || !pageCtx) return null;
  const img = edit.coverImage;
  const pdfImage = img.imageMime === "image/jpeg" ? await doc.embedJpg(img.imageBytes) : await doc.embedPng(img.imageBytes);
  let n = seqSeed;
  let key = `MFCover${n}`;
  while (pageCtx.addedXObjects.has(key) || pageCtx.resources?.lookupMaybe(PDFName.of("XObject"), PDFDict)?.has(PDFName.of(key))) {
    key = `MFCover${++n}`;
  }
  pageCtx.addedXObjects.set(key, pdfImage.ref as any);

  const t = edit.viewportTransform;
  const b = img.bounds;
  const uBL = viewportToUserPoint(t, b.x0, b.y1);
  const uBR = viewportToUserPoint(t, b.x1, b.y1);
  const uTL = viewportToUserPoint(t, b.x0, b.y0);
  const a = uBR.x - uBL.x;
  const bb = uBR.y - uBL.y;
  const c = uTL.x - uBL.x;
  const d = uTL.y - uBL.y;
  const e = uBL.x;
  const f = uBL.y;
  return { ops: `q ${fmt(a)} ${fmt(bb)} ${fmt(c)} ${fmt(d)} ${fmt(e)} ${fmt(f)} cm /${key} Do Q`, key };
}

async function buildStandaloneText(
  edit: TextEditSpec,
  session: EditSession,
): Promise<{ ops: string; lines: string[]; fontSize: number; fontName: string; fontSource: TextEditResult["fontSource"] }> {
  const fontSizePt = edit.customFontSize && edit.customFontSize > 0 ? edit.customFontSize : edit.fontSize || 12;
  const t = edit.viewportTransform;
  const p0 = viewportToUserPoint(t, edit.anchorX, edit.baselineY);
  const p1 = viewportToUserPoint(t, edit.anchorX + 1, edit.baselineY);
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const scaleLen = Math.hypot(dx, dy) || 1;
  let ux = dx / scaleLen;
  let uy = dy / scaleLen;
  if (edit.angle && Number.isFinite(edit.angle)) {
    const rad = (edit.angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rx = ux * cos - uy * sin;
    const ry = ux * sin + uy * cos;
    ux = rx;
    uy = ry;
  }
  const sizeTf = fontSizePt * scaleLen;

  const fullText = edit.newText ?? "";
  const resolveStandaloneFont = async (text: string, partEdit: TextEditSpec) => {
    const customRes = partEdit.customFontId
      ? await session.getUserSubsetFont(partEdit.customFontId, text).catch(() => undefined)
      : undefined;
    if (customRes) {
      session.reportUncovered(text, customRes.safeText);
      return { font: customRes.font, safeText: customRes.safeText, source: "fallback" as const };
    }
    return session.resolveMissingFont(text, partEdit, undefined);
  };
  const resolvedFont = await resolveStandaloneFont(fullText, edit);
  const fbFont = resolvedFont.font;
  let effectiveLines = (edit.newText ?? "").split(/\r?\n/);
  if (effectiveLines.length === 0) effectiveLines = [""];
  const lineStepUser = fontSizePt * 1.28 * scaleLen;

  if (edit.wrap) {
    effectiveLines = wrapWithPdfFont(edit.newText ?? "", fontSizePt, fbFont, Math.max(8, (edit.bounds.x1 - edit.bounds.x0) / scaleLen));
  }

  const blocks: string[] = [];
  let lineSearchStart = 0;
  for (let i = 0; i < effectiveLines.length; i++) {
    const line = effectiveLines[i];
    if (!line) continue;
    const lineStart = fullText.indexOf(line, lineSearchStart);
    const safeLineStart = lineStart >= 0 ? lineStart : lineSearchStart;
    const styleOffset = Array.from(fullText.slice(0, safeLineStart)).length;
    lineSearchStart = safeLineStart + line.length + 1;
    const styledParts = splitStyledText(line, edit, styleOffset);
    const segments: { safeText: string; font: PDFFont; color: { r: number; g: number; b: number } }[] = [];
    for (const part of styledParts) {
      if (!part.text) continue;
      const resolved = styledParts.length === 1 && part.edit === edit
        ? resolvedFont
        : await resolveStandaloneFont(part.text, part.edit);
      const safeText = resolved.safeText;
      if (safeText) segments.push({ safeText, font: resolved.font, color: part.edit.color });
    }
    if (segments.length === 0) continue;
    const naturalLineWidth = segments.reduce((sum, segment) => sum + segment.font.widthOfTextAtSize(segment.safeText, sizeTf), 0);
    const targetUserWidth = edit.targetWidth && edit.targetWidth > 0 ? edit.targetWidth * scaleLen : 0;
    let tz = edit.hScale && edit.hScale > 0 ? edit.hScale : 100;
    if (!edit.hScale && targetUserWidth > 0 && naturalLineWidth > 0) {
      tz = Math.max(75, Math.min(135, (targetUserWidth / naturalLineWidth) * 100));
    }
    let shift = 0;
    if (edit.align === "center") shift = (Math.max(0, (edit.bounds.x1 - edit.bounds.x0) * scaleLen) - naturalLineWidth * (tz / 100)) / 2;
    else if (edit.align === "right") shift = Math.max(0, (edit.bounds.x1 - edit.bounds.x0) * scaleLen) - naturalLineWidth * (tz / 100);
    const localY = -i * lineStepUser;
    const tzOp = Math.abs(tz - 100) > 0.05 ? ` ${fmt(tz)} Tz` : "";
    for (const segment of segments) {
      const key = session.registerFont("page", segment.font);
      const col = segment.color || { r: 0.1, g: 0.1, b: 0.1 };
      const ox = p0.x + ux * shift - uy * localY;
      const oy = p0.y + uy * shift + ux * localY;
      const mat = `${fmt(ux)} ${fmt(uy)} ${fmt(-uy)} ${fmt(ux)} ${fmt(ox)} ${fmt(oy)}`;
      blocks.push(
        `q ${fmt(col.r)} ${fmt(col.g)} ${fmt(col.b)} rg BT /${key} ${fmt(sizeTf)} Tf 0 Tr${tzOp} ${mat} Tm ${segment.font.encodeText(segment.safeText).toString()} Tj ET Q`,
      );
      shift += segment.font.widthOfTextAtSize(segment.safeText, sizeTf) * (tz / 100);
    }
  }
  return {
    ops: blocks.join("\n"),
    lines: effectiveLines,
    fontSize: fontSizePt,
    fontName: fbFont.name,
    fontSource: resolvedFont.source,
  };
}

function wrapWithPdfFont(text: string, size: number, font: PDFFont, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    if (!para) {
      out.push("");
      continue;
    }
    let current = "";
    for (const ch of para) {
      if (current && font.widthOfTextAtSize(current + ch, size) > maxWidth) {
        const sp = current.lastIndexOf(" ");
        if (sp > 0 && /[A-Za-z0-9]/.test(ch)) {
          out.push(current.slice(0, sp));
          current = current.slice(sp + 1) + ch;
        } else {
          out.push(current);
          current = ch;
        }
      } else {
        current += ch;
      }
    }
    out.push(current);
  }
  return out.length ? out : [""];
}

/* ------------------------------------------------------------------ */
/* Per-run diff allocation & patching                                  */
/* ------------------------------------------------------------------ */

interface RunRequest {
  c0: number;
  c1: number;
  newText: string;
}

function buildRunRequests(
  spans: { run: TextRun; c0: number; c1: number }[],
  newText: string,
): Map<string, { span: { run: TextRun; c0: number; c1: number }; req: RunRequest }> {
  const spanTexts = spans.map((sp) => {
    const { bStart, bEnd } = byteRangeOfCodes(sp.run, sp.c0, sp.c1);
    return Array.from(sp.run.codec.decodeBytes(sp.run.bytes.subarray(bStart, bEnd)));
  });
  const globalCps: string[] = [];
  const spanStartCp: number[] = [];
  const spanCodeCp0: number[][] = [];

  spans.forEach((sp, si) => {
    spanStartCp[si] = globalCps.length;
    globalCps.push(...spanTexts[si]);
    const cps = spanTexts[si];
    // Map each code inside selected span to its cp index within spanTexts[si] (monotonic).
    const c0s: number[] = [];
    let cursor = 0;
    const fullSlice = spanTexts[si].join("");
    const u16ToCp = new Map<number, number>();
    let u = 0;
    for (let k = 0; k < cps.length; k++) {
      u16ToCp.set(u, k);
      u += cps[k].length;
    }
    u16ToCp.set(fullSlice.length, cps.length);
    for (let ci = sp.c0; ci < sp.c1; ci++) {
      const localCodeIdx = ci - sp.c0;
      void localCodeIdx;
      const off = sp.run.codeCharStart[ci] - sp.run.codeCharStart[sp.c0];
      void off;
      c0s.push(0);
    }
    // Simpler exact mapping: decode each selected code individually for its cp length.
    c0s.length = 0;
    let cpCursor = 0;
    for (let ci = sp.c0; ci < sp.c1; ci++) {
      const b0 = sp.run.codes[ci].byteOffset;
      const b1 = b0 + sp.run.codes[ci].byteLength;
      const txt = sp.run.codec.decodeBytes(sp.run.bytes.subarray(b0, b1));
      c0s.push(spanStartCp[si] + cpCursor);
      cpCursor += Array.from(txt).length;
    }
    spanCodeCp0[si] = c0s;
  });

  const bCps = Array.from(newText);
  const hunks = computeEditHunks(globalCps, bCps);
  const reqsBySpan = new Map<number, RunRequest[]>();
  const addReq = (si: number, req: RunRequest) => {
    const list = reqsBySpan.get(si) || [];
    list.push(req);
    reqsBySpan.set(si, list);
  };

  for (const h of hunks) {
    if (h.a1 > h.a0) {
      const affected: { si: number; c0: number; c1: number }[] = [];
      for (let si = 0; si < spans.length; si++) {
        const sp = spans[si];
        const c0s = spanCodeCp0[si];
        let first = -1;
        let last = -1;
        for (let k = 0; k < c0s.length; k++) {
          const cp0 = c0s[k];
          const cp1 = k + 1 < c0s.length ? c0s[k + 1] : spanStartCp[si] + spanTexts[si].length;
          const hi = Math.max(cp1, cp0);
          if (hi > h.a0 && cp0 < h.a1) {
            if (first < 0) first = sp.c0 + k;
            last = sp.c0 + k + 1;
          }
        }
        if (first >= 0) affected.push({ si, c0: first, c1: last });
      }
      if (affected.length === 0 && spans.length > 0) {
        addReq(0, { c0: spans[0].c1, c1: spans[0].c1, newText: h.text });
        continue;
      }
      affected.forEach((a, idx) => {
        addReq(a.si, { c0: a.c0, c1: a.c1, newText: idx === 0 ? h.text : "" });
      });
    } else {
      // Pure insertion: prefer the span whose range contains the point; at a boundary prefer the later span (next char's font).
      if (spans.length === 0) continue;
      let targetSi = spans.length - 1;
      let insLocalIdx = spanCodeCp0[targetSi].length;
      for (let si = 0; si < spans.length; si++) {
        const endCp = spanStartCp[si] + spanTexts[si].length;
        if (h.a0 < endCp || (si === spans.length - 1 && h.a0 <= endCp)) {
          targetSi = si;
          const localPoint = h.a0 - spanStartCp[si];
          const c0s = spanCodeCp0[si];
          let idx = c0s.length;
          for (let k = 0; k < c0s.length; k++) {
            if (c0s[k] - spanStartCp[si] >= localPoint) { idx = k; break; }
          }
          insLocalIdx = idx;
          break;
        }
      }
      const sp = spans[targetSi];
      const codePos = sp.c0 + Math.max(0, Math.min(spanCodeCp0[targetSi].length, insLocalIdx));
      addReq(targetSi, { c0: codePos, c1: codePos, newText: h.text });
    }
  }

  const out = new Map<number, { span: { run: TextRun; c0: number; c1: number }; req: RunRequest }>();
  for (const [si, list] of reqsBySpan.entries()) {
    const sp = spans[si];
    const run = sp.run;
    const sorted = list.sort((a, b) => a.c0 - b.c0 || a.c1 - b.c1);
    let merged: RunRequest;
    if (sorted.length === 1) {
      merged = sorted[0];
    } else {
      const mc0 = Math.max(sp.c0, sorted[0].c0);
      const mc1 = Math.min(sp.c1, sorted.reduce((mx, r) => Math.max(mx, r.c1), sorted[sorted.length - 1].c1));
      let textOut = "";
      let curCode = mc0;
      for (const req of sorted) {
        const rStart = Math.min(mc1, Math.max(mc0, req.c0));
        const rEnd = Math.min(mc1, Math.max(rStart, req.c1));
        if (rStart > curCode) {
          const { bStart, bEnd } = byteRangeOfCodes(run, curCode, rStart);
          textOut += run.codec.decodeBytes(run.bytes.subarray(bStart, bEnd));
        }
        textOut += req.newText;
        curCode = Math.max(curCode, rEnd);
      }
      if (mc1 > curCode) {
        const { bStart, bEnd } = byteRangeOfCodes(run, curCode, mc1);
        textOut += run.codec.decodeBytes(run.bytes.subarray(bStart, bEnd));
      }
      merged = { c0: mc0, c1: mc1, newText: textOut };
    }
    out.set(si, { span: sp, req: merged });
  }
  const byRunId = new Map<string, { span: { run: TextRun; c0: number; c1: number }; req: RunRequest }>();
  for (const v of out.values()) byRunId.set(v.span.run.id, v);
  return byRunId;
}

function patchRunSliceMinimal(
  run: TextRun,
  c0: number,
  c1: number,
  seq: LineSequence,
  pushPatch: (start: number, end: number, text: string) => void,
  lineBreaks: boolean,
): void {
  const { bStart, bEnd } = byteRangeOfCodes(run, c0, c1);
  const originalSliceWidth = cursorAtCode(run, c1) - cursorAtCode(run, c0);
  const mustAnchorSuffix = c1 < run.codes.length && Math.abs(seq.widthText - originalSliceWidth) > 0.01;
  if (seq.pureBytes && !lineBreaks && !mustAnchorSuffix) {
    let chosen: StringElementSpan | undefined;
    let lastIdx = -1;
    if (c0 === c1) {
      // Pure insertion: pick ONE containing token, preferring interior; at a token boundary stay in preceding token so TJ kern numbers are untouched.
      for (let i = 0; i < run.stringElements.length; i++) {
        const se = run.stringElements[i];
        const seEnd = se.byteStartInRun + se.byteLength;
        if (se.byteStartInRun < bStart && bStart < seEnd) { chosen = se; lastIdx = i; break; }
        if (bStart === seEnd) { chosen = se; lastIdx = i; }
      }
      if (!chosen && run.stringElements.length > 0) {
        if (bStart === 0) { chosen = run.stringElements[0]; lastIdx = 0; }
        else { chosen = run.stringElements[run.stringElements.length - 1]; lastIdx = run.stringElements.length - 1; }
      }
      if (chosen) {
        const pre = run.bytes.subarray(chosen.byteStartInRun, bStart);
        const post = run.bytes.subarray(bStart, chosen.byteStartInRun + chosen.byteLength);
        pushPatch(chosen.tokenStart, chosen.tokenEnd, toHex(concatBytes([pre, seq.pureBytes, post])));
        return;
      }
    } else {
      let firstSe: StringElementSpan | undefined;
      let lastSe: StringElementSpan | undefined;
      for (const se of run.stringElements) {
        const seEnd = se.byteStartInRun + se.byteLength;
        if (se.byteStartInRun < bEnd && seEnd > bStart) {
          if (!firstSe) firstSe = se;
          lastSe = se;
        }
      }
      if (firstSe && lastSe) {
        const pre = run.bytes.subarray(firstSe.byteStartInRun, bStart);
        const post = run.bytes.subarray(bEnd, lastSe.byteStartInRun + lastSe.byteLength);
        pushPatch(firstSe.tokenStart, lastSe.tokenEnd, toHex(concatBytes([pre, seq.pureBytes, post])));
        return;
      }
    }
  }

  // Operator-level replacement without Tm so text line matrix (tlm) stays untouched for following T*/' operators.
  const prefix = run.bytes.subarray(0, bStart);
  const suffix = run.bytes.subarray(bEnd);
  const origFontSize = run.fontSize || 12;
  const th = run.hScale || 1;
  const kernAdjust = (deltaCursor: number): string => {
    if (Math.abs(deltaCursor) < 0.01) return "";
    const n = (-deltaCursor / (origFontSize * th)) * 1000;
    return `[${fmt(n)}] TJ`;
  };

  const pieces: string[] = [];
  if (run.isQuote !== 0) {
    pieces.push(run.isQuote === 1 ? "T* " : `${fmt(run.quoteAw ?? 0)} Tw ${fmt(run.quoteAc ?? 0)} Tc T* `);
  }
  // Ensure base font/size for prefix and positioning adjustments.
  pieces.push(`/${run.fontName} ${fmt(origFontSize)} Tf`);
  let currentCursor = cursorAtCode(run, 0);
  if (prefix.length > 0) {
    pieces.push(`${toHex(prefix)} Tj`);
    currentCursor += measureOriginalCodeWidth(run, prefix, origFontSize);
  }
  const prefixTarget = cursorAtCode(run, c0);
  const shift1 = kernAdjust(prefixTarget - currentCursor);
  if (shift1) pieces.push(shift1);
  if (seq.ops) {
    pieces.push(seq.ops);
    currentCursor = prefixTarget + seq.widthText;
  }
  if (suffix.length > 0) {
    // Keep the suffix anchored; only move it right when a longer replacement would overlap it.
    const desiredCursor = Math.max(cursorAtCode(run, c1), prefixTarget + seq.widthText);
    pieces.push(`/${run.fontName} ${fmt(origFontSize)} Tf`);
    const suffixShift = desiredCursor - currentCursor;
    if (Math.abs(suffixShift) >= 0.01) {
      const adjustment = (-suffixShift / (origFontSize * th)) * 1000;
      pieces.push(`[${fmt(adjustment)} ${toHex(suffix)}] TJ`);
    } else {
      pieces.push(`${toHex(suffix)} Tj`);
    }
  }
  pushPatch(run.operandStart, run.opEnd, pieces.join(" ") || "<> Tj");
}

/* ------------------------------------------------------------------ */
/* Main entry                                                          */
/* ------------------------------------------------------------------ */

export async function applyTextEdits(
  pdfBytes: Uint8Array,
  edits: TextEditSpec[],
  fontBytes: Partial<Record<TextEditFontKey, Uint8Array>>,
  originalFonts: Record<string, Uint8Array> = {},
  images: ImageEditSpec[] = [],
  options: TextEditRuntimeOptions = {},
): Promise<ApplyTextEditsResult> {
  if (edits.length === 0 && images.length === 0) throw new AppError("还没有任何修改。", "NO_EDITS");
  const doc = await loadPdf(pdfBytes);
  doc.registerFontkit(fontkit);
  const pages = doc.getPages();
  const results: TextEditResult[] = new Array(edits.length);
  let removedOpsTotal = 0;
  const pool = new FontPool();

  const byPage = new Map<number, number[]>();
  edits.forEach((edit, index) => {
    const list = byPage.get(edit.pageNumber) ?? [];
    list.push(index);
    byPage.set(edit.pageNumber, list);
  });

  for (const [pageNumber, indices] of byPage.entries()) {
    const page = pages[pageNumber];
    if (!page) {
      for (const i of indices) {
        results[i] = { index: i, page: pageNumber, mode: "failed", message: "页面不存在", lines: [], fontSize: edits[i].fontSize };
      }
      continue;
    }

    const pIndex = indexPageTextObjects(doc, page);
    let dirty = false;
    let removedOnPage = 0;
    const onDirty = () => { dirty = true; };
    const session = new EditSession(doc, pIndex, fontBytes, originalFonts, options, onDirty, pageNumber, pool);
    const pageTrailer: string[] = [];
    let coverSeq = 1;

    const claimedRuns = new Set<string>();
    const editTargetsUser = new Map<number, TextBounds>();
    for (const idx of indices) {
      editTargetsUser.set(idx, viewportRectToUserBounds(edits[idx].viewportTransform, edits[idx].sourceBounds ?? edits[idx].bounds));
    }

    const matchRunsForEdit = (edit: TextEditSpec, targetUser: TextBounds): TextRun[] => {
      let runs: TextRun[] = [];
      if (edit.runIds && edit.runIds.length > 0) {
        const idSet = new Set(edit.runIds);
        runs = pIndex.runs.filter((r) => idSet.has(r.id) && !claimedRuns.has(r.id));
      }
      if (runs.length === 0) {
        const candidates = pIndex.runs
          .filter((r) => !claimedRuns.has(r.id))
          .map((r) => ({ r, score: runMatchScore(r, targetUser, edit.originalText) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score);
        const primary = candidates[0]?.r;
        if (primary) {
          const dir = primary.direction;
          const spanLen = Math.max(
            Math.hypot(targetUser.x1 - targetUser.x0, targetUser.y1 - targetUser.y0),
            primary.textWidth * (Math.hypot(primary.base[0], primary.base[1]) || 1),
          );
          const pad = Math.max(primary.visualFontSize * 0.45, 2);
          runs = candidates
            .map((c) => c.r)
            .filter((r) => {
              const relX = r.baselineStart.x - primary.baselineStart.x;
              const relY = r.baselineStart.y - primary.baselineStart.y;
              const along = relX * dir.x + relY * dir.y;
              const runHalf = (r.textWidth * (Math.hypot(r.base[0], r.base[1]) || 1)) / 2;
              const centerAlong = along + runHalf;
              const perp = Math.abs(-relX * dir.y + relY * dir.x);
              return perp <= Math.max(primary.visualFontSize * 0.65, 2) &&
                (centerAlong >= -pad || along + runHalf * 2 >= -pad) && centerAlong <= spanLen + pad;
            });
        }
      }
      return runs;
    };

    const sortRunsAlongLine = (runs: TextRun[], dir: { x: number; y: number }): TextRun[] => {
      const origin = runs[0].baselineStart;
      return [...runs].sort((a, b) => {
        const ax = (a.baselineStart.x - origin.x) * dir.x + (a.baselineStart.y - origin.y) * dir.y;
        const bx = (b.baselineStart.x - origin.x) * dir.x + (b.baselineStart.y - origin.y) * dir.y;
        return ax - bx;
      });
    };

    const pushPatch = (streamId: string, start: number, end: number, text: string) => {
      const sctx = pIndex.streams.get(streamId);
      if (!sctx) return;
      sctx.patches.push({ start, end, text });
      dirty = true;
    };

    // Compute assignments for non-cover replacement edits.
    const assignments = new Map<number, { run: TextRun; c0: number; c1: number }[]>();
    for (const idx of indices) {
      const edit = edits[idx];
      if (edit.mode === "insert" || edit.forceCover) continue;
      const targetUser = editTargetsUser.get(idx)!;
      const matchedRuns = matchRunsForEdit(edit, targetUser);
      if (matchedRuns.length === 0) continue;
      const runs = sortRunsAlongLine(matchedRuns, matchedRuns[0].direction);
      const spans: { run: TextRun; c0: number; c1: number }[] = [];
      for (const r of runs) {
        const { c0, c1 } = runCodeRangeForTarget(r, targetUser);
        if (c1 > c0 || r.codes.length === 0) {
          spans.push({ run: r, c0, c1 });
          claimedRuns.add(r.id);
        }
      }
      if (spans.length > 0) assignments.set(idx, spans);
    }

    const clearedInvisibleIds = new Set<string>();

    for (const idx of indices) {
      const edit = edits[idx];
      const spans = assignments.get(idx);
      const isReplace = edit.mode !== "insert" && !edit.forceCover;

      if (isReplace && spans && spans.length > 0) {
        try {
          const primary = spans[0].run;
          const beforeUnc = new Set(session.uncovered);
          // Route invisible OCR layer text to cover path so visible pixels actually change.
          if (isInvisibleRun(primary)) {
            for (const sp of spans) {
              const r = sp.run;
              if (clearedInvisibleIds.has(r.id)) continue;
              clearedInvisibleIds.add(r.id);
              if (r.opName === "TJ") pushPatch(r.streamId, r.operandStart, r.opEnd, "<> Tj");
              else pushPatch(r.streamId, r.stringTokenStart, r.stringTokenEnd, "<>");
              removedOnPage++;
            }
            const trailer = await buildStandaloneText({ ...edit, forceCover: true }, session);
            const coverImg = await buildCoverImageOps(doc, edit, pIndex.streams.get("page"), coverSeq++);
            if (coverImg) pageTrailer.push(coverImg.ops);
            else pageTrailer.push(buildCoverPolygonOps(edit));
            pageTrailer.push(trailer.ops);
            dirty = true;
            const unc = Array.from(session.uncovered).filter((c) => !beforeUnc.has(c));
            results[idx] = {
              index: idx,
              page: pageNumber,
              mode: "cover",
              message: "原文位于不可见 OCR 文字层（Tr 3），已在背景图上重写可见文字并同步移除旧隐藏文本",
              lines: trailer.lines,
              fontSize: trailer.fontSize,
              fontName: trailer.fontName,
              fontSource: trailer.fontSource,
              uncoveredChars: unc.length > 0 ? unc : undefined,
            };
            continue;
          }

          const hasPositionOffset = Math.abs(edit.offsetX ?? 0) > 0.01 || Math.abs(edit.offsetY ?? 0) > 0.01;
          const requiresTopLevel = hasPositionOffset || primary.clipped || primary.streamId !== "page";
          if (requiresTopLevel) {
            const trailer = await buildStandaloneText(standaloneEditForRun(edit, primary), session);
            const unc = Array.from(session.uncovered).filter((c) => !beforeUnc.has(c));
            if (edit.newText.trim() && !trailer.ops.trim()) {
              results[idx] = {
                index: idx,
                page: pageNumber,
                mode: "failed",
                message: `没有可用字体能完整显示这次修改，已保留原文${unc.length > 0 ? `；缺少字形：${formatUnicodeChars(unc)}` : ""}`,
                lines: [],
                fontSize: edit.fontSize,
                uncoveredChars: unc.length > 0 ? unc : undefined,
              };
              continue;
            }
            for (const sp of spans) {
              const run = sp.run;
              if (sp.c0 === 0 && sp.c1 >= run.codes.length) {
                if (run.opName === "TJ") pushPatch(run.streamId, run.operandStart, run.opEnd, "<> Tj");
                else pushPatch(run.streamId, run.stringTokenStart, run.stringTokenEnd, "<>");
              } else if (run.codes.length > 0) {
                const { bStart, bEnd } = byteRangeOfCodes(run, sp.c0, sp.c1);
                const remain = concatBytes([run.bytes.subarray(0, bStart), run.bytes.subarray(bEnd)]);
                pushPatch(run.streamId, run.stringTokenStart, run.stringTokenEnd, toHex(remain));
              }
            }
            pageTrailer.push(trailer.ops);
            dirty = true;
            removedOnPage += spans.length;
            results[idx] = {
              index: idx,
              page: pageNumber,
              mode: "object",
              message: unc.length > 0 ? `当前可用字体均缺少字形，未写入：${formatUnicodeChars(unc)}` : undefined,
              lines: trailer.lines,
              fontSize: trailer.fontSize,
              fontName: trailer.fontName,
              fontSource: trailer.fontSource,
              uncoveredChars: unc.length > 0 ? unc : undefined,
            };
            continue;
          }
          const fullOverride = hasPositionOffset || !!edit.styleRanges?.length || edit.useOriginalFont === false || !!edit.customFontId || !!edit.customFontSize || edit.wrap || edit.autoShrink || edit.align !== "left";
          const seqsRunList = spans.map((s) => s.run);



          const touchedRuns: TextRun[] = [];
          let totalFallback = false;
          let hasOrigPart = false;
          let anyStandardOnly = true;
          let missingCharsTotal = 0;
          let mainFontName = primary.codec.baseFont;
          let resultLines = edit.newText.split(/\r?\n/);
          let resultFontSize = edit.customFontSize || primary.visualFontSize;

          if (!fullOverride) {
            const reqMap = buildRunRequests(spans, edit.newText);
            // Also include spans with pure style (color) changes when text itself is unchanged.
            const entries = [...reqMap.values()];
            for (const sp of spans) {
              if (reqMap.has(sp.run.id)) continue;
              const changedCol = edit.color && (
                Math.abs(edit.color.r - sp.run.color.r) > 0.02 ||
                Math.abs(edit.color.g - sp.run.color.g) > 0.02 ||
                Math.abs(edit.color.b - sp.run.color.b) > 0.02
              );
              if (changedCol) {
                const { bStart, bEnd } = byteRangeOfCodes(sp.run, sp.c0, sp.c1);
                const origText = sp.run.codec.decodeBytes(sp.run.bytes.subarray(bStart, bEnd));
                entries.push({ span: sp, req: { c0: sp.c0, c1: sp.c1, newText: origText } });
              }
            }
            for (const entry of entries) {
              const run = entry.span.run;
              const c0 = entry.req.c0;
              const c1 = entry.req.c1;
              const seq = entry.req.newText
                ? await buildSequence(entry.req.newText, { ...edit, newText: entry.req.newText }, run, run.fontSize, session)
                : undefined;
              const targetSeq = seq ?? {
                ops: "<> Tj", widthText: 0, usedFallback: false, missingCount: 0,
                fontSource: "embedded" as const, fontName: run.codec.baseFont, pureBytes: new Uint8Array(),
              };
              if (!entry.req.newText) targetSeq.pureBytes = new Uint8Array();
              patchRunSliceMinimal(run, c0, c1, targetSeq, (s, e, text) => pushPatch(run.streamId, s, e, text), false);
              touchedRuns.push(run);
              if (seq) {
                if (seq.usedFallback) {
                  totalFallback = true;
                  if (seq.fontSource !== "standard") anyStandardOnly = false;
                  mainFontName = seq.fontName;
                } else hasOrigPart = true;
                missingCharsTotal += seq.missingCount;
              }
            }
            for (const ch of edit.newText) if (primary.codec.canEncodeChar(ch)) { hasOrigPart = true; break; }
          } else {
            const prepared = await prepareForRun(edit, primary, session);
            if (prepared.lines.length === 1 && edit.align === "left" && !hasPositionOffset) {
              patchRunSliceMinimal(primary, spans[0].c0, spans[0].c1, prepared.sequences[0], (s, e, text) => pushPatch(primary.streamId, s, e, text), false);
            } else {
              const multiOps = buildMultiLineOps(prepared, primary, edit);
              pushPatch(primary.streamId, primary.operandStart, primary.opEnd, multiOps);
            }
            touchedRuns.push(primary);
            for (let s = 1; s < spans.length; s++) {
              const r = spans[s].run;
              const sp = spans[s];
              if (sp.c0 === 0 && sp.c1 >= r.codes.length) {
                if (r.opName === "TJ") pushPatch(r.streamId, r.operandStart, r.opEnd, "<> Tj");
                else pushPatch(r.streamId, r.stringTokenStart, r.stringTokenEnd, "<>");
              } else if (r.codes.length > 0) {
                const { bStart, bEnd } = byteRangeOfCodes(r, sp.c0, sp.c1);
                const remain = concatBytes([r.bytes.subarray(0, bStart), r.bytes.subarray(bEnd)]);
                pushPatch(r.streamId, r.stringTokenStart, r.stringTokenEnd, toHex(remain));
              }
              touchedRuns.push(r);
            }
            totalFallback = prepared.anyFallback;
            for (const ch of edit.newText) if (primary.codec.canEncodeChar(ch)) { hasOrigPart = true; break; }
            if (edit.useOriginalFont !== false && hasOrigPart && !totalFallback) hasOrigPart = true;
            anyStandardOnly = prepared.sequences.every((s) => !s.usedFallback || s.fontSource !== "fallback");
            missingCharsTotal = prepared.missingCount;
            mainFontName = prepared.fontName;
            resultLines = prepared.lines;
            resultFontSize = edit.customFontSize || Math.round(prepared.size * (primary.visualFontSize / (primary.fontSize || 1)) * 100) / 100;
          }

          removedOnPage += touchedRuns.length;
          const messages: string[] = [];
          if (missingCharsTotal > 0) {
            messages.push(edit.missingFontId
              ? `已用本机/导入字体补全 ${missingCharsTotal} 个原字体子集缺少的字符`
              : `原字体子集缺少 ${missingCharsTotal} 个字形，已按词/字簇用相近字体补全，其余字符保留原字体`);
          }
          const unc = Array.from(session.uncovered).filter((c) => !beforeUnc.has(c));
          if (unc.length > 0) messages.push(`当前可用字体均缺少字形，未写入：${formatUnicodeChars(unc)}`);
          const fontSource: TextEditResult["fontSource"] = !totalFallback
            ? "embedded"
            : hasOrigPart ? "mixed" : anyStandardOnly ? "standard" : "fallback";
          results[idx] = {
            index: idx,
            page: pageNumber,
            mode: "object",
            message: messages.join(" ") || undefined,
            lines: resultLines,
            fontSize: resultFontSize,
            fontName: mainFontName,
            fontSource,
            uncoveredChars: unc.length > 0 ? unc : undefined,
          };
          continue;
        } catch (error) {
          results[idx] = {
            index: idx,
            page: pageNumber,
            mode: "failed",
            message: error instanceof Error ? error.message : "原位重写文字失败",
            lines: [],
            fontSize: edit.fontSize,
          };
          continue;
        }
      }

      const inserting = edit.mode === "insert";
      const mode: TextEditResult["mode"] = inserting ? "insert" : "cover";
      const beforeUnc = new Set(session.uncovered);
      let removedInvisible = 0;
      if (!inserting && edit.runIds?.length) {
        const idSet = new Set(edit.runIds);
        for (const r of pIndex.runs) {
          if (idSet.has(r.id) && isInvisibleRun(r) && !clearedInvisibleIds.has(r.id)) {
            clearedInvisibleIds.add(r.id);
            if (r.opName === "TJ") pushPatch(r.streamId, r.operandStart, r.opEnd, "<> Tj");
            else pushPatch(r.streamId, r.stringTokenStart, r.stringTokenEnd, "<>");
            removedInvisible++;
          }
        }
      }
      const trailer = await buildStandaloneText(edit, session);
      const coverImg = !inserting ? await buildCoverImageOps(doc, edit, pIndex.streams.get("page"), coverSeq++) : null;
      if (coverImg) pageTrailer.push(coverImg.ops);
      else if (!inserting) pageTrailer.push(buildCoverPolygonOps(edit));
      pageTrailer.push(trailer.ops);
      dirty = true;
      removedOnPage += removedInvisible;
      const unc = Array.from(session.uncovered).filter((c) => !beforeUnc.has(c));
      results[idx] = {
        index: idx,
        page: pageNumber,
        mode,
        message: (unc.length > 0 ? `当前可用字体均缺少字形，未写入：${formatUnicodeChars(unc)}` : undefined) ?? (inserting ? undefined : edit.forceCover ? "已在扫描背景修复区域上原位写入新文字，其余扫描内容保持不变" : "未匹配到可原位替换的文字对象，已使用背景覆盖方式写入"),
        lines: trailer.lines,
        fontSize: trailer.fontSize,
        fontName: trailer.fontName,
        fontSource: trailer.fontSource,
        uncoveredChars: unc.length > 0 ? unc : undefined,
      };
    }

    // Materialize modified Form XObject placements bottom-up (children after parents).
    if (dirty) {
      const orderedContexts = [...pIndex.streams.values()].reverse();
      for (const sctx of orderedContexts) {
        if (sctx.kind !== "xobject" || !sctx.xobj) continue;
        if (sctx.patches.length === 0 && sctx.addedFonts.size === 0) continue;
        const modifiedBytes = applyBytePatches(sctx.bytes, sctx.patches);
        const stream = doc.context.flateStream(modifiedBytes);
        for (const [key, value] of sctx.xobj.xobjDict.entries()) {
          const keyStr = key.toString();
          if (keyStr === "/Filter" || keyStr === "/Length" || keyStr === "/Resources") continue;
          stream.dict.set(key, value as any);
        }
        stream.dict.set(PDFName.of("Type"), PDFName.of("XObject"));
        stream.dict.set(PDFName.of("Subtype"), PDFName.of("Form"));
        stream.dict.set(PDFName.of("Resources"), buildStreamResources(doc, sctx) as any);
        const ref = doc.context.register(stream);

        const parentCtx = pIndex.streams.get(sctx.xobj.parentStreamId)!;
        let n = 1;
        let xName = `MFX${n}`;
        const parentRes = buildStreamResources(doc, parentCtx);
        while (
          (parentRes instanceof PDFDict && parentRes.lookupMaybe(PDFName.of("XObject"), PDFDict)?.has(PDFName.of(xName))) ||
          parentCtx.addedXObjects.has(xName)
        ) {
          n++;
          xName = `MFX${n}`;
        }
        parentCtx.addedXObjects.set(xName, ref);
        parentCtx.patches.push({
          start: sctx.xobj.doOperandStart,
          end: sctx.xobj.doEnd,
          text: `/${xName} Do`,
        });
      }

      const pageCtx = pIndex.streams.get("page");
      if (pageCtx) {
        const bodyBytes = applyBytePatches(pageCtx.bytes, pageCtx.patches);
        const extra = pageTrailer.length > 0 ? "\nQ\n" + pageTrailer.join("\n") + "\n" : "";
        const finalBytes = extra
          ? concatBytes([new TextEncoder().encode("q\n"), bodyBytes, new TextEncoder().encode(extra)])
          : bodyBytes;
        const newRef = doc.context.register(doc.context.flateStream(finalBytes));
        page.node.set(PDFName.of("Contents"), newRef);
        page.node.set(PDFName.of("Resources"), buildStreamResources(doc, pageCtx) as any);
      }
    }
    removedOpsTotal += removedOnPage;
  }

  let imageCount = 0;
  for (const imageEdit of images) {
    const page = pages[imageEdit.pageNumber];
    if (!page) throw new AppError(`第 ${imageEdit.pageNumber + 1} 页不存在，无法插入图片。`, "IMAGE_PAGE");
    try {
      const image = imageEdit.imageMime === "image/jpeg"
        ? await doc.embedJpg(imageEdit.imageBytes)
        : await doc.embedPng(imageEdit.imageBytes);
      const width = Math.max(1, imageEdit.bounds.x1 - imageEdit.bounds.x0);
      const height = Math.max(1, imageEdit.bounds.y1 - imageEdit.bounds.y0);
      const g = getPageGeometry(page);
      drawCenteredImage(page, g, {
        image,
        width,
        height,
        opacity: 1,
        visualRotation: 0,
        centerX: (imageEdit.bounds.x0 + imageEdit.bounds.x1) / 2,
        centerY: g.viewHeight - (imageEdit.bounds.y0 + imageEdit.bounds.y1) / 2,
      });
      imageCount++;
    } catch (error) {
      throw new AppError(
        `无法插入图片「${imageEdit.name || "未命名图片"}」：${error instanceof Error ? error.message : "图片格式无效"}`,
        "IMAGE_EMBED",
      );
    }
  }

  return { bytes: await savePdf(doc), results, removedOps: removedOpsTotal, imageCount };
}

function buildMultiLineOps(prepared: PreparedEdit, primary: TextRun, edit: TextEditSpec): string {
  const scaleX = Math.hypot(primary.base[0], primary.base[1]) || 1;
  const availTextWidth = Math.max(4, edit.bounds.x1 - edit.bounds.x0) / scaleX;
  const leadingLocal = primary.leading > 0 ? primary.leading : primary.fontSize * 1.28;
  const blocks: string[] = [];
  for (let li = 0; li < prepared.lines.length; li++) {
    const seq = prepared.sequences[li];
    const lineText = prepared.lines[li];
    if (!lineText) continue;
    let localDx = 0;
    if (edit.align === "center") localDx = (availTextWidth - seq.widthText) / 2;
    else if (edit.align === "right") localDx = availTextWidth - seq.widthText;
    const m = textMatrixAt(primary, localDx, primary.rise - li * leadingLocal);
    blocks.push(`${matrixNumbers(m)} ${seq.ops}`);
  }
  return blocks.join(" ") || "<> Tj";
}

/* ------------------------------------------------------------------ */
/* Style & run-ID inspection for editor UI                             */
/* ------------------------------------------------------------------ */

export async function inspectTextRunStyles(
  pdfBytes: Uint8Array,
  targets: { pageNumber: number; bounds: TextBounds; viewportTransform: [number, number, number, number, number, number] }[],
): Promise<{ styles: (TextStyleInfo | null)[]; runIds: string[][]; runDetails: TextRunStyleInfo[][]; embeddedFonts: Record<string, EmbeddedFontData> }> {
  const doc = await loadPdf(pdfBytes);
  const styles: (TextStyleInfo | null)[] = targets.map(() => null);
  const runIds: string[][] = targets.map(() => []);
  const runDetails: TextRunStyleInfo[][] = targets.map(() => []);
  const embeddedFonts: Record<string, EmbeddedFontData> = {};

  const byPage = new Map<number, number[]>();
  targets.forEach((t, i) => {
    const list = byPage.get(t.pageNumber) || [];
    list.push(i);
    byPage.set(t.pageNumber, list);
  });

  for (const [pageNumber, indices] of byPage.entries()) {
    const page = doc.getPage(pageNumber);
    if (!page) continue;
    const index = indexPageTextObjects(doc, page);
    for (const ti of indices) {
      const t = targets[ti];
      const targetUser = viewportRectToUserBounds(t.viewportTransform, t.bounds);
      const scored = index.runs
        .map((r) => ({ r, score: runMatchScore(r, targetUser) }))
        .filter((x) => x.score > 0.3)
        .sort((a, b) => b.score - a.score);
      const primary = scored[0]?.r;
      if (!primary) continue;
      const pInv = isInvisibleRun(primary);
      const dir = primary.direction;
      const spanLen = Math.max(10, Math.hypot(targetUser.x1 - targetUser.x0, targetUser.y1 - targetUser.y0));
      const pad = Math.max(primary.visualFontSize * 0.45, 2);
      const matched = scored
        .map((x) => x.r)
        .filter((r) => {
          if (isInvisibleRun(r) !== pInv) return false;
          if (runMatchScore(r, targetUser) < 0.45) return false;
          const relX = r.baselineStart.x - primary.baselineStart.x;
          const relY = r.baselineStart.y - primary.baselineStart.y;
          const perp = Math.abs(-relX * dir.y + relY * dir.x);
          const alongStart = relX * dir.x + relY * dir.y;
          const runLen = r.textWidth * (Math.hypot(r.base[0], r.base[1]) || 1);
          const centerAlong = alongStart + runLen / 2;
          return perp <= Math.max(primary.visualFontSize * 0.7, 2.5) &&
            (centerAlong >= -pad || alongStart + runLen >= -pad) && centerAlong <= spanLen + pad;
        });
      matched.sort((a, b) => {
        const ax = (a.baselineStart.x - primary.baselineStart.x) * dir.x + (a.baselineStart.y - primary.baselineStart.y) * dir.y;
        const bx = (b.baselineStart.x - primary.baselineStart.x) * dir.x + (b.baselineStart.y - primary.baselineStart.y) * dir.y;
        return ax - bx;
      });
      if (matched.length === 0) continue;
      runIds[ti] = matched.map((r) => r.id);
      for (const r of matched) {
        const embedded = r.codec.embeddedFont;
        if (embedded) embeddedFonts[embedded.id] = { bytes: embedded.bytes, baseFont: embedded.baseFont };
      }
      const styleFor = (r: TextRun, ids: string[]): TextStyleInfo => ({
        baseFont: r.codec.baseFont,
        flags: r.codec.flags,
        bold: r.codec.bold,
        italic: r.codec.italic,
        serif: r.codec.serif,
        standardFont: r.codec.standardFont as StandardFontName | undefined,
        embeddedFontId: r.codec.embeddedFont?.id,
        color: r.color,
        fontSize: r.visualFontSize,
        angle: (Math.atan2(r.direction.y, r.direction.x) * 180) / Math.PI,
        runIds: ids,
        invisible: isInvisibleRun(r),
        monospace: r.codec.monospace,
        italicAngle: r.codec.italicAngle,
      });
      styles[ti] = styleFor(primary, runIds[ti]);
      runDetails[ti] = matched.map((r) => {
        const corners = [
          userToViewportPoint(t.viewportTransform, r.bounds.x0, r.bounds.y0),
          userToViewportPoint(t.viewportTransform, r.bounds.x1, r.bounds.y0),
          userToViewportPoint(t.viewportTransform, r.bounds.x0, r.bounds.y1),
          userToViewportPoint(t.viewportTransform, r.bounds.x1, r.bounds.y1),
        ];
        return {
          ...styleFor(r, [r.id]),
          id: r.id,
          text: r.text,
          bounds: {
            x0: Math.min(...corners.map((p) => p.x)),
            y0: Math.min(...corners.map((p) => p.y)),
            x1: Math.max(...corners.map((p) => p.x)),
            y1: Math.max(...corners.map((p) => p.y)),
          },
          baseline: userToViewportPoint(t.viewportTransform, r.baselineStart.x, r.baselineStart.y),
        };
      });
    }
  }
  return { styles, runIds, runDetails, embeddedFonts };
}
