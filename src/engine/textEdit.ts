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
import type { StandardFontName, TextBounds, TextStyleInfo } from "../lib/types";
import { loadPdf, savePdf } from "./pdfOps";
import { hasNonLatin } from "./fonts";
import { drawCenteredImage, getPageGeometry } from "./pageGeometry";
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
  type TextRun,
} from "./pdfTextObjects";

export type TextEditFontKey = "sans" | "sans-bold" | "serif" | "serif-bold";

export interface TextEditSpec {
  /** 0-based page index. */
  pageNumber: number;
  mode?: "replace" | "insert";
  /** Scanned OCR lines must cover the original bitmap instead of removing a text operator. */
  forceCover?: boolean;
  /** Exact stream run IDs returned by textEdit.inspectStyles. */
  runIds?: string[];
  /** Original text run bounds in PDF.js viewport coordinates (scale 1, y down). */
  bounds: TextBounds;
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
  coverColor: { r: number; g: number; b: number };
  autoShrink: boolean;
  wrap: boolean;
  align: "left" | "center" | "right";
  viewportTransform: [number, number, number, number, number, number];
  pageViewWidth: number;
  pageViewHeight: number;
  pageRotation: number;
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
}

interface LineSequence {
  ops: string;
  widthText: number;
  usedFallback: boolean;
  missingCount: number;
  fontSource: "embedded" | "standard" | "fallback";
  fontName: string;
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

function applyM(m: Matrix, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

function computeLocalLineStep(run: TextRun): { x: number; y: number } {
  const leadingText = run.leading > 0 ? run.leading : run.fontSize * 1.28;
  const start = applyM(run.tm, 0, 0);
  const next = applyM(run.tm, 0, -leadingText);
  return { x: next.x - start.x, y: next.y - start.y };
}

function widthOfOriginalBytes(bytes: Uint8Array, codec: TextRun["codec"]): number {
  const bcl = codec.kind === "type0" ? codec.codeLength : 1;
  let w = 0;
  for (let i = 0; i + bcl <= bytes.length; i += bcl) {
    let code = 0;
    for (let k = 0; k < bcl; k++) code = (code << 8) | bytes[i + k];
    w += codec.widthOfCode(code) / 1000;
  }
  return w;
}

function measureApproxWidth(text: string, size: number, run: TextRun): number {
  let w = 0;
  for (const ch of text) {
    const enc = run.codec.encode(ch);
    if (enc.missing.length === 0) {
      w += widthOfOriginalBytes(enc.bytes, run.codec) * size + (run.charSpace || 0);
    } else {
      w += (hasNonLatin(ch) ? 0.95 : 0.5) * size + (run.charSpace || 0);
    }
  }
  return w * run.hScale;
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
/* Font & stream resource management                                   */
/* ------------------------------------------------------------------ */

class EditSession {
  readonly fallbackFonts = new Map<TextEditFontKey, PDFFont>();
  readonly standardFonts = new Map<StandardFonts, PDFFont>();
  private streamFontKeys = new Map<string, Map<PDFFont, string>>();
  private fontSeq = 0;
  readonly uncovered = new Set<string>();
  private fontMetrics = new Map<PDFFont, { hasGlyphForCodePoint: (cp: number) => boolean } | null>();
  private fontSourceBytes = new Map<PDFFont, Uint8Array>();

  constructor(
    readonly doc: PDFDocument,
    readonly index: PageTextIndex,
    readonly fontBytes: Partial<Record<TextEditFontKey, Uint8Array>>,
    readonly options: TextEditRuntimeOptions,
    readonly onPageDirty: (pageNumber: number) => void,
    readonly pageNumber: number,
  ) {}

  async getBundledFont(key: TextEditFontKey): Promise<PDFFont> {
    let font = this.fallbackFonts.get(key);
    if (font) return font;
    let bytes = this.fontBytes[key];
    if (!bytes && this.options.loadFontBytes) bytes = await this.options.loadFontBytes(key);
    if (!bytes) throw new AppError("缺少可嵌入的中文字体资源。", "FONT_MISSING");
    font = await this.doc.embedFont(bytes, { subset: false });
    this.fallbackFonts.set(key, font);
    this.fontSourceBytes.set(font, bytes);
    return font;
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

  filterSupported(text: string, font: PDFFont): string {
    let ok = "";
    const metrics = this.getFontMetrics(font);
    for (const ch of text) {
      if (/\s/.test(ch)) {
        ok += ch;
        continue;
      }
      let supported = true;
      if (metrics) {
        supported = metrics.hasGlyphForCodePoint(ch.codePointAt(0)!);
      } else {
        try {
          font.encodeText(ch);
        } catch {
          supported = false;
        }
      }
      if (supported) ok += ch;
      else this.uncovered.add(ch);
    }
    return ok;
  }

  private getFontMetrics(font: PDFFont): { hasGlyphForCodePoint: (cp: number) => boolean } | null {
    if (this.fontMetrics.has(font)) return this.fontMetrics.get(font)!;
    const bytes = this.fontSourceBytes.get(font);
    let m: any = null;
    if (bytes) {
      try { m = fontkit.create(bytes); } catch { m = null; }
    }
    this.fontMetrics.set(font, m);
    return m;
  }

  async chooseFallbackFont(
    text: string,
    edit: TextEditSpec,
    run: TextRun | undefined,
  ): Promise<{ font: PDFFont; source: "standard" | "fallback" }> {
    if (!hasNonLatin(text)) {
      const stdPref = edit.standardFont && !/Symbol|Zapf/.test(edit.standardFont)
        ? (edit.standardFont as StandardFonts)
        : undefined;
      const stdName = stdPref ?? (run?.codec.serif
        ? (run.codec.bold ? StandardFonts.TimesRomanBold : StandardFonts.TimesRoman)
        : (run?.codec.bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica));
      try {
        const font = await this.getStandardFont(stdName);
        font.encodeText(text);
        return { font, source: "standard" };
      } catch {
        // Character outside WinAnsi: fall through to bundled font.
      }
    }
    const font = await this.getBundledFont(edit.fontKey || "sans");
    return { font, source: "fallback" };
  }
}

/* ------------------------------------------------------------------ */
/* Encoding text into operators                                        */
/* ------------------------------------------------------------------ */

async function buildSequence(
  text: string,
  edit: TextEditSpec,
  run: TextRun,
  size: number,
  session: EditSession,
): Promise<LineSequence> {
  const streamId = run.streamId;
  const codec = run.codec;
  const useOrigFont = edit.useOriginalFont !== false;

  const colChanged = edit.color && (
    Math.abs(edit.color.r - run.color.r) > 0.02 ||
    Math.abs(edit.color.g - run.color.g) > 0.02 ||
    Math.abs(edit.color.b - run.color.b) > 0.02
  );
  const colWrap = (inner: string): string => colChanged
    ? `${fmt(edit.color.r)} ${fmt(edit.color.g)} ${fmt(edit.color.b)} rg ${inner} ${fmt(run.color.r)} ${fmt(run.color.g)} ${fmt(run.color.b)} rg`
    : inner;

  if (!useOrigFont) {
    const fb = await session.chooseFallbackFont(text, edit, undefined);
    const safeText = session.filterSupported(text, fb.font);
    if (!safeText) return { ops: "<> Tj", widthText: 0, usedFallback: false, missingCount: 0, fontSource: fb.source, fontName: fb.font.name };
    const key = session.registerFont(streamId, fb.font);
    const hex = fb.font.encodeText(safeText).toString();
    const widthText = (fb.font.widthOfTextAtSize(safeText, size) + (run.charSpace || 0) * safeText.length) * run.hScale;
    return {
      ops: colWrap(`/${key} ${fmt(size)} Tf ${hex} Tj`),
      widthText,
      usedFallback: true,
      missingCount: 0,
      fontSource: fb.source,
      fontName: fb.font.name,
    };
  }

  const groups: { orig: boolean; text: string; bytes: number[] }[] = [];
  // Word-aware segmentation: never switch fonts in the middle of a Latin word.
  const units: string[] = [];
  const tokenRe = /[A-Za-z0-9_'’\-]+|[^A-Za-z0-9_'’\-]/g;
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
      // Mixed-coverage Latin word: emit whole word with fallback font so letterforms stay uniform.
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
  const bcl = codec.kind === "type0" ? codec.codeLength : 1;

  const switchFont = (res: string, tfSize: number) => {
    const tag = `${res}@${fmt(tfSize)}`;
    if (lastTag !== tag) {
      ops.push(`/${res} ${fmt(tfSize)} Tf`);
      lastTag = tag;
    }
  };

  for (const g of groups) {
    if (g.orig) {
      hasOrig = true;
      switchFont(run.fontName, size);
      const bytes = new Uint8Array(g.bytes);
      ops.push(`${toHex(bytes)} Tj`);
      let nCodes = 0;
      for (let i = 0; i + bcl <= bytes.length; i += bcl) nCodes++;
      widthText += (widthOfOriginalBytes(bytes, codec) * size + (run.charSpace || 0) * nCodes) * run.hScale;
    } else {
      usedFallback = true;
      const fb = await session.chooseFallbackFont(g.text, edit, run);
      if (fb.source !== "standard") fallbackOnlyStandard = false;
      const safeText = session.filterSupported(g.text, fb.font);
      if (safeText) {
        const key = session.registerFont(streamId, fb.font);
        switchFont(key, size);
        ops.push(`${fb.font.encodeText(safeText).toString()} Tj`);
        widthText += fb.font.widthOfTextAtSize(safeText, size) * run.hScale;
        lastFontName = fb.font.name;
      }
      missingCount += Array.from(g.text).length;
    }
  }

  let out = ops.join(" ") || "<> Tj";
  if (usedFallback || size !== run.fontSize) {
    out += ` /${run.fontName} ${fmt(run.fontSize)} Tf`;
  }
  const fontSource: LineSequence["fontSource"] = !usedFallback
    ? "embedded"
    : hasOrig ? "fallback" : fallbackOnlyStandard ? "standard" : "fallback";
  return {
    ops: colWrap(out),
    widthText,
    usedFallback,
    missingCount,
    fontSource,
    fontName: usedFallback ? lastFontName : codec.baseFont,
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
  for (const line of lines) {
    sequences.push(
      line
        ? await buildSequence(line, edit, run, size, session)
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
  const ux = dx / scaleLen;
  const uy = dy / scaleLen;
  const sizeTf = fontSizePt * scaleLen;

  const dummyRun = undefined;
  const lines = (edit.newText ?? "").split(/\r?\n/);
  const drawLines = lines.length ? lines : [""];

  // Use font metrics to wrap accurately for standalone text.
  const resolvedFont = await session.chooseFallbackFont(edit.newText ?? "", edit, dummyRun);
  const fbFont = resolvedFont.font;
  let effectiveLines = drawLines;
  if (edit.wrap) {
    effectiveLines = wrapWithPdfFont(edit.newText ?? "", fontSizePt, fbFont, Math.max(8, (edit.bounds.x1 - edit.bounds.x0) / scaleLen));
  }

  // Choose standard font for Latin-only text if preferred font is bundled and text is pure WinAnsi.
  let chosenFont = resolvedFont.font;
  let chosenSource: TextEditResult["fontSource"] = resolvedFont.source;
  if (resolvedFont.source === "fallback" && !hasNonLatin(edit.newText)) {
    const stdName: StandardFonts = edit.fontKey.startsWith("serif")
      ? (edit.fontKey.endsWith("bold") ? StandardFonts.TimesRomanBold : StandardFonts.TimesRoman)
      : (edit.fontKey.endsWith("bold") ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
    try {
      const sf = await session.getStandardFont(stdName);
      sf.encodeText(edit.newText);
      chosenFont = sf;
      chosenSource = "standard";
    } catch {
      // keep bundled font
    }
  }

  const key = session.registerFont("page", chosenFont);
  const col = edit.color || { r: 0.1, g: 0.1, b: 0.1 };
  const blocks: string[] = [];
  for (let i = 0; i < effectiveLines.length; i++) {
    const line = effectiveLines[i];
    if (!line) continue;
    const lineWidth = chosenFont.widthOfTextAtSize(line, fontSizePt) * scaleLen;
    let shift = 0;
    if (edit.align === "center") shift = ((edit.bounds.x1 - edit.bounds.x0) * scaleLen - lineWidth) / 2;
    else if (edit.align === "right") shift = (edit.bounds.x1 - edit.bounds.x0) * scaleLen - lineWidth;
    const ox = p0.x + ux * (shift + 0) - uy * (-i * fontSizePt * 1.28 * scaleLen);
    const oy = p0.y + uy * shift + ux * (-i * fontSizePt * 1.28 * scaleLen);
    const mat = `[${fmt(ux)} ${fmt(uy)} ${fmt(-uy)} ${fmt(ux)} ${fmt(ox)} ${fmt(oy)}]`;
    const safeLine = session.filterSupported(line, chosenFont);
    if (!safeLine) continue;
    blocks.push(
      `q ${fmt(col.r)} ${fmt(col.g)} ${fmt(col.b)} rg BT /${key} ${fmt(sizeTf)} Tf ${mat.replace(/[\[\]]/g, '')} Tm ${chosenFont.encodeText(safeLine).toString()} Tj ET Q`,
    );
  }
  return {
    ops: blocks.join("\n"),
    lines: effectiveLines,
    fontSize: fontSizePt,
    fontName: chosenFont.name,
    fontSource: chosenSource,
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
  void originalFonts;
  if (edits.length === 0 && images.length === 0) throw new AppError("还没有任何修改。", "NO_EDITS");
  const doc = await loadPdf(pdfBytes);
  doc.registerFontkit(fontkit);
  const pages = doc.getPages();
  const results: TextEditResult[] = new Array(edits.length);
  let removedOpsTotal = 0;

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
    const session = new EditSession(doc, pIndex, fontBytes, options, onDirty, pageNumber);
    const pageTrailer: string[] = [];

    const claimedRuns = new Set<string>();
    const editTargetsUser = new Map<number, TextBounds>();
    for (const idx of indices) {
      editTargetsUser.set(idx, viewportRectToUserBounds(edits[idx].viewportTransform, edits[idx].bounds));
    }

    const assignments = new Map<number, { run: TextRun; c0: number; c1: number }[]>();
    for (const idx of indices) {
      const edit = edits[idx];
      if (edit.mode === "insert" || edit.forceCover) continue;
      const targetUser = editTargetsUser.get(idx)!;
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
                centerAlong >= -pad && centerAlong <= spanLen + pad;
            });
        }
      }
      if (runs.length === 0) continue;

      const dir = runs[0].direction;
      const origin = runs[0].baselineStart;
      runs.sort((a, b) => {
        const ax = (a.baselineStart.x - origin.x) * dir.x + (a.baselineStart.y - origin.y) * dir.y;
        const bx = (b.baselineStart.x - origin.x) * dir.x + (b.baselineStart.y - origin.y) * dir.y;
        return ax - bx;
      });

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

    const pushPatch = (streamId: string, start: number, end: number, text: string) => {
      const sctx = pIndex.streams.get(streamId);
      if (!sctx) return;
      sctx.patches.push({ start, end, text });
      dirty = true;
    };

    for (const idx of indices) {
      const edit = edits[idx];
      const spans = assignments.get(idx);
      const isReplace = edit.mode !== "insert" && !edit.forceCover;

      if (isReplace && spans && spans.length > 0) {
        try {
          const primary = spans[0].run;
          const beforeUnc = new Set(session.uncovered);
          const prepared = await prepareForRun(edit, primary, session);
          const firstSpan = spans[0];
          const isFullPrimary = firstSpan.c0 === 0 && firstSpan.c1 >= primary.codes.length;
          const colChanged = edit.color && (
            Math.abs(edit.color.r - primary.color.r) > 0.02 ||
            Math.abs(edit.color.g - primary.color.g) > 0.02 ||
            Math.abs(edit.color.b - primary.color.b) > 0.02
          );
          const exactSingleLine =
            prepared.lines.length === 1 &&
            !prepared.anyFallback &&
            !edit.customFontSize &&
            !colChanged &&
            edit.align === "left" &&
            prepared.size === primary.fontSize;

          if (exactSingleLine && primary.opName !== "TJ" && primary.isQuote === 0) {
            // Replace just the string token: keeps Tj / positioning and surrounding stream byte-identical.
            const hex = toHex(primary.codec.encode(edit.newText).bytes);
            if (isFullPrimary) {
              pushPatch(primary.streamId, primary.stringTokenStart, primary.stringTokenEnd, hex);
            } else {
              const bStart = primary.codes[firstSpan.c0].byteOffset;
              const lc = primary.codes[Math.max(firstSpan.c0, firstSpan.c1 - 1)];
              const bEnd = lc.byteOffset + lc.byteLength;
              const combined = concatBytes([primary.bytes.subarray(0, bStart), primary.codec.encode(edit.newText).bytes, primary.bytes.subarray(bEnd)]);
              pushPatch(primary.streamId, primary.stringTokenStart, primary.stringTokenEnd, toHex(combined));
            }
          } else {
            // Build general operator sequence (mixed font spans, custom size, align, wrap, or TJ/quote op).
            const seqBody = async (seq: LineSequence, lineText: string): Promise<string> => {
              if (!lineText) return "<> Tj";
              if (!isFullPrimary) {
                const bStart = primary.codes[firstSpan.c0].byteOffset;
                const lc = primary.codes[Math.max(firstSpan.c0, firstSpan.c1 - 1)];
                const bEnd = lc.byteOffset + lc.byteLength;
                const prefix = primary.bytes.subarray(0, bStart);
                const suffix = primary.bytes.subarray(bEnd);
                const pre = prefix.length > 0 ? `${toHex(prefix)} Tj ` : "";
                const post = suffix.length > 0 ? ` ${toHex(suffix)} Tj` : "";
                return pre + seq.ops + post;
              }
              return seq.ops;
            };

            let body: string;
            const scaleX = Math.hypot(primary.base[0], primary.base[1]) || 1;
            const availTextWidth = Math.max(4, edit.bounds.x1 - edit.bounds.x0) / scaleX;
            if (prepared.lines.length === 1 && edit.align === "left") {
              body = await seqBody(prepared.sequences[0], prepared.lines[0]);
            } else {
              const localStart = applyM(primary.tm, 0, primary.rise);
              const lineStep = computeLocalLineStep(primary);
              const blocks: string[] = [];
              for (let li = 0; li < prepared.lines.length; li++) {
                const seq = prepared.sequences[li];
                const lineText = prepared.lines[li];
                if (!lineText) continue;
                let localDx = 0;
                if (edit.align === "center") localDx = (availTextWidth - seq.widthText) / 2;
                else if (edit.align === "right") localDx = availTextWidth - seq.widthText;
                const tx = localStart.x + li * lineStep.x + localDx;
                const ty = localStart.y + li * lineStep.y;
                blocks.push(`${fmt(primary.tm[0])} ${fmt(primary.tm[1])} ${fmt(primary.tm[2])} ${fmt(primary.tm[3])} ${fmt(tx)} ${fmt(ty)} Tm ${seq.ops}`);
              }
              body = blocks.join(" ") || "<> Tj";
            }
            const quotePrefix = primary.isQuote === 1
              ? "T* "
              : primary.isQuote === 2
                ? `${fmt(primary.quoteAw ?? 0)} Tw ${fmt(primary.quoteAc ?? 0)} Tc T* `
                : "";
            pushPatch(primary.streamId, primary.operandStart, primary.opEnd, `${quotePrefix}${body}`);
          }

          // Clear remaining runs covered by this segment so old glyphs never duplicate or peek out.
          for (let s = 1; s < spans.length; s++) {
            const r = spans[s].run;
            const sp = spans[s];
            if (sp.c0 === 0 && sp.c1 >= r.codes.length) {
              if (r.opName === "TJ") pushPatch(r.streamId, r.operandStart, r.opEnd, "<> Tj");
              else pushPatch(r.streamId, r.stringTokenStart, r.stringTokenEnd, "<>");
            } else if (r.codes.length > 0) {
              const bs = r.codes[sp.c0].byteOffset;
              const lc = r.codes[Math.max(sp.c0, sp.c1 - 1)];
              const be = lc.byteOffset + lc.byteLength;
              const remain = concatBytes([r.bytes.subarray(0, bs), r.bytes.subarray(be)]);
              pushPatch(r.streamId, r.stringTokenStart, r.stringTokenEnd, toHex(remain));
            }
          }

          removedOnPage += spans.length;
          const messages: string[] = [];
          if (prepared.missingCount > 0) {
            messages.push(`原字体子集缺少 ${prepared.missingCount} 个字形，仅用相近字体补全这些字，其余字符保留原字体`);
          }
          const unc = Array.from(session.uncovered).filter((c) => !beforeUnc.has(c));
          if (unc.length > 0) messages.push(`当前可用字体均缺少字形、未写入的字符：${unc.join(" ")}`);
          results[idx] = {
            index: idx,
            page: pageNumber,
            mode: "object",
            message: messages.join(" ") || undefined,
            lines: prepared.lines,
            fontSize: Math.round(prepared.size * (primary.visualFontSize / (primary.fontSize || 1)) * 100) / 100,
            fontName: prepared.fontName,
            fontSource: prepared.fontSource,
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
      const trailer = await buildStandaloneText(edit, session);
      const unc = Array.from(session.uncovered).filter((c) => !beforeUnc.has(c));
      const ops = inserting ? trailer.ops : `${buildCoverPolygonOps(edit)}\n${trailer.ops}`;
      pageTrailer.push(ops);
      dirty = true;
      results[idx] = {
        index: idx,
        page: pageNumber,
        mode,
        message: (unc.length > 0 ? `当前可用字体均缺少字形、未写入的字符：${unc.join(" ")}` : undefined) ?? (inserting ? undefined : edit.forceCover ? "扫描位图文字已在原位覆盖重写" : "未匹配到可原位替换的文字对象，已使用背景覆盖方式写入"),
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
        const extra = pageTrailer.length > 0 ? "\n" + pageTrailer.join("\n") + "\n" : "";
        const finalBytes = extra ? concatBytes([bodyBytes, new TextEncoder().encode(extra)]) : bodyBytes;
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

/* ------------------------------------------------------------------ */
/* Style & run-ID inspection for editor UI                             */
/* ------------------------------------------------------------------ */

export async function inspectTextRunStyles(
  pdfBytes: Uint8Array,
  targets: { pageNumber: number; bounds: TextBounds; viewportTransform: [number, number, number, number, number, number] }[],
): Promise<{ styles: (TextStyleInfo | null)[]; runIds: string[][] }> {
  const doc = await loadPdf(pdfBytes);
  const styles: (TextStyleInfo | null)[] = targets.map(() => null);
  const runIds: string[][] = targets.map(() => []);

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
      const dir = primary.direction;
      const spanLen = Math.max(10, Math.hypot(targetUser.x1 - targetUser.x0, targetUser.y1 - targetUser.y0));
      const pad = Math.max(primary.visualFontSize * 0.45, 2);
      const matched = scored
        .map((x) => x.r)
        .filter((r) => {
          if (runMatchScore(r, targetUser) < 0.45) return false;
          const relX = r.baselineStart.x - primary.baselineStart.x;
          const relY = r.baselineStart.y - primary.baselineStart.y;
          const perp = Math.abs(-relX * dir.y + relY * dir.x);
          const alongStart = relX * dir.x + relY * dir.y;
          const runLen = r.textWidth * (Math.hypot(r.base[0], r.base[1]) || 1);
          const centerAlong = alongStart + runLen / 2;
          return perp <= Math.max(primary.visualFontSize * 0.7, 2.5) && centerAlong >= -pad && centerAlong <= spanLen + pad;
        });
      matched.sort((a, b) => {
        const ax = (a.baselineStart.x - primary.baselineStart.x) * dir.x;
        const ay = (a.baselineStart.y - primary.baselineStart.y) * dir.y;
        const bx = (b.baselineStart.x - primary.baselineStart.x) * dir.x;
        const by = (b.baselineStart.y - primary.baselineStart.y) * dir.y;
        return (ax + ay) - (bx + by);
      });
      if (matched.length === 0) continue;
      runIds[ti] = matched.map((r) => r.id);
      const codec = primary.codec;
      styles[ti] = {
        baseFont: codec.baseFont,
        flags: codec.flags,
        bold: codec.bold,
        italic: codec.italic,
        serif: codec.serif,
        standardFont: codec.standardFont as StandardFontName | undefined,
        color: primary.color,
        fontSize: primary.visualFontSize,
        angle: (Math.atan2(primary.direction.y, primary.direction.x) * 180) / Math.PI,
        runIds: runIds[ti],
      };
    }
  }
  return { styles, runIds };
}
