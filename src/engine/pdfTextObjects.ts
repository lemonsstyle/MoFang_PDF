import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  decodePDFRawStream,
  type PDFPage,
} from "pdf-lib";
import { getFontCodec, type FontCodec } from "./fontCodec";
import { multiply, viewportToUserPoint, viewportRectToUserBounds, type Matrix } from "./contentStream";
import type { TextBounds } from "../lib/types";

export { viewportToUserPoint, viewportRectToUserBounds };
export type { Matrix };

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

interface Token {
  type: "number" | "name" | "string" | "hexstring" | "array" | "dict" | "operator" | "other";
  start: number;
  end: number;
  numberValue?: number;
  name?: string;
  bytes?: Uint8Array;
  array?: Token[];
  op?: string;
}

class StreamTokenizer {
  pos = 0;
  constructor(readonly bytes: Uint8Array) {}

  skipWs(): void {
    const b = this.bytes;
    while (this.pos < b.length) {
      const c = b[this.pos];
      if (WS.has(c)) this.pos++;
      else if (c === 0x25) {
        while (this.pos < b.length && b[this.pos] !== 0x0a && b[this.pos] !== 0x0d) this.pos++;
      } else break;
    }
  }

  parseValue(): Token | null {
    this.skipWs();
    if (this.pos >= this.bytes.length) return null;
    const b = this.bytes;
    const start = this.pos;
    const c = b[this.pos];

    if (c === 0x5b) {
      this.pos++;
      const items: Token[] = [];
      while (true) {
        this.skipWs();
        if (this.pos >= b.length) throw new Error("unbalanced array");
        if (b[this.pos] === 0x5d) {
          this.pos++;
          break;
        }
        const item = this.parseValue();
        if (!item) throw new Error("bad array item");
        items.push(item);
      }
      return { type: "array", start, end: this.pos, array: items };
    }
    if (c === 0x3c && b[this.pos + 1] === 0x3c) {
      this.pos += 2;
      while (true) {
        this.skipWs();
        if (this.pos >= b.length) throw new Error("unbalanced dict");
        if (b[this.pos] === 0x3e && b[this.pos + 1] === 0x3e) {
          this.pos += 2;
          break;
        }
        const key = this.parseValue();
        if (!key) throw new Error("bad dict key");
        if (key.type === "operator" && b[this.pos] === 0x3e && b[this.pos + 1] === 0x3e) {
          this.pos -= 1;
          continue;
        }
        this.parseValue();
      }
      return { type: "dict", start, end: this.pos };
    }
    if (c === 0x3c) {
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
      if (this.pos < b.length) this.pos++;
      if (hex.length % 2 === 1) hex.push(0);
      const out = new Uint8Array(hex.length / 2);
      for (let i = 0; i < out.length; i++) out[i] = (hex[i * 2] << 4) | hex[i * 2 + 1];
      return { type: "hexstring", start, end: this.pos, bytes: out };
    }
    if (c === 0x28) {
      this.pos++;
      const out: number[] = [];
      let depth = 1;
      while (this.pos < b.length && depth > 0) {
        let ch = b[this.pos++];
        if (ch === 0x5c) {
          if (this.pos >= b.length) break;
          const esc = b[this.pos++];
          const map: Record<number, number> = {
            0x6e: 0x0a, 0x72: 0x0d, 0x74: 0x09, 0x62: 0x08, 0x66: 0x0c,
            0x28: 0x28, 0x29: 0x29, 0x5c: 0x5c,
          };
          if (esc === 0x0d) {
            if (b[this.pos] === 0x0a) this.pos++;
          } else if (esc === 0x0a) {
            // continuation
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
      this.pos++;
      let name = "";
      while (this.pos < b.length) {
        const ch = b[this.pos];
        if (WS.has(ch) || DELIM.has(ch)) break;
        if (ch === 0x23 && this.pos + 2 < b.length) {
          const hex = parseInt(String.fromCharCode(b[this.pos + 1], b[this.pos + 2]), 16);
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
      while (this.pos < b.length && !WS.has(b[this.pos]) && !DELIM.has(b[this.pos])) this.pos++;
      const raw = latin1(b.subarray(start, this.pos));
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(raw)) {
        return { type: "number", start, end: this.pos, numberValue: Number(raw) };
      }
      return { type: "operator", start, end: this.pos, op: raw };
    }
    if (DELIM.has(c)) {
      this.pos++;
      return { type: "operator", start, end: this.pos, op: String.fromCharCode(c) };
    }
    while (this.pos < b.length && !WS.has(b[this.pos]) && !DELIM.has(b[this.pos])) this.pos++;
    const raw = latin1(b.subarray(start, this.pos));
    return { type: "operator", start, end: this.pos, op: raw };
  }

  skipInlineImageAfterBI(): void {
    // Consume key/value tokens until ID operator, then binary payload until EI delimiter.
    let guard = 0;
    while (this.pos < this.bytes.length && guard++ < 10000) {
      const tok = this.parseValue();
      if (!tok) return;
      if (tok.type === "operator" && tok.op === "ID") {
        const b = this.bytes;
        // Exactly one whitespace byte follows ID per PDF spec.
        if (this.pos < b.length && WS.has(b[this.pos])) this.pos++;
        while (this.pos < b.length - 2) {
          const p = b[this.pos];
          if (p === 0x45 && WS.has(b[this.pos - 1]) && b[this.pos + 1] === 0x49) {
            const after = b[this.pos + 2];
            if (after === undefined || WS.has(after) || DELIM.has(after)) {
              this.pos += 2;
              return;
            }
          }
          this.pos++;
        }
        this.pos = b.length;
        return;
      }
    }
  }
}

function latin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return out;
}

export interface BytePatch {
  start: number;
  end: number;
  text: string;
}

export interface CodeGlyph {
  code: number;
  byteOffset: number;
  byteLength: number;
  /** Cursor position in text space at glyph start (including TJ adjustments). */
  cursorStart: number;
  advanceText: number;
  centerUser: { x: number; y: number };
}

export interface StringElementSpan {
  tokenStart: number;
  tokenEnd: number;
  byteStartInRun: number;
  byteLength: number;
}

export interface TextRun {
  id: string;
  index: number;
  streamId: string;
  opName: string;
  operandStart: number;
  opEnd: number;
  stringTokenStart: number;
  stringTokenEnd: number;
  stringElements: StringElementSpan[];
  isQuote: 0 | 1 | 2;
  quoteAw?: number;
  quoteAc?: number;
  bytes: Uint8Array;
  codes: CodeGlyph[];
  /** UTF-16 start offset of each code's decoded text within `text`. */
  codeCharStart: number[];
  text: string;
  renderingMode: number;
  clipped: boolean;
  fontName: string;
  codec: FontCodec;
  fontSize: number;
  charSpace: number;
  wordSpace: number;
  hScale: number;
  rise: number;
  leading: number;
  tm: Matrix;
  ctm: Matrix;
  base: Matrix;
  color: { r: number; g: number; b: number };
  visualFontSize: number;
  textWidth: number;
  baselineStart: { x: number; y: number };
  direction: { x: number; y: number };
  upVector: { x: number; y: number };
  bounds: TextBounds;
}

export interface StreamContext {
  id: string;
  kind: "page" | "xobject";
  bytes: Uint8Array;
  resources: PDFDict | undefined;
  patches: BytePatch[];
  xobj?: {
    parentStreamId: string;
    doOperandStart: number;
    doEnd: number;
    xobjDict: PDFDict;
  };
  /** New font resource names -> PDFRef (or PDFDict) added into this stream's Resources. */
  addedFonts: Map<string, PDFName | object>;
  addedXObjects: Map<string, any>;
}

export interface PageTextIndex {
  page: PDFPage;
  pageResources: PDFDict | undefined;
  runs: TextRun[];
  streams: Map<string, StreamContext>;
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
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

function getContentBytes(doc: PDFDocument, holder: PDFDict | PDFPage["node"]): Uint8Array | null {
  const contents = holder.lookup(PDFName.of("Contents")) as any;
  if (!contents) return null;
  try {
    if (contents instanceof PDFArray) {
      const chunks: Uint8Array[] = [];
      for (let i = 0; i < contents.size(); i++) {
        const item = contents.lookup(i) as any;
        if (!item?.dict) continue;
        chunks.push(decodePDFRawStream(item).decode(), Uint8Array.of(0x0a));
      }
      return concatChunks(chunks);
    }
    if ((contents as any).dict) return decodePDFRawStream(contents as any).decode();
  } catch {
    return null;
  }
  return null;
}

function resolveColorSpaceRgb(operands: Token[], op: string): { r: number; g: number; b: number } | null {
  const nums = operands.map((t) => (t.type === "number" ? t.numberValue! : NaN));
  if (op === "rg" && nums.length >= 3 && nums.every((n) => Number.isFinite(n))) {
    return { r: clamp01(nums[0]), g: clamp01(nums[1]), b: clamp01(nums[2]) };
  }
  if (op === "g" && nums.length >= 1 && Number.isFinite(nums[0])) {
    const v = clamp01(nums[0]);
    return { r: v, g: v, b: v };
  }
  if (op === "k" && nums.length >= 4 && nums.every((n) => Number.isFinite(n))) {
    const [c, m, y, k] = nums;
    return { r: clamp01(1 - Math.min(1, c + k)), g: clamp01(1 - Math.min(1, m + k)), b: clamp01(1 - Math.min(1, y + k)) };
  }
  if ((op === "sc" || op === "scn")) {
    if (nums.length === 1 && Number.isFinite(nums[0])) {
      const v = clamp01(nums[0]);
      return { r: v, g: v, b: v };
    }
    if (nums.length === 3 && nums.every((n) => Number.isFinite(n))) {
      return { r: clamp01(nums[0]), g: clamp01(nums[1]), b: clamp01(nums[2]) };
    }
    if (nums.length === 4 && nums.every((n) => Number.isFinite(n))) {
      const [c, m, y, k] = nums;
      return { r: clamp01(1 - Math.min(1, c + k)), g: clamp01(1 - Math.min(1, m + k)), b: clamp01(1 - Math.min(1, y + k)) };
    }
  }
  return null;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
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

export function indexPageTextObjects(doc: PDFDocument, page: PDFPage): PageTextIndex {
  const streams = new Map<string, StreamContext>();
  const runs: TextRun[] = [];
  const pageResources = page.node.Resources();
  let runCounter = 0;
  let streamCounter = 0;

  const addStreamContext = (
    bytes: Uint8Array,
    resources: PDFDict | undefined,
    kind: "page" | "xobject",
    xobjInfo?: StreamContext["xobj"],
  ): StreamContext => {
    const id = kind === "page" ? "page" : `xobj:${streamCounter++}`;
    const ctx: StreamContext = {
      id,
      kind,
      bytes,
      resources,
      patches: [],
      xobj: xobjInfo,
      addedFonts: new Map(),
      addedXObjects: new Map(),
    };
    streams.set(id, ctx);
    return ctx;
  };

  const processStream = (
    bytes: Uint8Array,
    resources: PDFDict | undefined,
    initialCtm: Matrix,
    ctx: StreamContext,
    depth: number,
    visitedXObjs: Set<string>,
  ) => {
    const fontResources = resources?.lookupMaybe(PDFName.of("Font"), PDFDict);
    const xobjResources = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    const tokenizer = new StreamTokenizer(bytes);

    interface GState {
      ctm: Matrix;
      fontName?: string;
      fontSize: number;
      charSpace: number;
      wordSpace: number;
      hScale: number;
      leading: number;
      rise: number;
      renderMode: number;
      clipped: boolean;
      color: { r: number; g: number; b: number };
    }
    let gs: GState = {
      ctm: [...initialCtm] as Matrix,
      fontSize: 0,
      charSpace: 0,
      wordSpace: 0,
      hScale: 1,
      leading: 0,
      rise: 0,
      renderMode: 0,
      clipped: false,
      color: { r: 0, g: 0, b: 0 },
    };
    const gsStack: GState[] = [];
    let pendingClip = false;
    let tm: Matrix = [...IDENTITY] as Matrix;
    let tlm: Matrix = [...IDENTITY] as Matrix;
    const operands: Token[] = [];
    const fontCache = new Map<string, { codec: FontCodec; dict: PDFDict } | null>();

    const getFont = (name: string | undefined): { codec: FontCodec; dict: PDFDict } | null => {
      if (!name) return null;
      if (fontCache.has(name)) return fontCache.get(name)!;
      let dict: PDFDict | undefined;
      try {
        dict = fontResources?.lookupMaybe(PDFName.of(name), PDFDict);
      } catch {
        dict = undefined;
      }
      const entry = dict ? { codec: getFontCodec(doc, dict), dict } : null;
      fontCache.set(name, entry);
      return entry;
    };

    const processTextShow = (
      groups: { bytes: Uint8Array; adjustBefore?: number; tokenStart?: number; tokenEnd?: number }[],
      info: { opName: string; operandStart: number; opEnd: number; stringTokenStart: number; stringTokenEnd: number; isQuote: 0 | 1 | 2; quoteAw?: number; quoteAc?: number },
    ) => {
      const fontEntry = getFont(gs.fontName);
      const codec = fontEntry?.codec;
      const fontSize = gs.fontSize;
      const th = gs.hScale;
      const tmStart: Matrix = [...tm] as Matrix;
      const base = multiply(tmStart, gs.ctm);
      const runCorners: { x: number; y: number }[] = [];
      const codes: CodeGlyph[] = [];
      const stringElements: StringElementSpan[] = [];
      let cursor = 0;
      const ascentText = codec ? (codec.ascent / 1000) * fontSize : 0.8 * fontSize;
      const descentText = codec ? (codec.descent / 1000) * fontSize : -0.2 * fontSize;

      const chunks: Uint8Array[] = [];
      const codeStrings: string[] = [];
      const codeCharStart: number[] = [];
      let decodedLength = 0;
      let byteOffsetInRun = 0;

      for (const group of groups) {
        if (group.adjustBefore) cursor += (-group.adjustBefore / 1000) * fontSize * th;
        const gStartInRun = byteOffsetInRun;
        if (group.bytes && group.bytes.length > 0) {
          chunks.push(group.bytes);
          const groupBytes = group.bytes;
          const bcl = codec ? (codec.kind === "type0" ? codec.codeLength : 1) : 1;
          for (let bi = 0; bi + bcl <= groupBytes.length; bi += bcl) {
            let code = 0;
            for (let b = 0; b < bcl; b++) code = (code << 8) | groupBytes[bi + b];
            const w0 = codec ? codec.widthOfCode(code) : 500;
            const glyphW = (w0 / 1000) * fontSize * th;
            const wordExtra = codec?.kind === "simple" && code === 0x20 ? gs.wordSpace : 0;
            const advance = ((w0 / 1000) * fontSize + gs.charSpace + wordExtra) * th;
            const corners = [
              applyM(base, cursor, gs.rise + descentText),
              applyM(base, cursor + glyphW, gs.rise + descentText),
              applyM(base, cursor + glyphW, gs.rise + ascentText),
              applyM(base, cursor, gs.rise + ascentText),
            ];
            for (const p of corners) runCorners.push(p);
            codes.push({
              code,
              byteOffset: byteOffsetInRun + bi,
              byteLength: bcl,
              cursorStart: cursor,
              advanceText: advance,
              centerUser: applyM(base, cursor + glyphW / 2, gs.rise + (ascentText + descentText) / 2),
            });
            const codeText = codec ? codec.decodeBytes(groupBytes.subarray(bi, bi + bcl)) : "";
            codeStrings.push(codeText);
            codeCharStart.push(decodedLength);
            decodedLength += codeText.length;
            cursor += advance;
          }
          byteOffsetInRun += groupBytes.length;
          if (group.tokenStart !== undefined && group.tokenEnd !== undefined) {
            stringElements.push({
              tokenStart: group.tokenStart,
              tokenEnd: group.tokenEnd,
              byteStartInRun: gStartInRun,
              byteLength: byteOffsetInRun - gStartInRun,
            });
          }
        }
      }
      const combinedBytes = concatChunks(chunks);

      // Advance text matrix regardless of whether this run is edited.
      tm = multiply([1, 0, 0, 1, cursor, 0], tm);

      if (runCorners.length === 0 || !fontEntry || !codec) return;
      const bbox: TextBounds = {
        x0: Math.min(...runCorners.map((p) => p.x)),
        y0: Math.min(...runCorners.map((p) => p.y)),
        x1: Math.max(...runCorners.map((p) => p.x)),
        y1: Math.max(...runCorners.map((p) => p.y)),
      };

      const baselineStart = applyM(base, 0, gs.rise);
      const xAxisEnd = applyM(base, 1, gs.rise);
      const dx = xAxisEnd.x - baselineStart.x;
      const dy = xAxisEnd.y - baselineStart.y;
      const dLen = Math.hypot(dx, dy) || 1;
      const dir = { x: dx / dLen, y: dy / dLen };
      const yAxisEnd = applyM(base, 0, gs.rise + 1);
      const ux = yAxisEnd.x - baselineStart.x;
      const uy = yAxisEnd.y - baselineStart.y;
      const uLen = Math.hypot(ux, uy) || 1;
      const upVector = { x: ux / uLen, y: uy / uLen };
      const scaleY = Math.hypot(base[2], base[3]) || 1;

      const index = runCounter++;
      runs.push({
        id: `r${index}`,
        index,
        streamId: ctx.id,
        opName: info.opName,
        operandStart: info.operandStart,
        opEnd: info.opEnd,
        stringTokenStart: info.stringTokenStart,
        stringTokenEnd: info.stringTokenEnd,
        stringElements,
        isQuote: info.isQuote,
        quoteAw: info.quoteAw,
        quoteAc: info.quoteAc,
        bytes: combinedBytes,
        codes,
        codeCharStart,
        text: codeStrings.join(""),
        renderingMode: gs.renderMode,
        clipped: gs.clipped,
        fontName: gs.fontName!,
        codec,
        fontSize,
        charSpace: gs.charSpace,
        wordSpace: gs.wordSpace,
        hScale: gs.hScale,
        rise: gs.rise,
        leading: gs.leading,
        tm: tmStart,
        ctm: [...gs.ctm] as Matrix,
        base,
        color: { ...gs.color },
        visualFontSize: fontSize * scaleY,
        textWidth: cursor,
        baselineStart,
        direction: dir,
        upVector,
        bounds: bbox,
      });
    };

    const num = (t: Token | undefined) => (t && t.type === "number" ? t.numberValue : undefined);
    const strBytes = (t: Token | undefined) =>
      t && (t.type === "string" || t.type === "hexstring") ? t.bytes : undefined;

    try {
      while (true) {
        tokenizer.skipWs();
        if (tokenizer.pos >= bytes.length) break;
        const token = tokenizer.parseValue();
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
            tokenizer.skipInlineImageAfterBI();
            operands.length = 0;
            continue;
          case "q":
            gsStack.push({ ...gs, ctm: [...gs.ctm] as Matrix, color: { ...gs.color } });
            break;
          case "Q":
            if (gsStack.length > 0) gs = gsStack.pop()!;
            break;
          case "cm": {
            const nums = operands.slice(-6).map(num);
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
            const size = num(operands[operands.length - 1]);
            if (nameTok?.type === "name" && size !== undefined) {
              gs.fontName = nameTok.name;
              gs.fontSize = size;
            }
            break;
          }
          case "Tc": {
            const v = num(operands[operands.length - 1]);
            if (v !== undefined) gs.charSpace = v;
            break;
          }
          case "Tw": {
            const v = num(operands[operands.length - 1]);
            if (v !== undefined) gs.wordSpace = v;
            break;
          }
          case "Tz": {
            const v = num(operands[operands.length - 1]);
            if (v !== undefined) gs.hScale = v / 100;
            break;
          }
          case "TL": {
            const v = num(operands[operands.length - 1]);
            if (v !== undefined) gs.leading = v;
            break;
          }
          case "Ts": {
            const v = num(operands[operands.length - 1]);
            if (v !== undefined) gs.rise = v;
            break;
          }
          case "Tr": {
            const v = num(operands[operands.length - 1]);
            if (v !== undefined) gs.renderMode = v;
            break;
          }
          case "W":
          case "W*":
            pendingClip = true;
            break;
          case "n":
            if (pendingClip) gs.clipped = true;
            pendingClip = false;
            break;
          case "rg":
          case "g":
          case "k":
          case "sc":
          case "scn": {
            const col = resolveColorSpaceRgb(operands.slice(-4), op);
            if (col) gs.color = col;
            break;
          }
          case "Td":
          case "TD": {
            const tx = num(operands[operands.length - 2]);
            const ty = num(operands[operands.length - 1]);
            if (tx !== undefined && ty !== undefined) {
              if (op === "TD") gs.leading = -ty;
              tlm = multiply([1, 0, 0, 1, tx, ty], tlm);
              tm = [...tlm] as Matrix;
            }
            break;
          }
          case "Tm": {
            const nums = operands.slice(-6).map(num);
            if (nums.length === 6 && nums.every((n) => n !== undefined)) {
              tm = nums as Matrix;
              tlm = [...tm] as Matrix;
            }
            break;
          }
          case "T*":
            tlm = multiply([1, 0, 0, 1, 0, -gs.leading], tlm);
            tm = [...tlm] as Matrix;
            break;
          case "Tj": {
            const bytesVal = strBytes(operands[operands.length - 1]);
            const tok = operands[operands.length - 1];
            if (bytesVal && tok) {
              processTextShow([{ bytes: bytesVal, tokenStart: tok.start, tokenEnd: tok.end }], {
                opName: op, operandStart, opEnd,
                stringTokenStart: tok.start, stringTokenEnd: tok.end, isQuote: 0,
              });
            }
            break;
          }
          case "TJ": {
            const arr = operands[operands.length - 1];
            if (arr?.type === "array" && arr.array) {
              const groups: { bytes: Uint8Array; adjustBefore?: number; tokenStart?: number; tokenEnd?: number }[] = [];
              let pendingAdjust: number | undefined;
              for (const item of arr.array) {
                if (item.type === "number") {
                  pendingAdjust = (pendingAdjust ?? 0) + (item.numberValue ?? 0);
                } else if (item.type === "string" || item.type === "hexstring") {
                  groups.push({ bytes: item.bytes!, adjustBefore: pendingAdjust, tokenStart: item.start, tokenEnd: item.end });
                  pendingAdjust = undefined;
                }
              }
              if (groups.length > 0) {
                const firstGroup = groups[0];
                const lastGroup = groups[groups.length - 1];
                processTextShow(groups, {
                  opName: op,
                  operandStart,
                  opEnd,
                  stringTokenStart: firstGroup.tokenStart ?? operandStart,
                  stringTokenEnd: lastGroup.tokenEnd ?? opEnd,
                  isQuote: 0,
                });
              }
            }
            break;
          }
          case "'": {
            const tok = operands[operands.length - 1];
            const bytesVal = strBytes(tok);
            tlm = multiply([1, 0, 0, 1, 0, -gs.leading], tlm);
            tm = [...tlm] as Matrix;
            if (bytesVal && tok) {
              processTextShow([{ bytes: bytesVal, tokenStart: tok.start, tokenEnd: tok.end }], {
                opName: op, operandStart, opEnd,
                stringTokenStart: tok.start, stringTokenEnd: tok.end, isQuote: 1,
              });
            }
            break;
          }
          case '"': {
            const aw = num(operands[operands.length - 3]);
            const ac = num(operands[operands.length - 2]);
            const tok = operands[operands.length - 1];
            const bytesVal = strBytes(tok);
            if (aw !== undefined) gs.wordSpace = aw;
            if (ac !== undefined) gs.charSpace = ac;
            tlm = multiply([1, 0, 0, 1, 0, -gs.leading], tlm);
            tm = [...tlm] as Matrix;
            if (bytesVal && tok) {
              processTextShow([{ bytes: bytesVal, tokenStart: tok.start, tokenEnd: tok.end }], {
                opName: op, operandStart, opEnd,
                stringTokenStart: tok.start, stringTokenEnd: tok.end, isQuote: 2, quoteAw: aw, quoteAc: ac,
              });
            }
            break;
          }
          case "Do": {
            try {
              const nameTok = operands[operands.length - 1];
              if (depth < 12 && nameTok?.type === "name" && nameTok.name && xobjResources) {
                const refKey: string = nameTok.name;
                const xobjRef = xobjResources.get(PDFName.of(refKey));
                const refId = xobjRef?.toString() || refKey;
                const xobjStream = xobjResources.lookup(PDFName.of(refKey)) as any;
                if (xobjStream?.dict && xobjStream.dict.get(PDFName.of("Subtype"))?.toString() === "/Form") {
                  const visitKey = `${refId}:${gs.ctm.map((n) => n.toFixed(3)).join(",")}`;
                  if (!visitedXObjs.has(visitKey)) {
                    const childBytes = decodePDFRawStream(xobjStream).decode();
                    const childResources = xobjStream.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) || resources;
                    let childMatrix: Matrix = [...IDENTITY] as Matrix;
                    const matArr = xobjStream.dict.lookupMaybe(PDFName.of("Matrix"), PDFArray);
                    if (matArr && matArr.size() >= 6) {
                      const mNums: number[] = [];
                      for (let i = 0; i < 6; i++) mNums.push(matArr.lookup(i, PDFNumber)?.asNumber() ?? (i % 3 === 0 ? 1 : 0));
                      childMatrix = mNums as Matrix;
                    }
                    const childCtm = multiply(childMatrix, gs.ctm);
                    const childCtx = addStreamContext(childBytes, childResources, "xobject", {
                      parentStreamId: ctx.id,
                      doOperandStart: operandStart,
                      doEnd: opEnd,
                      xobjDict: xobjStream.dict,
                    });
                    visitedXObjs.add(visitKey);
                    processStream(childBytes, childResources, childCtm, childCtx, depth + 1, visitedXObjs);
                    visitedXObjs.delete(visitKey);
                  }
                }
              }
            } catch {
              // skip unreadable XObject
            }
            break;
          }
          default:
            break;
        }
        operands.length = 0;
      }
    } catch (err) {
      if ((globalThis as any).__DBG_TEXTEDIT) console.error('indexer error:', err);
    }
  };

  const pageBytes = getContentBytes(doc, page.node);
  const rootCtx = addStreamContext(pageBytes || new Uint8Array(), pageResources, "page");
  if (pageBytes && pageBytes.length > 0) {
    processStream(pageBytes, pageResources, [1, 0, 0, 1, 0, 0], rootCtx, 0, new Set());
  }
  return { page, pageResources, runs, streams };
}

function applyM(m: Matrix, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

export function applyBytePatches(bytes: Uint8Array, patches: BytePatch[]): Uint8Array {
  if (patches.length === 0) return bytes;
  const sorted = [...patches].sort((a, b) => b.start - a.start);
  const encoder = new TextEncoder();
  let out = bytes;
  for (const patch of sorted) {
    if (patch.start < 0 || patch.end > out.length || patch.end < patch.start) continue;
    const rep = encoder.encode(patch.text);
    const next = new Uint8Array(out.length - (patch.end - patch.start) + rep.length);
    next.set(out.subarray(0, patch.start), 0);
    next.set(rep, patch.start);
    next.set(out.subarray(patch.end), patch.start + rep.length);
    out = next;
  }
  return out;
}

/** Score how well a run overlaps a target user-space region. */
export function runMatchScore(run: TextRun, targetUser: TextBounds, expectedText?: string): number {
  const ratio = overlapRatio(run.bounds, targetUser);
  const cx = (run.bounds.x0 + run.bounds.x1) / 2;
  const cy = (run.bounds.y0 + run.bounds.y1) / 2;
  const centerInside = cx >= targetUser.x0 && cx <= targetUser.x1 && cy >= targetUser.y0 && cy <= targetUser.y1;
  const invisible = run.renderingMode === 3 || run.renderingMode === 7;
  let score = ratio * 2;
  if (centerInside) score += 0.5;
  if (invisible) score -= 0.9;
  if (score < 0.2) return 0;
  if (expectedText) {
    const norm = (s: string) => s.replace(/\s+/g, "");
    const a = norm(run.text);
    const b = norm(expectedText);
    if (b && a) {
      if (a === b) score += 2;
      else if (a.includes(b) || b.includes(a)) score += 1;
    }
  }
  return score;
}

/** Determine code index range [c0, c1) of a run covered by target user-space box. */
export function runCodeRangeForTarget(run: TextRun, targetUser: TextBounds): { c0: number; c1: number } {
  const n = run.codes.length;
  if (n === 0) return { c0: 0, c1: 0 };
  // Fraction of THIS RUN's area that lies inside the target box (not inter/minArea).
  const x0 = Math.max(run.bounds.x0, targetUser.x0);
  const x1 = Math.min(run.bounds.x1, targetUser.x1);
  const y0 = Math.max(run.bounds.y0, targetUser.y0);
  const y1 = Math.min(run.bounds.y1, targetUser.y1);
  const interArea = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const runArea = Math.max(1e-6, (run.bounds.x1 - run.bounds.x0) * (run.bounds.y1 - run.bounds.y0));
  const runContained = interArea / runArea;
  if (runContained >= 0.8) return { c0: 0, c1: n };
  // Partial overlap: pick glyphs whose centre lies inside the target span (with a small horizontal tolerance).
  const dir = run.direction;
  const targetPts = [
    { x: targetUser.x0, y: targetUser.y0 },
    { x: targetUser.x1, y: targetUser.y0 },
    { x: targetUser.x0, y: targetUser.y1 },
    { x: targetUser.x1, y: targetUser.y1 },
  ];
  const proj = (p: { x: number; y: number }) => p.x * dir.x + p.y * dir.y;
  const tMin = Math.min(...targetPts.map(proj));
  const tMax = Math.max(...targetPts.map(proj));
  const tol = Math.max(run.visualFontSize * 0.25, 1);
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    const cp = proj(run.codes[i].centerUser);
    if (cp >= tMin - tol && cp <= tMax + tol) indices.push(i);
  }
  if (indices.length === 0) return { c0: 0, c1: 0 };
  let c0 = indices[0];
  let c1 = indices[indices.length - 1] + 1;
  const codeTextAt = (i: number) => {
    const s = run.codeCharStart[i] ?? 0;
    const e = i + 1 < run.codeCharStart.length ? run.codeCharStart[i + 1] : run.text.length;
    return run.text.slice(s, e);
  };
  const isWordChar = (s: string) => /^[A-Za-z0-9_'’-]$/.test(s);
  while (c0 > 0 && isWordChar(codeTextAt(c0)) && isWordChar(codeTextAt(c0 - 1))) c0--;
  while (c1 < n && isWordChar(codeTextAt(c1 - 1)) && isWordChar(codeTextAt(c1))) c1++;
  return { c0, c1 };
}

