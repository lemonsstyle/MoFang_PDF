import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFString,
  StandardFontEmbedder,
  StandardFonts,
  decodePDFRawStream,
  type PDFPage,
} from "pdf-lib";
import type { EmbeddedFontData, TextBounds, TextStyleInfo } from "../lib/types";

/* ------------------------------------------------------------------ */
/* Matrix math (row-vector PDF convention: p' = p × M)                 */
/* ------------------------------------------------------------------ */

export type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export function multiply(m1: Matrix, m2: Matrix): Matrix {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

export function applyMatrix(m: Matrix, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

function translate(tx: number, ty: number): Matrix {
  return [1, 0, 0, 1, tx, ty];
}

/* ------------------------------------------------------------------ */
/* Content stream tokenizer                                            */
/* ------------------------------------------------------------------ */

type TokenType =
  | "number"
  | "name"
  | "string"
  | "hexstring"
  | "array"
  | "dict"
  | "bool"
  | "null"
  | "operator";

interface Token {
  type: TokenType;
  start: number;
  end: number;
  numberValue?: number;
  name?: string;
  bytes?: Uint8Array;
  array?: Token[];
  boolValue?: boolean;
  op?: string;
}

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

class ContentParser {
  pos = 0;
  constructor(readonly bytes: Uint8Array) {}

  skipWs(): void {
    const b = this.bytes;
    while (this.pos < b.length) {
      const c = b[this.pos];
      if (WS.has(c)) {
        this.pos++;
      } else if (c === 0x25) {
        // comment
        while (this.pos < b.length && b[this.pos] !== 0x0a && b[this.pos] !== 0x0d) this.pos++;
      } else {
        break;
      }
    }
  }

  parseValue(inArray = false): Token | null {
    this.skipWs();
    if (this.pos >= this.bytes.length) return null;
    const b = this.bytes;
    const start = this.pos;
    const c = b[this.pos];

    if (c === 0x5b) {
      // [
      this.pos++;
      const items: Token[] = [];
      while (true) {
        this.skipWs();
        if (this.pos >= b.length) throw new Error("unbalanced array");
        if (b[this.pos] === 0x5d) {
          this.pos++;
          break;
        }
        const item = this.parseValue(true);
        if (!item) throw new Error("bad array");
        items.push(item);
      }
      return { type: "array", start, end: this.pos, array: items };
    }
    if (c === 0x3c && b[this.pos + 1] === 0x3c) {
      // << dict >>
      this.pos += 2;
      while (true) {
        this.skipWs();
        if (this.pos >= b.length) throw new Error("unbalanced dict");
        if (b[this.pos] === 0x3e && b[this.pos + 1] === 0x3e) {
          this.pos += 2;
          break;
        }
        // key (name) then value
        const key = this.parseValue(true);
        if (!key) throw new Error("bad dict key");
        if (key.type === "operator" && b[this.pos] === 0x3e && b[this.pos + 1] === 0x3e) {
          this.pos -= 1;
          continue;
        }
        const value = this.parseValue(true);
        if (!value) throw new Error("bad dict value");
      }
      return { type: "dict", start, end: this.pos };
    }
    if (c === 0x3c) {
      // hex string
      this.pos++;
      const hex: number[] = [];
      while (this.pos < b.length && b[this.pos] !== 0x3e) {
        const ch = b[this.pos++];
        if (WS.has(ch)) continue;
        let v = -1;
        if (ch >= 0x30 && ch <= 0x39) v = ch - 0x30;
        else if (ch >= 0x41 && ch <= 0x46) v = ch - 0x41 + 10;
        else if (ch >= 0x61 && ch <= 0x66) v = ch - 0x61 + 10;
        if (v >= 0) hex.push(v);
      }
      if (this.pos < b.length) this.pos++; // consume >
      if (hex.length % 2 === 1) hex.push(0);
      const out = new Uint8Array(hex.length / 2);
      for (let i = 0; i < out.length; i++) out[i] = (hex[i * 2] << 4) | hex[i * 2 + 1];
      return { type: "hexstring", start, end: this.pos, bytes: out };
    }
    if (c === 0x28) {
      // ( literal string )
      this.pos++;
      const out: number[] = [];
      let depth = 1;
      while (this.pos < b.length && depth > 0) {
        let ch = b[this.pos++];
        if (ch === 0x5c) {
          // backslash escape
          if (this.pos >= b.length) break;
          const esc = b[this.pos++];
          const map: Record<number, number> = {
            0x6e: 0x0a, // n
            0x72: 0x0d, // r
            0x74: 0x09, // t
            0x62: 0x08, // b
            0x66: 0x0c, // f
            0x28: 0x28,
            0x29: 0x29,
            0x5c: 0x5c,
          };
          if (esc === 0x0d) {
            if (b[this.pos] === 0x0a) this.pos++;
          } else if (esc === 0x0a) {
            // line continuation
          } else if (esc >= 0x30 && esc <= 0x37) {
            let val = esc - 0x30;
            for (let k = 0; k < 2; k++) {
              const nx = b[this.pos];
              if (nx >= 0x30 && nx <= 0x37) {
                val = val * 8 + (nx - 0x30);
                this.pos++;
              } else break;
            }
            out.push(val & 0xff);
          } else if (map[esc] !== undefined) {
            out.push(map[esc]);
          } else {
            out.push(esc);
          }
        } else if (ch === 0x28) {
          depth++;
          out.push(ch);
        } else if (ch === 0x29) {
          depth--;
          if (depth > 0) out.push(ch);
        } else {
          out.push(ch);
        }
      }
      if (depth !== 0) throw new Error("unbalanced string");
      return { type: "string", start, end: this.pos, bytes: Uint8Array.from(out) };
    }
    if (c === 0x2f) {
      // name
      this.pos++;
      let name = "";
      while (this.pos < b.length) {
        const ch = b[this.pos];
        if (WS.has(ch) || DELIM.has(ch)) break;
        if (ch === 0x23 && this.pos + 2 < b.length) {
          const hex = parseInt(
            String.fromCharCode(b[this.pos + 1], b[this.pos + 2]),
            16,
          );
          if (!Number.isNaN(hex)) {
            name += String.fromCharCode(hex);
            this.pos += 3;
            continue;
          }
        }
        name += String.fromCharCode(ch);
        this.pos++;
      }
      return { type: "name", start, end: this.pos, name };
    }
    if ((c >= 0x30 && c <= 0x39) || c === 0x2b || c === 0x2d || c === 0x2e) {
      // number or bare operator like "-"
      while (this.pos < b.length) {
        const ch = b[this.pos];
        if (WS.has(ch) || DELIM.has(ch)) break;
        this.pos++;
      }
      const raw = new TextDecoder("latin1").decode(b.subarray(start, this.pos));
      const num = Number(raw);
      if (raw === "" || Number.isNaN(num) || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(raw)) {
        return { type: "operator", start, end: this.pos, op: raw };
      }
      return { type: "number", start, end: this.pos, numberValue: num };
    }
    if (DELIM.has(c) && c !== 0x3c && c !== 0x5b) {
      // stray delimiter like ] or ) or {
      this.pos++;
      return { type: "operator", start, end: this.pos, op: String.fromCharCode(c) };
    }
    // regular token: operator or bool/null
    while (this.pos < b.length) {
      const ch = b[this.pos];
      if (WS.has(ch) || DELIM.has(ch)) break;
      this.pos++;
    }
    const raw = new TextDecoder("latin1").decode(b.subarray(start, this.pos));
    if (raw === "true") return { type: "bool", start, end: this.pos, boolValue: true };
    if (raw === "false") return { type: "bool", start, end: this.pos, boolValue: false };
    if (raw === "null") return { type: "null", start, end: this.pos };
    return { type: "operator", start, end: this.pos, op: raw };
  }
}

/* ------------------------------------------------------------------ */
/* Font metrics                                                        */
/* ------------------------------------------------------------------ */

interface FontInfo {
  kind: "simple" | "type0";
  known: boolean;
  widths: Map<number, number>;
  defaultWidth: number;
  ascent: number; // in 1/1000 em
  descent: number;
  standard?: StandardFontEmbedder;
  standardFont?: StandardFonts;
  baseFont?: string;
  flags?: number;
  italicAngle?: number;
  embeddedFont?: EmbeddedFontData & { id: string };
}

const STANDARD_NAMES: Record<string, string> = {
  Helvetica: StandardFonts.Helvetica,
  "Helvetica-Bold": StandardFonts.HelveticaBold,
  "Helvetica-Oblique": StandardFonts.HelveticaOblique,
  "Helvetica-BoldOblique": StandardFonts.HelveticaBoldOblique,
  "Times-Roman": StandardFonts.TimesRoman,
  "Times-Bold": StandardFonts.TimesRomanBold,
  "Times-Italic": StandardFonts.TimesRomanItalic,
  "Times-BoldItalic": StandardFonts.TimesRomanBoldItalic,
  Courier: StandardFonts.Courier,
  "Courier-Bold": StandardFonts.CourierBold,
  "Courier-Oblique": StandardFonts.CourierOblique,
  "Courier-BoldOblique": StandardFonts.CourierBoldOblique,
};

const standardCache = new Map<string, StandardFontEmbedder>();

function getStandardEmbedder(baseFont: string): StandardFontEmbedder | null {
  const clean = baseFont.replace(/^[A-Z]{6}\+/, "");
  const mapped = STANDARD_NAMES[clean];
  if (!mapped) return null;
  if (!standardCache.has(mapped)) {
    try {
      standardCache.set(mapped, StandardFontEmbedder.for(mapped as any));
    } catch {
      return null;
    }
  }
  return standardCache.get(mapped) || null;
}

function readNumber(dict: PDFDict | undefined, key: string, fallback: number): number {
  if (!dict) return fallback;
  const obj = dict.lookupMaybe(PDFName.of(key), PDFNumber);
  return obj ? obj.asNumber() : fallback;
}

function readEmbeddedFont(desc: PDFDict | undefined, baseFont: string): (EmbeddedFontData & { id: string }) | undefined {
  if (!desc) return undefined;
  try {
    let stream = desc.lookup(PDFName.of("FontFile2")) as any;
    if (!stream) {
      const candidate = desc.lookup(PDFName.of("FontFile3")) as any;
      if (candidate?.dict?.get(PDFName.of("Subtype"))?.toString() === "/OpenType") stream = candidate;
    }
    if (!stream?.dict) return undefined;
    const bytes = decodePDFRawStream(stream).decode();
    if (bytes.length < 12) return undefined;
    let hash = 0x811c9dc5;
    for (const byte of bytes) {
      hash ^= byte;
      hash = Math.imul(hash, 0x01000193);
    }
    const clean = baseFont.replace(/^[A-Z]{6}\+/, "") || "EmbeddedFont";
    return { bytes, baseFont: clean, id: `${clean}-${(hash >>> 0).toString(16)}` };
  } catch {
    return undefined;
  }
}

function loadFontInfo(doc: PDFDocument, fontDict: PDFDict | undefined): FontInfo {
  const fallback: FontInfo = {
    kind: "simple",
    known: false,
    widths: new Map(),
    defaultWidth: 500,
    ascent: 800,
    descent: -250,
  };
  if (!fontDict) return fallback;
  const subtype = fontDict.get(PDFName.of("Subtype"))?.toString() ?? "";
  let ascent = 800;
  let descent = -250;
  let flags = 0;
  let italicAngle = 0;
  const dictBaseFont = fontDict.get(PDFName.of("BaseFont"))?.toString()?.replace(/^\//, "") || "";
  const standardFont = STANDARD_NAMES[dictBaseFont.replace(/^[A-Z]{6}\+/, "")] as StandardFonts | undefined;

  const readDescriptor = (desc: PDFDict | undefined) => {
    if (!desc) return;
    ascent = readNumber(desc, "Ascent", ascent);
    descent = readNumber(desc, "Descent", descent);
    flags = readNumber(desc, "Flags", flags);
    italicAngle = readNumber(desc, "ItalicAngle", italicAngle);
  };

  if (subtype.includes("Type0")) {
    const descendants = fontDict.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray);
    const cidFont = descendants?.lookupMaybe(0, PDFDict);
    if (!cidFont) return fallback;
    const descriptor = cidFont.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
    readDescriptor(descriptor);
    const dw = readNumber(cidFont, "DW", 1000);
    const widths = new Map<number, number>();
    const wArray = cidFont.lookupMaybe(PDFName.of("W"), PDFArray);
    if (wArray) {
      try {
        let i = 0;
        while (i < wArray.size()) {
          const first = wArray.lookup(i, PDFNumber)?.asNumber();
          if (first === undefined) {
            i++;
            continue;
          }
          const next = wArray.lookup(i + 1);
          if (next instanceof PDFArray) {
            for (let k = 0; k < next.size(); k++) {
              const w = next.lookup(k, PDFNumber)?.asNumber();
              if (w !== undefined) widths.set(first + k, w);
            }
            i += 2;
          } else if (next instanceof PDFNumber) {
            const last = next.asNumber();
            const w = wArray.lookup(i + 2, PDFNumber)?.asNumber();
            if (w !== undefined) {
              for (let c = first; c <= last && c - first < 65536; c++) widths.set(c, w);
            }
            i += 3;
          } else {
            i++;
          }
        }
      } catch {
        // treat as partial widths; default covers the rest
      }
    }
    const cidBaseFont = cidFont.get(PDFName.of("BaseFont"))?.toString()?.replace(/^\//, "") || "";
    const embeddedFont = readEmbeddedFont(descriptor, cidBaseFont || dictBaseFont);
    return {
      kind: "type0",
      known: widths.size > 0 || dw > 0,
      widths,
      defaultWidth: dw,
      ascent,
      descent,
      baseFont: cidBaseFont || dictBaseFont,
      flags,
      italicAngle,
      embeddedFont,
    };
  }

  if (subtype.includes("Type3")) {
    return fallback;
  }

  // Simple font: Type1 / TrueType / MMType1
  const descriptor = fontDict.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
  readDescriptor(descriptor);
  const baseFont = dictBaseFont;
  const embeddedFont = readEmbeddedFont(descriptor, baseFont);
  const firstChar = readNumber(fontDict, "FirstChar", 0);
  const widthsArray = fontDict.lookupMaybe(PDFName.of("Widths"), PDFArray);
  if (widthsArray && widthsArray.size() > 0) {
    const widths = new Map<number, number>();
    for (let i = 0; i < widthsArray.size(); i++) {
      const w = widthsArray.lookup(i, PDFNumber)?.asNumber();
      if (w !== undefined) widths.set(firstChar + i, w);
    }
    return {
      kind: "simple",
      known: true,
      widths,
      defaultWidth: readNumber(descriptor, "MissingWidth", 0),
      ascent,
      descent,
      standardFont,
      baseFont,
      flags,
      italicAngle,
      embeddedFont,
    };
  }
  const standard = getStandardEmbedder(baseFont);
  if (standard) {
    return {
      kind: "simple",
      known: true,
      widths: new Map(),
      defaultWidth: 0,
      ascent: 718,
      descent: -207,
      standard,
      standardFont,
      baseFont,
      flags,
      italicAngle,
      embeddedFont,
    };
  }
  return fallback;
}

function glyphWidth(info: FontInfo, code: number): number {
  if (info.standard) {
    try {
      const ch = String.fromCharCode(code);
      return info.standard.widthOfTextAtSize(ch, 1000);
    } catch {
      return 500;
    }
  }
  const w = info.widths.get(code);
  if (w !== undefined) return w;
  if (info.defaultWidth > 0) return info.defaultWidth;
  return 500;
}

function splitCodes(info: FontInfo, bytes: Uint8Array): { code: number; isSpace: boolean }[] {
  const codes: { code: number; isSpace: boolean }[] = [];
  if (info.kind === "type0") {
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const code = (bytes[i] << 8) | bytes[i + 1];
      codes.push({ code, isSpace: code === 0x20 });
    }
  } else {
    for (let i = 0; i < bytes.length; i++) {
      codes.push({ code: bytes[i], isSpace: bytes[i] === 0x20 });
    }
  }
  return codes;
}

/* ------------------------------------------------------------------ */
/* Page content extraction                                             */
/* ------------------------------------------------------------------ */

function getPageContentBytes(page: PDFPage): { bytes: Uint8Array; streamCount: number } {
  const leaf = page.node;
  const contents = leaf.Contents();
  const chunks: Uint8Array[] = [];
  const collect = (stream: any) => {
    if (!stream || !stream.dict) return;
    const decoded = decodePDFRawStream(stream).decode();
    chunks.push(decoded);
    chunks.push(Uint8Array.of(0x0a));
  };
  if (!contents) return { bytes: new Uint8Array(), streamCount: 0 };
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const item = contents.lookup(i);
      collect(item);
    }
    return { bytes: concatBytes(chunks), streamCount: contents.size() };
  }
  collect(contents);
  return { bytes: concatBytes(chunks), streamCount: 1 };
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

function asNumber(t: Token | undefined): number | undefined {
  return t && t.type === "number" ? t.numberValue : undefined;
}

function asBytes(t: Token | undefined): Uint8Array | undefined {
  if (!t) return undefined;
  if (t.type === "string" || t.type === "hexstring") return t.bytes;
  return undefined;
}

function overlapRatio(a: TextBounds, b: TextBounds): number {
  const x0 = Math.max(a.x0, b.x0);
  const x1 = Math.min(a.x1, b.x1);
  const y0 = Math.max(a.y0, b.y0);
  const y1 = Math.min(a.y1, b.y1);
  if (x1 <= x0 || y1 <= y0) return 0;
  const inter = (x1 - x0) * (y1 - y0);
  const areaA = Math.max(1e-6, (a.x1 - a.x0) * (a.y1 - a.y0));
  const areaB = Math.max(1e-6, (b.x1 - b.x0) * (b.y1 - b.y0));
  return inter / Math.min(areaA, areaB);
}

function boundsContainCenter(outer: TextBounds, inner: TextBounds): boolean {
  const cx = (inner.x0 + inner.x1) / 2;
  const cy = (inner.y0 + inner.y1) / 2;
  return cx >= outer.x0 && cx <= outer.x1 && cy >= outer.y0 && cy <= outer.y1;
}

function expandBounds(b: TextBounds, pad: number): TextBounds {
  return { x0: b.x0 - pad, y0: b.y0 - pad, x1: b.x1 + pad, y1: b.y1 + pad };
}

export interface TextRemovalReport {
  supported: boolean;
  reason?: string;
  removedOps: number;
  /** Per target: true when every overlapping text run was removed cleanly. */
  removed: boolean[];
  /** Per target: original font metadata detected from the content stream (dry runs and removals). */
  styles?: (TextStyleInfo | null)[];
  embeddedFonts?: Record<string, EmbeddedFontData>;
}

function deriveTextStyle(font: FontInfo): TextStyleInfo {
  const base = (font.baseFont || "").replace(/^[A-Z]{6}\+/, "");
  const lower = base.toLowerCase();
  const flags = font.flags || 0;
  const bold =
    /(^|[^a-z])(bold|black|heavy|semibold|demi|extrabold|ultrabold)/.test(lower) ||
    /-(bold|black|heavy|semibold)$/i.test(base) ||
    (flags & (1 << 18)) !== 0;
  const italic =
    /italic|oblique/.test(lower) || Math.abs(font.italicAngle || 0) > 1 || (flags & (1 << 6)) !== 0;
  const sansHint =
    /sans|hei|yahei|gothic|helvetica|arial|calibri|pingfang|hiragino|verdana|tahoma|dengxian|等线/.test(lower);
  const serifHint = /serif|song|sun|ming|mincho|times|georgia|fangsong|kai|book|gungsuh|batang|宋|楷|仿宋/.test(lower);
  const serif = (flags & 2) !== 0 ? true : sansHint ? false : serifHint ? true : false;
  return {
    baseFont: base,
    flags,
    bold,
    italic,
    serif,
    standardFont: font.standardFont,
    embeddedFontId: font.embeddedFont?.id,
  };
}

interface Edit {
  start: number;
  end: number;
  replacement: Uint8Array;
}

interface TextOpRecord {
  name: string;
  operandStart: number;
  opEnd: number;
  bytes: Uint8Array;
  isQuote?: number; // 1 for ', 2 for "
  aw?: number;
  ac?: number;
}

/**
 * Remove text-show operators whose glyph boxes overlap the given page regions.
 * Rewrites /Contents in place when something was removed. Targets must be in PDF user space.
 */
export function removeTextInRegions(
  doc: PDFDocument,
  page: PDFPage,
  targets: TextBounds[],
  options: { dryRun?: boolean } = {},
): TextRemovalReport {
  const removed = targets.map(() => false);
  const styles: (TextStyleInfo | null)[] = targets.map(() => null);
  const embeddedFonts: Record<string, EmbeddedFontData> = {};
  if (targets.length === 0) {
    return { supported: true, removedOps: 0, removed, styles };
  }
  const expandedTargets = targets.map((t) => expandBounds(t, 1.5));
  const blocked = targets.map(() => false);
  let removedOps = 0;

  let contentBytes: Uint8Array;
  try {
    contentBytes = getPageContentBytes(page).bytes;
  } catch (error) {
    return {
      supported: false,
      reason: "无法解码页面内容流",
      removedOps: 0,
      removed,
      styles,
    };
  }
  if (contentBytes.length === 0) {
    return { supported: true, removedOps: 0, removed, styles };
  }

  const parser = new ContentParser(contentBytes);
  const resources = page.node.Resources();
  const fontResources = resources?.lookupMaybe(PDFName.of("Font"), PDFDict);
  const fontCache = new Map<string, FontInfo>();
  const getFontInfo = (name: string | undefined): FontInfo => {
    if (!name) return loadFontInfo(doc, undefined);
    if (fontCache.has(name)) return fontCache.get(name)!;
    let dict: PDFDict | undefined;
    try {
      dict = fontResources?.lookupMaybe(PDFName.of(name), PDFDict);
    } catch {
      dict = undefined;
    }
    const info = loadFontInfo(doc, dict);
    fontCache.set(name, info);
    return info;
  };

  interface GState {
    ctm: Matrix;
    fontName?: string;
    fontSize: number;
    charSpace: number;
    wordSpace: number;
    hScale: number;
    leading: number;
    rise: number;
  }
  const initialGState: GState = {
    ctm: [...IDENTITY] as Matrix,
    fontSize: 0,
    charSpace: 0,
    wordSpace: 0,
    hScale: 1,
    leading: 0,
    rise: 0,
  };
  let gs: GState = { ...initialGState, ctm: [...IDENTITY] as Matrix };
  let gsStack: GState[] = [];
  let tm: Matrix = [...IDENTITY] as Matrix;
  let tlm: Matrix = [...IDENTITY] as Matrix;

  const edits: Edit[] = [];
  const operands: Token[] = [];
  let supported = true;
  let unsupportedReason: string | undefined;

  const processTextShow = (
    glyphGroups: { bytes: Uint8Array; adjustBefore?: number }[],
    record: TextOpRecord,
  ) => {
    const font = getFontInfo(gs.fontName);
    const fontSize = gs.fontSize;
    const th = gs.hScale;
    const base = multiply(tm, gs.ctm);
    const runCorners: { x: number; y: number }[] = [];
    let cursor = 0;
    let hasGlyph = false;
    const ascentText = (font.ascent / 1000) * fontSize;
    const descentText = (font.descent / 1000) * fontSize;

    const addBox = (x0: number, y0: number, x1: number, y1: number) => {
      const corners = [
        applyMatrix(base, x0, y0),
        applyMatrix(base, x1, y0),
        applyMatrix(base, x1, y1),
        applyMatrix(base, x0, y1),
      ];
      for (const p of corners) runCorners.push(p);
    };

    for (const group of glyphGroups) {
      if (group.adjustBefore) {
        cursor += (-group.adjustBefore / 1000) * fontSize * th;
      }
      if (!group.bytes) continue;
      const codes = splitCodes(font, group.bytes);
      for (const { code, isSpace } of codes) {
        const w0 = glyphWidth(font, code);
        const glyphW = (w0 / 1000) * fontSize * th;
        if (glyphW > 0.01) {
          hasGlyph = true;
          addBox(cursor, gs.rise + descentText, cursor + glyphW, gs.rise + ascentText);
        }
        const wordExtra = isSpace && font.kind === "simple" ? gs.wordSpace : 0;
        cursor += ((w0 / 1000) * fontSize + gs.charSpace + wordExtra) * th;
      }
    }

    // Advance text matrix regardless of removal (keeps following layout intact).
    tm = multiply(translate(cursor, 0), tm);

    if (!hasGlyph) return;
    const bbox: TextBounds = {
      x0: Math.min(...runCorners.map((p) => p.x)),
      y0: Math.min(...runCorners.map((p) => p.y)),
      x1: Math.max(...runCorners.map((p) => p.x)),
      y1: Math.max(...runCorners.map((p) => p.y)),
    };

    let matchedAny = false;
    for (let i = 0; i < targets.length; i++) {
      const target = expandedTargets[i];
      const ratio = overlapRatio(bbox, target);
      const centerIn = boundsContainCenter(target, bbox);
      if (ratio >= 0.45 || centerIn) {
        if (!font.known) {
          blocked[i] = true;
        } else {
          removed[i] = true;
          matchedAny = true;
          if (!styles[i]) styles[i] = deriveTextStyle(font);
          if (font.embeddedFont) {
            const { bytes, baseFont, id } = font.embeddedFont;
            embeddedFonts[id] = { bytes, baseFont };
          }
        }
      }
    }
    if (matchedAny && font.known) {
      removedOps += 1;
      let replacement = "";
      if (record.isQuote === 1) replacement = "T*";
      else if (record.isQuote === 2) replacement = `${record.aw ?? 0} Tw ${record.ac ?? 0} Tc T*`;
      edits.push({
        start: record.operandStart,
        end: record.opEnd,
        replacement: new TextEncoder().encode(replacement),
      });
    }
  };

  try {
    while (true) {
      parser.skipWs();
      if (parser.pos >= contentBytes.length) break;
      const token = parser.parseValue();
      if (!token) break;
      if (token.type !== "operator") {
        operands.push(token);
        continue;
      }
      const op = token.op || "";
      const operandStart = operands.length > 0 ? operands[0].start : token.start;
      const opEnd = token.end;

      switch (op) {
        case "BI":
          supported = false;
          unsupportedReason = "页面包含内联图片";
          break;
        case "q":
          gsStack.push({ ...gs, ctm: [...gs.ctm] as Matrix });
          break;
        case "Q":
          if (gsStack.length > 0) gs = gsStack.pop()!;
          break;
        case "cm": {
          const nums = operands.slice(-6).map((t) => asNumber(t));
          if (nums.length === 6 && nums.every((n) => n !== undefined)) {
            gs.ctm = multiply(nums as Matrix, gs.ctm);
          }
          break;
        }
        case "BT":
          tm = [...IDENTITY] as Matrix;
          tlm = [...IDENTITY] as Matrix;
          break;
        case "Tf": {
          const nameTok = operands[operands.length - 2];
          const size = asNumber(operands[operands.length - 1]);
          if (nameTok?.type === "name" && size !== undefined) {
            gs.fontName = nameTok.name;
            gs.fontSize = size;
          }
          break;
        }
        case "Tc": {
          const v = asNumber(operands[operands.length - 1]);
          if (v !== undefined) gs.charSpace = v;
          break;
        }
        case "Tw": {
          const v = asNumber(operands[operands.length - 1]);
          if (v !== undefined) gs.wordSpace = v;
          break;
        }
        case "Tz": {
          const v = asNumber(operands[operands.length - 1]);
          if (v !== undefined) gs.hScale = v / 100;
          break;
        }
        case "TL": {
          const v = asNumber(operands[operands.length - 1]);
          if (v !== undefined) gs.leading = v;
          break;
        }
        case "Ts": {
          const v = asNumber(operands[operands.length - 1]);
          if (v !== undefined) gs.rise = v;
          break;
        }
        case "Td":
        case "TD": {
          const tx = asNumber(operands[operands.length - 2]);
          const ty = asNumber(operands[operands.length - 1]);
          if (tx !== undefined && ty !== undefined) {
            if (op === "TD") gs.leading = -ty;
            tlm = multiply(translate(tx, ty), tlm);
            tm = [...tlm] as Matrix;
          }
          break;
        }
        case "Tm": {
          const nums = operands.slice(-6).map((t) => asNumber(t));
          if (nums.length === 6 && nums.every((n) => n !== undefined)) {
            tm = [...(nums as Matrix)] as Matrix;
            tlm = [...tm] as Matrix;
          }
          break;
        }
        case "T*": {
          tlm = multiply(translate(0, -gs.leading), tlm);
          tm = [...tlm] as Matrix;
          break;
        }
        case "Tj": {
          const bytes = asBytes(operands[operands.length - 1]);
          if (bytes) {
            processTextShow([{ bytes }], { name: op, operandStart, opEnd, bytes });
          }
          break;
        }
        case "TJ": {
          const arr = operands[operands.length - 1];
          if (arr?.type === "array" && arr.array) {
            const groups: { bytes: Uint8Array; adjustBefore?: number }[] = [];
            let pendingAdjust: number | undefined;
            for (const item of arr.array) {
              if (item.type === "number") {
                pendingAdjust = (pendingAdjust ?? 0) + (item.numberValue ?? 0);
              } else if (item.type === "string" || item.type === "hexstring") {
                groups.push({ bytes: item.bytes!, adjustBefore: pendingAdjust });
                pendingAdjust = undefined;
              }
            }
            if (groups.length > 0) {
              if (pendingAdjust !== undefined) {
                groups.push({ bytes: new Uint8Array(), adjustBefore: pendingAdjust });
              }
              processTextShow(groups, { name: op, operandStart, opEnd, bytes: new Uint8Array() });
            }
          }
          break;
        }
        case "'": {
          const bytes = asBytes(operands[operands.length - 1]);
          tlm = multiply(translate(0, -gs.leading), tlm);
          tm = [...tlm] as Matrix;
          if (bytes) {
            processTextShow([{ bytes }], {
              name: op,
              operandStart,
              opEnd,
              bytes,
              isQuote: 1,
            });
          }
          break;
        }
        case '"': {
          const aw = asNumber(operands[operands.length - 3]);
          const ac = asNumber(operands[operands.length - 2]);
          const bytes = asBytes(operands[operands.length - 1]);
          if (aw !== undefined) gs.wordSpace = aw;
          if (ac !== undefined) gs.charSpace = ac;
          tlm = multiply(translate(0, -gs.leading), tlm);
          tm = [...tlm] as Matrix;
          if (bytes) {
            processTextShow([{ bytes }], {
              name: op,
              operandStart,
              opEnd,
              bytes,
              isQuote: 2,
              aw,
              ac,
            });
          }
          break;
        }
        default:
          break;
      }
      operands.length = 0;
      if (!supported) break;
    }
  } catch (error) {
    return {
      supported: false,
      reason: error instanceof Error ? error.message : "内容流解析失败",
      removedOps: 0,
      removed: targets.map(() => false),
      styles,
    };
  }

  if (!supported) {
    return {
      supported: false,
      reason: unsupportedReason || "页面内容流包含不支持的结构",
      removedOps: 0,
      removed: targets.map(() => false),
      styles,
    };
  }

  if (options.dryRun) {
    return { supported: true, removedOps: 0, removed: targets.map(() => false), styles, embeddedFonts };
  }

  const finalRemoved = removed.map((ok, i) => ok && !blocked[i]);
  if (edits.length === 0) {
    return { supported: true, removedOps: 0, removed: finalRemoved, styles };
  }

  // Apply edits from the end so offsets stay valid.
  edits.sort((a, b) => b.start - a.start);
  let output = contentBytes;
  for (const edit of edits) {
    if (edit.end > output.length || edit.start < 0) continue;
    const next = new Uint8Array(output.length - (edit.end - edit.start) + edit.replacement.length);
    next.set(output.subarray(0, edit.start), 0);
    next.set(edit.replacement, edit.start);
    next.set(output.subarray(edit.end), edit.start + edit.replacement.length);
    output = next;
  }

  // Replace page content with the rewritten stream.
  try {
    const stream = doc.context.flateStream(output);
    const ref = doc.context.register(stream);
    page.node.set(PDFName.of("Contents"), ref);
  } catch (error) {
    return {
      supported: false,
      reason: "无法写回页面内容流",
      removedOps: 0,
      removed: targets.map(() => false),
      styles,
    };
  }

  return { supported: true, removedOps, removed: finalRemoved, styles, embeddedFonts };
}

/** Convert a point in PDF.js viewport (scale 1) coordinates to PDF user space. */
export function viewportToUserPoint(
  transform: [number, number, number, number, number, number],
  x: number,
  y: number,
): { x: number; y: number } {
  const [a, b, c, d, e, f] = transform;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) return { x, y };
  const px = x - e;
  const py = y - f;
  return {
    x: (px * d - py * c) / det,
    y: (-px * b + py * a) / det,
  };
}

/** Convert a bounding box in viewport coordinates to a PDF user-space bounding box. */
export function viewportRectToUserBounds(
  transform: [number, number, number, number, number, number],
  rect: TextBounds,
): TextBounds {
  const pts = [
    viewportToUserPoint(transform, rect.x0, rect.y0),
    viewportToUserPoint(transform, rect.x1, rect.y0),
    viewportToUserPoint(transform, rect.x1, rect.y1),
    viewportToUserPoint(transform, rect.x0, rect.y1),
  ];
  return {
    x0: Math.min(...pts.map((p) => p.x)),
    y0: Math.min(...pts.map((p) => p.y)),
    x1: Math.max(...pts.map((p) => p.x)),
    y1: Math.max(...pts.map((p) => p.y)),
  };
}
