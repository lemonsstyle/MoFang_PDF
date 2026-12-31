import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  StandardFontEmbedder,
  StandardFonts,
  decodePDFRawStream,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { EmbeddedFontData } from "../lib/types";

export interface FontCodec {
  fontDict: PDFDict;
  kind: "simple" | "type0";
  baseFont: string;
  flags: number;
  italicAngle: number;
  ascent: number;
  descent: number;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  monospace: boolean;
  stemV: number;
  capHeight: number;
  hasEmbeddedFont: boolean;
  embeddedFont?: EmbeddedFontData & { id: string };
  standardFont?: StandardFonts;
  /** Default number of bytes per character code (1 for simple, 2 for Identity-H). */
  codeLength: number;
  /** Optional explicit codespace lengths (from Encoding CMap stream). */
  codeLengthFor?: (code: number) => number;
  decodeBytes(bytes: Uint8Array): string;
  /** Encodes as many characters as the font encoding covers. */
  encode(text: string): { bytes: Uint8Array; encodedCount: number; missing: string[] };
  canEncodeChar(ch: string): boolean;
  /** Width in 1/1000 text units for a character code. */
  widthOfCode(code: number): number;
  codeToUnicode: Map<number, string>;
}

const STANDARD_NAMES: Record<string, StandardFonts> = {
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
  Symbol: StandardFonts.Symbol,
  ZapfDingbats: StandardFonts.ZapfDingbats,
};

const standardEmbedderCache = new Map<string, StandardFontEmbedder | null>();

function getStandardEmbedder(baseFont: string): StandardFontEmbedder | null {
  const clean = baseFont.replace(/^[A-Z]{6}\+/, "").replace(/-[0-9]+$/, "");
  const mapped = STANDARD_NAMES[baseFont.replace(/^[A-Z]{6}\+/, "")] ?? STANDARD_NAMES[clean];
  if (!mapped) return null;
  if (!standardEmbedderCache.has(mapped)) {
    try {
      standardEmbedderCache.set(mapped, StandardFontEmbedder.for(mapped as any));
    } catch {
      standardEmbedderCache.set(mapped, null);
    }
  }
  return standardEmbedderCache.get(mapped) || null;
}

function winAnsiMap(): Map<number, string> {
  const map = new Map<number, string>();
  for (let i = 0x20; i <= 0x7e; i++) map.set(i, String.fromCharCode(i));
  for (let i = 0xa0; i <= 0xff; i++) map.set(i, String.fromCharCode(i));
  const specials: Record<number, number> = {
    0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026,
    0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
    0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019,
    0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
    0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153,
    0x9e: 0x017e, 0x9f: 0x0178,
  };
  for (const [k, v] of Object.entries(specials)) map.set(Number(k), String.fromCharCode(v));
  return map;
}

function macRomanMap(): Map<number, string> {
  const map = winAnsiMap();
  for (let i = 0x20; i <= 0x7e; i++) map.set(i, String.fromCharCode(i));
  const high = [
    0xc4, 0xc5, 0xc7, 0xc9, 0xd1, 0xd6, 0xdc, 0xe1, 0xe0, 0xe2, 0xe4, 0xe3, 0xe5, 0xe7, 0xe9, 0xe8,
    0xea, 0xeb, 0xed, 0xec, 0xee, 0xef, 0xf1, 0xf3, 0xf2, 0xf4, 0xf6, 0xf5, 0xfa, 0xf9, 0xfb, 0xfc,
    0x2020, 0xb0, 0xa2, 0xa3, 0xa7, 0x2022, 0xb6, 0xdf, 0xae, 0xa9, 0x2122, 0xb4, 0xa8, 0x2260, 0xc6, 0xd8,
    0x221e, 0xb1, 0x2264, 0x2265, 0xa5, 0xb5, 0x2202, 0x2211, 0x220f, 0x03c0, 0x222b, 0xaa, 0xba, 0x03a9, 0xe6,
    0xf8, 0xbf, 0xa1, 0xac, 0x221a, 0x192, 0x2248, 0x2206, 0xab, 0xbb, 0x2026, 0xa0, 0xc0, 0xc3, 0xd5, 0x0152,
    0x0153, 0x2013, 0x2014, 0x201c, 0x201d, 0x2018, 0x2019, 0xf7, 0x25ca, 0xff, 0x178, 0x2044, 0xa4, 0x2039, 0x203a,
    0xfb01, 0xfb02, 0x2021, 0xb7, 0x201a, 0x201e, 0x2030, 0xc2, 0xca, 0xc1, 0xcb, 0xc8, 0xcd, 0xce, 0xcf,
    0xcc, 0xd3, 0xd4, 0xf8, 0xd2, 0xda, 0xdb, 0xd9, 0x131, 0x2c6, 0x2dc, 0xaf, 0x2d8, 0x2d9, 0x2da, 0xb8,
    0x2dd, 0x2db, 0x2c7,
  ];
  for (let i = 0; i < high.length; i++) map.set(0x80 + i, String.fromCharCode(high[i]));
  return map;
}

const GLYPH_NAMES: Record<string, string> = (() => {
  const out: Record<string, string> = {
    space: " ", exclam: "!", quotedbl: '"', numbersign: "#", dollar: "$", percent: "%", ampersand: "&",
    quotesingle: "'", quoteright: "’", parenleft: "(", parenright: ")", asterisk: "*", plus: "+", comma: ",",
    hyphen: "-", period: ".", slash: "/", colon: ":", semicolon: ";", less: "<", equal: "=", greater: ">",
    question: "?", at: "@", bracketleft: "[", backslash: "\\", bracketright: "]", asciicircum: "^",
    underscore: "_", quoteleft: "‘", grave: "`", asciigrave: "`", braceleft: "{", bar: "|", braceright: "}",
    asciitilde: "~", exclamdown: "¡", cent: "¢", sterling: "£", currency: "¤", yen: "¥", brokenbar: "¦",
    section: "§", dieresis: "¨", copyright: "©", ordfeminine: "ª", guillemotleft: "«", logicalnot: "¬",
    registered: "®", macron: "¯", degree: "°", plusminus: "±", twosuperior: "²", threesuperior: "³",
    acute: "´", mu: "µ", paragraph: "¶", periodcentered: "·", cedilla: "¸", onesuperior: "¹", ordmasculine: "º",
    guillemotright: "»", onequarter: "¼", onehalf: "½", threequarters: "¾", questiondown: "¿",
    Agrave: "À", Aacute: "Á", Acircumflex: "Â", Atilde: "Ã", Adieresis: "Ä", Aring: "Å", AE: "Æ", Ccedilla: "Ç",
    Egrave: "È", Eacute: "É", Ecircumflex: "Ê", Edieresis: "Ë", Igrave: "Ì", Iacute: "Í", Icircumflex: "Î", Idieresis: "Ï",
    Eth: "Ð", Ntilde: "Ñ", Ograve: "Ò", Oacute: "Ó", Ocircumflex: "Ô", Otilde: "Õ", Odieresis: "Ö", multiply: "×",
    Oslash: "Ø", Ugrave: "Ù", Uacute: "Ú", Ucircumflex: "Û", Udieresis: "Ü", Yacute: "Ý", Thorn: "Þ", germandbls: "ß",
    agrave: "à", aacute: "á", acircumflex: "â", atilde: "ã", adieresis: "ä", aring: "å", ae: "æ", ccedilla: "ç",
    egrave: "è", eacute: "é", ecircumflex: "ê", edieresis: "ë", igrave: "ì", iacute: "í", icircumflex: "î", idieresis: "ï",
    eth: "ð", ntilde: "ñ", ograve: "ò", oacute: "ó", ocircumflex: "ô", otilde: "õ", odieresis: "ö", divide: "÷",
    oslash: "ø", ugrave: "ù", uacute: "ú", ucircumflex: "û", udieresis: "ü", yacute: "ý", thorn: "þ", ydieresis: "ÿ",
    endash: "–", emdash: "—", quotedblleft: "“", quotedblright: "”", quotedblbase: "„", dagger: "†", daggerdbl: "‡",
    bullet: "•", ellipsis: "…", perthousand: "‰", guilsinglleft: "‹", guilsinglright: "›", fraction: "⁄",
    Euro: "€", franc: "₣", lira: "₤", peseta: "₧", lslash: "ł", Lslash: "Ł", OE: "Œ", oe: "œ", Scaron: "Š", scaron: "š",
    Ydieresis: "Ÿ", Zcaron: "Ž", zcaron: "ž", minus: "−", fi: "ﬁ", fl: "ﬂ", dotlessi: "ı",
    Alpha: "Α", Beta: "Β", Gamma: "Γ", Delta: "Δ", Epsilon: "Ε", Zeta: "Ζ", Eta: "Η", Theta: "Θ", Iota: "Ι",
    Kappa: "Κ", Lambda: "Λ", Mu: "Μ", Nu: "Ν", Xi: "Ξ", Omicron: "Ο", Pi: "Π", Rho: "Ρ", Sigma: "Σ", Tau: "Τ",
    Upsilon: "Υ", Phi: "Φ", Chi: "Χ", Psi: "Ψ", Omega: "Ω",
    alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", zeta: "ζ", eta: "η", theta: "θ", iota: "ι",
    kappa: "κ", lambda: "λ", pi: "π", rho: "ρ", sigma: "σ", finalsigma: "ς", tau: "τ", upsilon: "υ", phi: "φ",
    chi: "χ", psi: "ψ", omega: "ω",
    Apple: "",
  };
  const digits = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
  digits.forEach((d, i) => (out[d] = String(i)));
  for (let i = 0; i < 26; i++) {
    const lower = String.fromCharCode(0x61 + i);
    out[lower] = lower;
    out[lower.toUpperCase()] = lower.toUpperCase();
  }
  return out;
})();

function glyphNameToText(name: string): string | undefined {
  if (GLYPH_NAMES[name]) return GLYPH_NAMES[name];
  if (/^uni[0-9A-Fa-f]{4}$/.test(name)) return String.fromCharCode(parseInt(name.slice(3), 16));
  if (/^u[0-9A-Fa-f]{4,6}$/.test(name)) return String.fromCodePoint(parseInt(name.slice(1), 16));
  return undefined;
}

function glyphNameToSingleChar(name: string): string | undefined {
  const t = glyphNameToText(name);
  return t && Array.from(t).length === 1 ? t : undefined;
}

function parseToUnicode(streamObj: any): { codeToUnicode: Map<number, string>; maxBytes: number; rawText: string } {
  const codeToUnicode = new Map<number, string>();
  let maxBytes = 1;
  let rawText = "";
  if (!streamObj || !streamObj.dict) return { codeToUnicode, maxBytes, rawText };
  let text: string;
  try {
    text = latin1(decodePDFRawStream(streamObj).decode());
    rawText = text;
  } catch {
    return { codeToUnicode, maxBytes, rawText };
  }
  const tokens = cmapTokens(text);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === "op" && t.value === "beginbfchar") {
      while (i + 1 < tokens.length && !(tokens[i + 1].kind === "op" && (tokens[i + 1] as any).value === "endbfchar")) {
        i++;
        const a = tokens[i];
        const b = tokens[i + 1];
        if (a?.kind === "hex" && b?.kind === "hex") {
          i++;
          const code = hexToInt(a.value);
          const byteLen = a.value.length / 2;
          if (byteLen > maxBytes) maxBytes = byteLen;
          const uni = hexToUtf16(b.value);
          if (uni) codeToUnicode.set(code, uni);
        }
      }
    } else if (t.kind === "op" && t.value === "beginbfrange") {
      while (i + 1 < tokens.length && !(tokens[i + 1].kind === "op" && (tokens[i + 1] as any).value === "endbfrange")) {
        i++;
        const loTok = tokens[i];
        const hiTok = tokens[i + 1];
        const dstTok = tokens[i + 2];
        if (loTok?.kind !== "hex" || hiTok?.kind !== "hex") continue;
        i += 2;
        const lo = hexToInt(loTok.value);
        const hi = hexToInt(hiTok.value);
        if (hi - lo > 65536) continue;
        const byteLen = loTok.value.length / 2;
        if (byteLen > maxBytes) maxBytes = byteLen;
        if (dstTok.kind === "array") {
          const values = dstTok.values;
          for (let k = 0; k <= hi - lo && k < values.length; k++) {
            const uni = hexToUtf16(values[k]);
            if (uni) codeToUnicode.set(lo + k, uni);
          }
        } else if (dstTok.kind === "hex") {
          const baseHex = dstTok.value;
          for (let k = 0; k <= hi - lo; k++) {
            const uni = hexToUtf16(incrementHex(baseHex, k));
            if (uni) codeToUnicode.set(lo + k, uni);
          }
        }
      }
    }
  }
  return { codeToUnicode, maxBytes, rawText };
}

type CMapToken =
  | { kind: "hex"; value: string }
  | { kind: "array"; values: string[] }
  | { kind: "op"; value: string };

function cmapTokens(text: string): CMapToken[] {
  const out: CMapToken[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "%") {
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }
    if (c === "<") {
      if (text[i + 1] === "<") {
        i += 2;
        continue;
      }
      let hex = "";
      i++;
      while (i < text.length && text[i] !== ">") {
        if (/[0-9A-Fa-f]/.test(text[i])) hex += text[i];
        i++;
      }
      i++;
      if (hex.length % 2 === 1) hex += "0";
      out.push({ kind: "hex", value: hex });
      continue;
    }
    if (c === "[") {
      const values: string[] = [];
      i++;
      while (i < text.length && text[i] !== "]") {
        if (text[i] === "<") {
          i++;
          let hex = "";
          while (i < text.length && text[i] !== ">") {
            if (/[0-9A-Fa-f]/.test(text[i])) hex += text[i];
            i++;
          }
          i++;
          values.push(hex);
        } else {
          i++;
        }
      }
      i++;
      out.push({ kind: "array", values });
      continue;
    }
    if (c === ">") {
      i += text[i + 1] === ">" ? 2 : 1;
      continue;
    }
    if (c === "]") {
      i++;
      continue;
    }
    const before = i;
    let word = "";
    while (i < text.length && !/[\s\[\]<>%]/.test(text[i])) word += text[i++];
    if (word) out.push({ kind: "op", value: word });
    if (i <= before) i++;
  }
  return out;
}

function hexToInt(hex: string): number {
  return parseInt(hex, 16) || 0;
}

function hexToUtf16(hex: string): string {
  let out = "";
  for (let i = 0; i + 1 < hex.length; i += 4) {
    const chunk = hex.slice(i, i + 4).padEnd(4, "0");
    out += String.fromCharCode(parseInt(chunk, 16));
  }
  return out;
}

function incrementHex(hex: string, delta: number): string {
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  let carry = delta;
  for (let i = bytes.length - 1; i >= 0 && carry !== 0; i--) {
    const sum = bytes[i] + carry;
    bytes[i] = sum & 0xff;
    carry = (sum - bytes[i]) >> 8;
  }
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
}

function latin1(bytes: Uint8Array): string {
  let out = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return out;
}

interface ParsedEncoding {
  /** Full code -> text table for decoding stream bytes. */
  codeToText: Map<number, string>;
  /** Explicit Differences assignments (code -> text). */
  diffToText: Map<number, string>;
  /** Base encoding before Differences. */
  baseToText: Map<number, string>;
  baseName: string;
}

function parseSimpleEncoding(fontDict: PDFDict, _baseFont: string): ParsedEncoding {
  const encObj = fontDict.lookup(PDFName.of("Encoding"));
  const encName = fontDict.get(PDFName.of("Encoding"));
  let base = "StandardEncoding";
  if (encName instanceof PDFName) base = encName.asString().replace(/^\//, "");
  else if (encObj instanceof PDFDict) {
    const b = encObj.get(PDFName.of("BaseEncoding"));
    if (b instanceof PDFName) base = b.asString().replace(/^\//, "");
  }
  const baseToText = base === "WinAnsiEncoding"
    ? winAnsiMap()
    : base === "MacRomanEncoding"
      ? macRomanMap()
      : (() => {
          const std = new Map<number, string>();
          for (let i = 0x20; i <= 0x7e; i++) std.set(i, String.fromCharCode(i));
          return std;
        })();
  const codeToText = new Map<number, string>(baseToText);
  const diffToText = new Map<number, string>();
  const dict = encObj instanceof PDFDict ? encObj : undefined;
  const diffs = dict?.lookupMaybe(PDFName.of("Differences"), PDFArray);
  if (diffs) {
    let code = 0;
    for (let i = 0; i < diffs.size(); i++) {
      const item = diffs.lookup(i);
      if (item instanceof PDFNumber) code = item.asNumber();
      else if (item instanceof PDFName) {
        const txt = glyphNameToText(item.asString().replace(/^\//, ""));
        if (txt && code >= 0 && code <= 255) {
          codeToText.set(code, txt);
          diffToText.set(code, txt);
        }
        code++;
      }
    }
  }
  return { codeToText, diffToText, baseToText, baseName: base };
}

function parseCidWidths(cidFont: PDFDict): { widths: Map<number, number>; dw: number } {
  const dw = cidFont.lookupMaybe(PDFName.of("DW"), PDFNumber)?.asNumber() ?? 1000;
  const widths = new Map<number, number>();
  const wArray = cidFont.lookupMaybe(PDFName.of("W"), PDFArray);
  if (wArray) {
    let i = 0;
    while (i < wArray.size()) {
      const first = wArray.lookup(i, PDFNumber)?.asNumber();
      if (first === undefined) {
        i++;
        continue;
      }
      const second = wArray.lookup(i + 1);
      if (second instanceof PDFArray) {
        for (let k = 0; k < second.size(); k++) {
          const w = second.lookup(k, PDFNumber)?.asNumber();
          if (w !== undefined) widths.set(first + k, w);
        }
        i += 2;
      } else if (second instanceof PDFNumber) {
        const last = second.asNumber();
        const w = wArray.lookup(i + 2, PDFNumber)?.asNumber();
        if (w !== undefined && last - first < 65536) {
          for (let c = first; c <= last; c++) widths.set(c, w);
        }
        i += 3;
      } else {
        i++;
      }
    }
  }
  return { widths, dw };
}

function readNumber(dict: PDFDict | undefined, key: string, fallback: number): number {
  return dict?.lookupMaybe(PDFName.of(key), PDFNumber)?.asNumber() ?? fallback;
}

const codecCache = new WeakMap<PDFDict, FontCodec>();

function utf16Hex(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase();
  return out;
}

function latin1Bytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

function numPdfArray(doc: PDFDocument, values: number[]): PDFArray {
  const arr = PDFArray.withContext(doc.context);
  for (const v of values) arr.push(PDFNumber.of(Math.round(v)));
  return arr;
}

function buildCidWidthsArray(doc: PDFDocument, widths: Map<number, number>): PDFArray {
  const keys = [...widths.keys()].sort((a, b) => a - b);
  const out = PDFArray.withContext(doc.context);
  let i = 0;
  while (i < keys.length) {
    const startCode = keys[i];
    const firstW = widths.get(startCode)!;
    let runEnd = startCode;
    while (i + 1 < keys.length && keys[i + 1] === runEnd + 1 && widths.get(keys[i + 1]) === firstW) {
      i++;
      runEnd = keys[i];
    }
    if (runEnd - startCode + 1 >= 4) {
      out.push(PDFNumber.of(startCode));
      out.push(PDFNumber.of(runEnd));
      out.push(PDFNumber.of(firstW));
    } else {
      const vals: number[] = [];
      for (let c = startCode; c <= runEnd; c++) vals.push(widths.get(c) ?? firstW);
      out.push(PDFNumber.of(startCode));
      out.push(numPdfArray(doc, vals));
    }
    i++;
  }
  return out;
}

function extractEmbeddedProgram(fontDict: PDFDict, isType0: boolean, cidFont?: PDFDict): { bytes: Uint8Array; subtype: string } | null {
  try {
    const descHolder = isType0 ? cidFont : fontDict;
    const fd = descHolder?.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
    if (!fd) return null;
    for (const key of ["FontFile2", "FontFile3"]) {
      const stream = fd.lookup(PDFName.of(key)) as any;
      if (stream?.dict) {
        const subtype = stream.dict.get(PDFName.of("Subtype"))?.toString()?.replace(/^\//, "") || "";
        if (key === "FontFile2" || subtype === "OpenType") {
          return { bytes: decodePDFRawStream(stream).decode(), subtype: key === "FontFile2" ? "TrueType" : subtype };
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

function describeEmbeddedProgram(
  program: { bytes: Uint8Array; subtype: string } | null,
  baseFont: string,
): (EmbeddedFontData & { id: string }) | undefined {
  if (!program || program.bytes.length < 12) return undefined;
  let hash = 0x811c9dc5;
  for (const byte of program.bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  const clean = baseFont.replace(/^[A-Z]{6}\+/, "") || "EmbeddedFont";
  return { bytes: program.bytes, baseFont: clean, id: `${clean}-${(hash >>> 0).toString(16)}` };
}

function readCidToGidInverse(cidFont: PDFDict | undefined): Map<number, number> | null {
  if (!cidFont) return null;
  try {
    const raw = cidFont.lookup(PDFName.of("CIDToGIDMap")) as any;
    if (raw && raw.dict) {
      const bytes = decodePDFRawStream(raw).decode();
      const map = new Map<number, number>();
      const n = Math.floor(bytes.length / 2);
      for (let cid = 1; cid < n; cid++) {
        const gid = (bytes[cid * 2] << 8) | bytes[cid * 2 + 1];
        if (gid > 0 && !map.has(gid)) map.set(gid, cid);
      }
      return map;
    }
  } catch {
    // treat as identity below
  }
  return null;
}

export function getFontCodec(doc: PDFDocument, fontDict: PDFDict): FontCodec {
  const cached = codecCache.get(fontDict);
  if (cached) return cached;

  const subtype = fontDict.get(PDFName.of("Subtype"))?.toString() || "";
  const isType0 = subtype.includes("Type0");
  const dictBaseFont = fontDict.get(PDFName.of("BaseFont"))?.toString()?.replace(/^\//, "") || "";
  const cleanBaseFont = dictBaseFont.replace(/^[A-Z]{6}\+/, "").replace(/-[0-9]+$/, "");
  const baseFont = dictBaseFont.replace(/^[A-Z]{6}\+/, "");
  const standardFont = STANDARD_NAMES[baseFont] ?? STANDARD_NAMES[cleanBaseFont];
  const isSubsetTag = /^[A-Z]{6}\+/.test(dictBaseFont);

  let ascent = 800;
  let descent = -250;
  let flags = 0;
  let italicAngle = 0;
  let stemV = 80;
  let capHeight = 700;
  let defaultWidth = 500;
  let missingWidth = 0;
  const widths = new Map<number, number>();
  let standard: StandardFontEmbedder | null = null;
  let firstChar = 0;

  const tuObj = fontDict.lookup(PDFName.of("ToUnicode")) as any;
  const { codeToUnicode, maxBytes, rawText } = parseToUnicode(tuObj);

  let codeLength = isType0 ? 2 : 1;
  const charToCode = new Map<string, number>();
  const derivedCodeText = new Map<number, string>();
  let codeToTextFallback = new Map<number, string>();
  for (const [code, uni] of codeToUnicode) {
    if (uni && !charToCode.has(uni)) charToCode.set(uni, code);
  }

  let cidFont: PDFDict | undefined;
  let cidSubtype = "";
  if (isType0) {
    codeLength = maxBytes > 1 ? maxBytes : 2;
    const encObj = fontDict.get(PDFName.of("Encoding"));
    const encStream = fontDict.lookup(PDFName.of("Encoding")) as any;
    if (encStream?.dict) {
      try {
        const csText = latin1(decodePDFRawStream(encStream).decode());
        const csTokens = cmapTokens(csText);
        for (let i = 0; i < csTokens.length; i++) {
          if (csTokens[i].kind === "op" && (csTokens[i] as any).value === "begincodespacerange") {
            const first = csTokens[i + 1];
            if (first?.kind === "hex" && first.value.length >= 2) {
              codeLength = first.value.length / 2;
            }
            break;
          }
        }
      } catch {
        // keep default codeLength
      }
      if (codeLength === 1 && encObj instanceof PDFName && encObj.asString().startsWith("Identity-")) codeLength = 2;
    }
    const descendants = fontDict.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray);
    cidFont = descendants?.lookupMaybe(0, PDFDict);
    cidSubtype = cidFont?.get(PDFName.of("Subtype"))?.toString() || "";
    const descriptor = cidFont?.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
    ascent = readNumber(descriptor, "Ascent", ascent);
    descent = readNumber(descriptor, "Descent", descent);
    flags = readNumber(descriptor, "Flags", flags);
    italicAngle = readNumber(descriptor, "ItalicAngle", italicAngle);
    stemV = readNumber(descriptor, "StemV", stemV);
    capHeight = readNumber(descriptor, "CapHeight", 0) || Math.round(ascent * 0.88);
    if (cidFont) {
      const w = parseCidWidths(cidFont);
      for (const [k, v] of w.widths) widths.set(k, v);
      defaultWidth = w.dw;
    }
  } else {
    const parsed = parseSimpleEncoding(fontDict, baseFont);
    codeToTextFallback = parsed.codeToText;
    firstChar = readNumber(fontDict, "FirstChar", 0);
    const descriptor = fontDict.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
    ascent = readNumber(descriptor, "Ascent", ascent);
    descent = readNumber(descriptor, "Descent", descent);
    flags = readNumber(descriptor, "Flags", flags);
    italicAngle = readNumber(descriptor, "ItalicAngle", italicAngle);
    stemV = readNumber(descriptor, "StemV", stemV);
    capHeight = readNumber(descriptor, "CapHeight", 0) || Math.round(ascent * 0.88);
    missingWidth = readNumber(descriptor, "MissingWidth", 0);
    defaultWidth = missingWidth || 500;
    const widthsArray = fontDict.lookupMaybe(PDFName.of("Widths"), PDFArray);
    if (widthsArray) {
      for (let i = 0; i < widthsArray.size(); i++) {
        const w = widthsArray.lookup(i, PDFNumber)?.asNumber();
        if (w !== undefined) widths.set(firstChar + i, w);
      }
    }
    standard = getStandardEmbedder(baseFont);
    if (standard && widths.size === 0) {
      for (let c = 0x20; c <= 0xff; c++) {
        const ch = codeToTextFallback.get(c);
        if (!ch || Array.from(ch).length !== 1) continue;
        try {
          widths.set(c, standard.widthOfTextAtSize(ch, 1000));
        } catch {
          // skip unencodable code
        }
      }
    }

    // Reverse lookup priority: ToUnicode (actively used codes) > Differences > unmodified base codes.
    for (const [code, uni] of codeToUnicode) {
      if (uni && !charToCode.has(uni)) charToCode.set(uni, code);
    }
    for (const [code, txt] of parsed.diffToText) {
      if (txt && !charToCode.has(txt)) charToCode.set(txt, code);
    }
    const embeddedProgram = extractEmbeddedProgram(fontDict, false);
    const embeddedSimple = !!embeddedProgram;
    for (const [code, ch] of parsed.baseToText) {
      if (charToCode.has(ch)) continue;
      if (parsed.diffToText.has(code) || codeToUnicode.has(code)) continue;
      if (embeddedSimple) {
        // Embedded fonts map codes to subset glyphs; never guess bare WinAnsi codes on subset fonts.
        if (isSubsetTag) continue;
        if (!widths.has(code) && !standard) continue;
      }
      charToCode.set(ch, code);
    }
  }

  const embeddedProgram = extractEmbeddedProgram(fontDict, true, cidFont);
  const simpleEmbeddedProgram = isType0 ? null : extractEmbeddedProgram(fontDict, false);
  const activeEmbeddedProgram = isType0 ? embeddedProgram : simpleEmbeddedProgram;
  const hasEmbeddedFont = !!activeEmbeddedProgram;
  const embeddedFont = describeEmbeddedProgram(activeEmbeddedProgram, baseFont);

  // For Type0 TrueType fonts, augment with glyphs present in the embedded font's cmap via CIDToGIDMap.
  const cmapWidths = new Map<number, number>();
  if (isType0 && cidSubtype.includes("CIDFontType2") && embeddedProgram) {
    try {
      const fkFont: any = (fontkit as any).create(embeddedProgram.bytes);
      const upem = fkFont.unitsPerEm || 1000;
      const gidToCid = readCidToGidInverse(cidFont);
      const cidToGid = cidFont?.lookup(PDFName.of("CIDToGIDMap"));
      const identityCid = !gidToCid && (!cidToGid || cidToGid instanceof PDFName && cidToGid.asString() === "/Identity");
      for (const cp of fkFont.characterSet as number[]) {
        if (cp < 0 || cp > 0x10ffff) continue;
        const ch = String.fromCodePoint(cp);
        if (charToCode.has(ch)) continue;
        const glyph = fkFont.glyphForCodePoint(cp);
        const gid = glyph?.id ?? 0;
        if (!gid || (ch.trim() && glyph.path?.commands?.length === 0)) continue;
        const cid = gidToCid ? gidToCid.get(gid) : identityCid ? gid : undefined;
        if (cid === undefined || cid <= 0 || cid > 0xffff) continue;
        const w = Math.round(((glyph.advanceWidth || 0) * 1000) / upem);
        cmapWidths.set(cid, w);
        if (!widths.has(cid)) widths.set(cid, w);
        charToCode.set(ch, cid);
        if (!codeToUnicode.has(cid) && !derivedCodeText.has(cid)) derivedCodeText.set(cid, ch);
      }
    } catch {
      // keep ToUnicode-only mapping
    }
  }

  const maxKeyChars = Math.min(16, Math.max(1, ...Array.from(charToCode.keys()).map((k) => Array.from(k).length)));

  // Incremental CMap / width maintenance so newly written codes extract and space identically.
  let currentCMapText = rawText;
  let cMapStreamDirty = false;
  let widthsDirty = false;

  const codeToBytes = (code: number): number[] => {
    const out: number[] = [];
    for (let b = codeLength - 1; b >= 0; b--) out.push((code >> (b * 8)) & 0xff);
    return out;
  };

  const flushFontTables = () => {
    if (cMapStreamDirty) {
      let text = currentCMapText;
      const endIdx = text.lastIndexOf("endcmap");
      if (endIdx < 0) {
        const header = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
${codeLength <= 1 ? "<00> <FF>" : "<0000> <FFFF>"}
endcodespacerange
`;
        text = header + text + "\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n";
      }
      // Insert accumulated bfchar blocks before the final endcmap.
      const allBlocks: string[] = [];
      const codeWidth = Math.max(1, codeLength) * 2;
      const finalEntries = [...codeToUnicode.entries()].sort((a, b) => a[0] - b[0]);
      for (let i = 0; i < finalEntries.length; i += 100) {
        const chunk = finalEntries.slice(i, i + 100);
        const lines = chunk.map(([c, uni]) => {
          const codeHex = Array.from(codeToBytes(c)).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase().padStart(codeWidth, "0");
          return `<${codeHex}> <${utf16Hex(uni)}>`;
        });
        allBlocks.push(`${lines.length} beginbfchar\n${lines.join("\n")}\nendbfchar`);
      }
      // Strip original beginbfchar/beginbfrange bodies and rebuild one clean consolidated table.
      const stripped = stripCMapBfSections(text);
      const insertAt = stripped.lastIndexOf("endcmap");
      const basePart = insertAt >= 0 ? stripped.slice(0, insertAt) : stripped;
      const tailPart = insertAt >= 0 ? stripped.slice(insertAt) : "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n";
      const merged = `${basePart}\n${allBlocks.join("\n")}\n${tailPart}`;
      currentCMapText = merged;
      cMapStreamDirty = false;
      try {
        const st = doc.context.flateStream(latin1Bytes(currentCMapText));
        fontDict.set(PDFName.of("ToUnicode"), doc.context.register(st));
      } catch {
        // keep original stream if rebuild fails
      }
    }
    if (widthsDirty) {
      widthsDirty = false;
      try {
        if (isType0 && cidFont) {
          cidFont.set(PDFName.of("W"), buildCidWidthsArray(doc, widths));
        } else {
          const first = Math.min(firstChar || 32, ...widths.keys());
          const last = Math.max(0, ...widths.keys());
          const arr = numPdfArray(doc, Array.from({ length: last - first + 1 }, (_, i) => widths.get(first + i) ?? defaultWidth));
          fontDict.set(PDFName.of("FirstChar"), PDFNumber.of(first));
          fontDict.set(PDFName.of("LastChar"), PDFNumber.of(last));
          fontDict.set(PDFName.of("Widths"), arr);
          firstChar = first;
        }
      } catch {
        // ignore width update failures
      }
    }
  };

  const recordEncodedCode = (code: number, uni: string) => {
    if (!uni) return;
    if (codeToUnicode.get(code) !== uni) {
      codeToUnicode.set(code, uni);
      cMapStreamDirty = true;
    }
    if (!widths.has(code)) {
      const w = cmapWidths.get(code) ?? defaultWidth;
      if (w > 0) {
        widths.set(code, w);
        widthsDirty = true;
      }
    }
  };

  const encode = (text: string): { bytes: Uint8Array; encodedCount: number; missing: string[] } => {
    const out: number[] = [];
    let encodedCount = 0;
    const missing: string[] = [];
    let i = 0;
    while (i < text.length) {
      let matchedKey: string | undefined;
      let matchedCode: number | undefined;
      const rest = text.slice(i);
      const restChars = Array.from(rest).length;
      for (let len = Math.min(maxKeyChars, restChars); len >= 1; len--) {
        const candidate = Array.from(rest).slice(0, len).join("");
        if (charToCode.has(candidate)) {
          matchedKey = candidate;
          matchedCode = charToCode.get(candidate);
          break;
        }
      }
      if (matchedKey !== undefined && matchedCode !== undefined) {
        for (const b of codeToBytes(matchedCode)) out.push(b);
        recordEncodedCode(matchedCode, matchedKey);
        encodedCount += Array.from(matchedKey).length;
        i += matchedKey.length;
      } else {
        const cp = text.codePointAt(i)!;
        const ch = String.fromCodePoint(cp);
        missing.push(ch);
        i += ch.length;
      }
    }
    flushFontTables();
    return { bytes: new Uint8Array(out), encodedCount, missing };
  };

  const decodeBytes = (bytes: Uint8Array): string => {
    let out = "";
    if (isType0) {
      for (let i = 0; i + codeLength <= bytes.length; i += codeLength) {
        let code = 0;
        for (let b = 0; b < codeLength; b++) code = (code << 8) | bytes[i + b];
        out += codeToUnicode.get(code) ?? derivedCodeText.get(code) ?? "";
      }
    } else {
      for (let i = 0; i < bytes.length; i++) {
        const c = bytes[i];
        out += codeToUnicode.get(c) ?? codeToTextFallback.get(c) ?? "";
      }
    }
    return out;
  };

  const widthOfCode = (code: number): number => {
    const w = widths.get(code);
    if (w !== undefined) return w;
    if (defaultWidth > 0) return defaultWidth;
    return 500;
  };

  const lower = baseFont.toLowerCase();
  const bold = /bold|black|heavy|demibold|semibold/i.test(lower) || stemV >= 118 || ((flags & (1 << 18)) !== 0 && stemV >= 100);
  const italic = /italic|oblique/.test(lower) || Math.abs(italicAngle) > 1 || (flags & (1 << 6)) !== 0;
  const monospace = (flags & 1) !== 0 || /mono|courier|consol|menlo|typewriter/.test(lower);
  const sansHint = /sans|hei|yahei|gothic|helvetica|arial|calibri|pingfang|hiragino|verdana|tahoma|dengxian|等线/.test(lower);
  const serifHint = /serif|song|sun|ming|mincho|times|georgia|fangsong|kai|book|gungsuh|batang|宋|楷|仿宋/.test(lower);
  const serif = (flags & 2) !== 0 ? true : sansHint ? false : serifHint;

  const codec: FontCodec = {
    fontDict,
    kind: isType0 ? "type0" : "simple",
    baseFont,
    flags,
    italicAngle,
    ascent,
    descent,
    bold,
    italic,
    serif,
    monospace,
    stemV,
    capHeight,
    hasEmbeddedFont,
    embeddedFont,
    standardFont,
    codeLength,
    decodeBytes,
    encode,
    canEncodeChar: (ch: string) => charToCode.has(ch),
    widthOfCode,
    codeToUnicode,
  };
  codecCache.set(fontDict, codec);
  return codec;
}

function stripCMapBfSections(text: string): string {
  // Remove existing beginbfchar..endbfchar and beginbfrange..endbfrange blocks; we write a single consolidated table.
  return text
    .replace(/\d+\s*beginbfchar[\s\S]*?endbfchar/g, "")
    .replace(/\d+\s*beginbfrange[\s\S]*?endbfrange/g, "");
}
