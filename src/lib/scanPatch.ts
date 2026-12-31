import { rgbToHex, type RawBitmap, type RGB } from "./colorSample";
import type { TextBounds } from "./types";

export interface ScanLineMetrics {
  fontSize: number;
  baselineY: number;
  anchorX: number;
  angle: number;
  bold: boolean;
  colorHex: string;
  backgroundHex: string;
  inkWidthPt: number;
  foundInk: boolean;
}

export interface ScanPatchData {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  boundsViewport: TextBounds;
  metrics: ScanLineMetrics;
}

interface ColumnStats {
  x: number;
  top: number;
  bottom: number;
  count: number;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(s.length - 1, Math.floor((p / 100) * (s.length - 1))));
  return s[idx];
}

function colorDistance(c: RGB, bg: RGB): number {
  return Math.abs(c.r - bg.r) + Math.abs(c.g - bg.g) + Math.abs(c.b - bg.b);
}

function hash2(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function sampleRingBackground(raw: RawBitmap, x0: number, y0: number, x1: number, y1: number, sy: number): RGB {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  const add = (px: number, py: number) => {
    const x = Math.max(0, Math.min(raw.width - 1, Math.round(px)));
    const y = Math.max(0, Math.min(raw.height - 1, Math.round(py)));
    const i = (y * raw.width + x) * 4;
    const r = raw.data[i], g = raw.data[i + 1], b = raw.data[i + 2];
    const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const e = buckets.get(k) || { n: 0, r: 0, g: 0, b: 0 };
    e.n++;
    e.r += r;
    e.g += g;
    e.b += b;
    buckets.set(k, e);
  };
  const pad = Math.max(4, 3 * sy);
  const steps = 20;
  for (let s = 0; s <= steps; s++) {
    const px = x0 + ((x1 - x0) * s) / steps;
    add(px, y0 - pad);
    add(px, y1 + pad);
  }
  for (let s = 0; s <= 8; s++) {
    const py = y0 + ((y1 - y0) * s) / 8;
    add(x0 - pad, py);
    add(x1 + pad, py);
  }
  let best = { n: 0, r: 255, g: 255, b: 255 };
  let maxCount = -1;
  for (const b of buckets.values()) {
    if (b.n > maxCount) {
      maxCount = b.n;
      best = b;
    }
  }
  return { r: best.r / Math.max(1, best.n), g: best.g / Math.max(1, best.n), b: best.b / Math.max(1, best.n) };
}

/**
 * Analyze a scanned/OCR text line on a rendered page bitmap and synthesize an inpainted,
 * texture-preserving, alpha-feathered background patch to cover the original printed glyphs.
 */
export function analyzeScanLinePatch(
  raw: RawBitmap,
  page: { width: number; height: number },
  seg: { x0: number; x1: number; yTop: number; yBottom: number },
  options: { text?: string; hintFontSize?: number } = {},
): ScanPatchData {
  const sx = raw.width / Math.max(1, page.width);
  const sy = raw.height / Math.max(1, page.height);
  const bx0 = Math.max(0, Math.floor(seg.x0 * sx));
  const bx1 = Math.min(raw.width - 1, Math.ceil(seg.x1 * sx));
  const by0 = Math.max(0, Math.floor(seg.yTop * sy));
  const by1 = Math.min(raw.height - 1, Math.ceil(seg.yBottom * sy));
  const bg = sampleRingBackground(raw, bx0, by0, bx1, by1, sy);
  const backgroundHex = rgbToHex(bg);
  const inkThreshold = 55;

  const pix = (x: number, y: number): RGB => {
    const i = (y * raw.width + x) * 4;
    return { r: raw.data[i], g: raw.data[i + 1], b: raw.data[i + 2] };
  };

  // Search slightly beyond the text box so a tight/narrow OCR box cannot clip the outer edge of the first/last glyph.
  const lineHeightPx = Math.max(8, by1 - by0);
  const outerPadX = Math.round(lineHeightPx * 0.45);
  const outerPadY = Math.round(lineHeightPx * 0.3);
  const wx0 = Math.max(0, bx0 - outerPadX);
  const wx1 = Math.min(raw.width - 1, bx1 + outerPadX);
  const wy0 = Math.max(0, by0 - outerPadY);
  const wy1 = Math.min(raw.height - 1, by1 + outerPadY);
  const minColPixels = Math.max(2, Math.round(lineHeightPx * 0.05));
  const rawColMap = new Map<number, ColumnStats>();
  for (let x = wx0; x <= wx1; x++) {
    let top = -1;
    let bottom = -1;
    let count = 0;
    for (let y = wy0; y <= wy1; y++) {
      if (colorDistance(pix(x, y), bg) > inkThreshold) {
        if (top < 0) top = y;
        bottom = y;
        count++;
      }
    }
    if (count >= minColPixels && top >= 0) rawColMap.set(x, { x, top, bottom, count });
  }
  // Connected-component expansion from ink columns inside the original box; bridge small letter gaps only (never word spaces).
  const seedXs = [...rawColMap.keys()].filter((x) => x >= bx0 && x <= bx1).sort((a, b) => a - b);
  const cols: ColumnStats[] = [];
  if (seedXs.length > 0) {
    const maxGapPx = Math.max(2, Math.round(lineHeightPx * 0.13));
    let minX = seedXs[0];
    let maxX = seedXs[seedXs.length - 1];
    while (true) {
      const next = [...rawColMap.keys()].filter((x) => x >= minX - maxGapPx && x < minX).sort((a, b) => b - a)[0];
      if (next === undefined) break;
      minX = next;
    }
    while (true) {
      const next = [...rawColMap.keys()].filter((x) => x <= maxX + maxGapPx && x > maxX).sort((a, b) => a - b)[0];
      if (next === undefined) break;
      maxX = next;
    }
    for (const x of [...rawColMap.keys()].sort((a, b) => a - b)) {
      if (x >= minX && x <= maxX) cols.push(rawColMap.get(x)!);
    }
  }

  if (cols.length === 0) {
    const p = synthPatchRect(raw, Math.max(0, bx0 - 4), Math.max(0, by0 - 2), Math.min(raw.width - 1, bx1 + 4), Math.min(raw.height - 1, by1 + 2), bg, inkThreshold, sy);
    return {
      ...p,
      boundsViewport: { x0: (bx0 - 4) / sx, y0: (by0 - 2) / sy, x1: (bx1 + 4) / sx, y1: (by1 + 2) / sy },
      metrics: {
        fontSize: options.hintFontSize || (by1 - by0) / sy * 0.85,
        baselineY: seg.yTop + (seg.yBottom - seg.yTop) * 0.85,
        anchorX: seg.x0,
        angle: 0,
        bold: false,
        colorHex: "#1a1815",
        backgroundHex,
        inkWidthPt: seg.x1 - seg.x0,
        foundInk: false,
      },
    };
  }

  // Mode of per-column ink bottoms = true typographic baseline (immune to g/p/y descenders).
  const binSize = Math.max(1, Math.round(1.5 * sy));
  const hist = new Map<number, number>();
  for (const c of cols) {
    const b = Math.round(c.bottom / binSize) * binSize;
    hist.set(b, (hist.get(b) || 0) + 1);
  }
  let peakBin = cols[0].bottom;
  let peakCount = -1;
  for (const [b, n] of hist.entries()) {
    if (n > peakCount) {
      peakCount = n;
      peakBin = b;
    }
  }
  const nearBottoms = cols.filter((c) => Math.abs(c.bottom - peakBin) <= binSize * 1.5).map((c) => c.bottom);
  const baselinePx = median(nearBottoms);

  const mainCols = cols.filter((c) => Math.abs(c.bottom - baselinePx) <= Math.max(2, 2.5 * sy));
  const topForHeight = (mainCols.length >= 3 ? mainCols : cols).map((c) => c.top);
  const inkTopMain = percentile(topForHeight, 12);
  const capHeightPx = Math.max(4, baselinePx - inkTopMain);
  const coverTopPx = percentile(cols.map((c) => c.top), 2) - capHeightPx * 0.08;
  const coverBottomPx = percentile(cols.map((c) => c.bottom), 99) + capHeightPx * 0.08;
  const lx0 = cols[0].x;
  const lx1 = cols[cols.length - 1].x;
  const inkWidthPt = Math.max(4, (lx1 - lx0) / sx);

  // Slope of baseline bottoms along x (scan skew detection).
  const slopeCols = cols.filter((c) => Math.abs(c.bottom - baselinePx) <= Math.max(2, 2 * sy));
  let angle = 0;
  if (slopeCols.length >= 5) {
    const meanX = slopeCols.reduce((s, c) => s + c.x, 0) / slopeCols.length;
    const meanY = slopeCols.reduce((s, c) => s + c.bottom, 0) / slopeCols.length;
    let cov = 0;
    let varX = 0;
    for (const c of slopeCols) {
      cov += (c.x - meanX) * (c.bottom - meanY);
      varX += (c.x - meanX) * (c.x - meanX);
    }
    if (varX > 1) {
      const slopePx = cov / varX; // dy_px / dx_px
      const slopeVp = (slopePx / sy) / (1 / sx);
      const deg = (Math.atan(-slopeVp) * 180) / Math.PI;
      angle = Math.max(-12, Math.min(12, Math.abs(deg) < 0.08 ? 0 : deg));
    }
  }

  const isCjk = !!options.text && /[㐀-鿿豈-﫿]/.test(options.text);
  let fontSize = (capHeightPx / sy) / (isCjk ? 0.86 : 0.72);
  if (options.hintFontSize && options.hintFontSize > 0) {
    fontSize = Math.max(options.hintFontSize * 0.65, Math.min(options.hintFontSize * 1.5, fontSize));
  }
  fontSize = Math.max(4, Math.min(160, Math.round(fontSize * 100) / 100));
  const fontSizePx = fontSize * sy;

  // Stem thickness ratio from short horizontal ink runs -> regular vs bold.
  const runs: number[] = [];
  const yStart = Math.max(by0, Math.floor(inkTopMain));
  const yEnd = Math.min(by1, Math.floor(baselinePx));
  for (let y = yStart; y <= yEnd; y += Math.max(1, Math.round(sy * 0.5))) {
    let run = 0;
    for (let x = lx0; x <= lx1; x++) {
      if (colorDistance(pix(x, y), bg) > inkThreshold) run++;
      else {
        if (run > 0 && run <= capHeightPx * 0.42) runs.push(run);
        run = 0;
      }
    }
  }
  const stemPx = runs.length >= 5 ? median(runs) : 0;
  const stemRatio = stemPx / Math.max(1, fontSizePx);
  const bold = stemRatio > (isCjk ? 0.12 : 0.135);

  // Ink colour from core high-contrast pixels.
  const candidates: { d: number; r: number; g: number; b: number }[] = [];
  for (let y = by0; y <= by1; y += Math.max(1, Math.round(sy * 0.5))) {
    for (let x = bx0; x <= bx1; x += Math.max(1, Math.round(sx * 0.5))) {
      const c = pix(x, y);
      const d = colorDistance(c, bg);
      if (d > inkThreshold * 1.3) candidates.push({ d, r: c.r, g: c.g, b: c.b });
    }
  }
  candidates.sort((a, b) => b.d - a.d);
  const take = Math.max(1, Math.min(candidates.length, Math.floor(candidates.length * 0.12)));
  const inkAvg = candidates.length > 0
    ? candidates.slice(0, take).reduce((s, c) => ({ r: s.r + c.r / take, g: s.g + c.g / take, b: s.b + c.b / take }), { r: 0, g: 0, b: 0 })
    : { r: 26, g: 24, b: 21 };

  const feather = Math.max(2, Math.min(Math.round(capHeightPx * 0.14), 12));
  const pad = feather + Math.max(2, Math.round(capHeightPx * 0.08));
  const px0 = Math.max(0, Math.floor(lx0 - pad));
  const px1 = Math.min(raw.width - 1, Math.ceil(lx1 + pad));
  const py0 = Math.max(0, Math.floor(coverTopPx - pad));
  const py1 = Math.min(raw.height - 1, Math.ceil(coverBottomPx + pad));

  const p = synthPatchRect(raw, px0, py0, px1, py1, bg, inkThreshold, sy);
  return {
    ...p,
    boundsViewport: { x0: px0 / sx, y0: py0 / sy, x1: (px1 + 1) / sx, y1: (py1 + 1) / sy },
    metrics: {
      fontSize,
      baselineY: baselinePx / sy,
      anchorX: lx0 / sx,
      angle,
      bold,
      colorHex: rgbToHex(inkAvg),
      backgroundHex,
      inkWidthPt,
      foundInk: true,
    },
  };
}

function synthPatchRect(
  raw: RawBitmap,
  px0: number,
  py0: number,
  px1: number,
  py1: number,
  bg: RGB,
  inkThreshold: number,
  sy: number,
) {
  px0 = Math.max(0, Math.min(raw.width - 1, px0));
  px1 = Math.max(px0, Math.min(raw.width - 1, px1));
  py0 = Math.max(0, Math.min(raw.height - 1, py0));
  py1 = Math.max(py0, Math.min(raw.height - 1, py1));
  const pw = px1 - px0 + 1;
  const ph = py1 - py0 + 1;
  const rgba = new Uint8ClampedArray(pw * ph * 4);
  const pix = (x: number, y: number): RGB => {
    const cx = Math.max(0, Math.min(raw.width - 1, x));
    const cy = Math.max(0, Math.min(raw.height - 1, y));
    const i = (cy * raw.width + cx) * 4;
    return { r: raw.data[i], g: raw.data[i + 1], b: raw.data[i + 2] };
  };

  // Choose clean horizontal reference strips above and below that avoid neighboring text lines.
  const stripH = Math.max(2, Math.min(10, Math.round(ph * 0.14)));
  const maxOffset = Math.max(8, Math.round(1.2 * ph));
  const pickStrip = (above: boolean): { rows: number[] } => {
    let bestStart = above ? py0 - stripH - 2 : py1 + 3;
    let bestInk = Infinity;
    for (let off = 2; off <= maxOffset; off++) {
      const start = above ? py0 - off - stripH : py1 + off;
      if (start < 0 || start + stripH >= raw.height) continue;
      let inkCount = 0;
      for (let y = start; y < start + stripH; y++) {
        for (let x = px0; x <= px1; x += Math.max(1, Math.floor((px1 - px0) / 80))) {
          if (colorDistance(pix(x, y), bg) > inkThreshold) inkCount++;
        }
      }
      if (inkCount < bestInk) {
        bestInk = inkCount;
        bestStart = start;
      }
      if (inkCount === 0 && off >= 3) {
        bestStart = start;
        break;
      }
    }
    return { rows: Array.from({ length: stripH }, (_, i) => bestStart + i) };
  };
  const topRows = pickStrip(true).rows;
  const bottomRows = pickStrip(false).rows;

  const topMean: RGB[] = [];
  const bottomMean: RGB[] = [];
  const topClean: RGB[][] = [];
  const bottomClean: RGB[][] = [];
  for (let dx = 0; dx < pw; dx++) {
    const x = px0 + dx;
    const tPixels = topRows.map((y) => pix(x, y)).filter((c) => colorDistance(c, bg) <= inkThreshold);
    const bPixels = bottomRows.map((y) => pix(x, y)).filter((c) => colorDistance(c, bg) <= inkThreshold);
    const tUse = tPixels.length > 0 ? tPixels : topRows.map((y) => pix(x, y));
    const bUse = bPixels.length > 0 ? bPixels : bottomRows.map((y) => pix(x, y));
    const avg = (arr: RGB[]): RGB => ({
      r: arr.reduce((s, c) => s + c.r, 0) / arr.length,
      g: arr.reduce((s, c) => s + c.g, 0) / arr.length,
      b: arr.reduce((s, c) => s + c.b, 0) / arr.length,
    });
    topClean.push(tUse);
    bottomClean.push(bUse);
    topMean.push(avg(tUse));
    bottomMean.push(avg(bUse));
  }

  const feather = Math.max(2, Math.min(Math.round(ph * 0.16), Math.min(Math.round(sy * 4), 10)));
  for (let dy = 0; dy < ph; dy++) {
    const t = ph > 1 ? dy / (ph - 1) : 0.5;
    for (let dx = 0; dx < pw; dx++) {
      const tm = topMean[dx];
      const bm = bottomMean[dx];
      // Subtle real paper grain re-injected from nearby clean strips.
      const tPool = topClean[dx];
      const bPool = bottomClean[dx];
      const h = hash2(px0 + dx, py0 + dy);
      const grainSrc = (h & 1) === 0 && tPool.length > 1
        ? { c: tPool[h % tPool.length], m: tm }
        : bPool.length > 1
          ? { c: bPool[h % bPool.length], m: bm }
          : null;
      const gr = grainSrc ? (grainSrc.c.r - grainSrc.m.r) * 0.55 : 0;
      const gg = grainSrc ? (grainSrc.c.g - grainSrc.m.g) * 0.55 : 0;
      const gb = grainSrc ? (grainSrc.c.b - grainSrc.m.b) * 0.55 : 0;

      const edgeDist = Math.min(dx, pw - 1 - dx, dy, ph - 1 - dy);
      const u = feather > 0 ? Math.max(0, Math.min(1, edgeDist / feather)) : 1;
      const alpha = Math.round(u * u * (3 - 2 * u) * 255);

      const idx = (dy * pw + dx) * 4;
      rgba[idx] = clamp255(Math.round(tm.r * (1 - t) + bm.r * t + gr));
      rgba[idx + 1] = clamp255(Math.round(tm.g * (1 - t) + bm.g * t + gg));
      rgba[idx + 2] = clamp255(Math.round(tm.b * (1 - t) + bm.b * t + gb));
      rgba[idx + 3] = alpha;
    }
  }
  return { width: pw, height: ph, rgba };
}

/** Encode synthesized RGBA patch into a PNG byte array (browser main thread). */
export async function encodeScanPatchPng(patch: { width: number; height: number; rgba: Uint8ClampedArray }): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = patch.width;
  canvas.height = patch.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建画布编码背景修复块");
  ctx.putImageData(new ImageData(new Uint8ClampedArray(patch.rgba), patch.width, patch.height), 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), "image/png"));
  if (!blob) throw new Error("背景修复块 PNG 编码失败");
  return new Uint8Array(await blob.arrayBuffer());
}
