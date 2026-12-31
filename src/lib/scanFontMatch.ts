import { loadFont } from "../engine/fonts";
import type { TextEditFontKey } from "../engine/textEdit";
import type { RawBitmap } from "./colorSample";

const MATCH_KEYS: TextEditFontKey[] = ["sans", "sans-bold", "serif", "serif-bold", "kai", "fangsong"];

const facePromises = new Map<TextEditFontKey, Promise<string>>();
const CANON_W = 192;
const CANON_H = 48;

function familyName(key: TextEditFontKey): string {
  return `Mofang ScanMatch ${key}`;
}

function loadFaceFor(key: TextEditFontKey): Promise<string> {
  let p = facePromises.get(key);
  if (!p) {
    p = (async () => {
      const family = familyName(key);
      const bytes = await loadFont(key);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const face = new FontFace(family, copy.buffer, { weight: "400", style: "normal" });
      const loaded = await face.load();
      document.fonts.add(loaded);
      return family;
    })().catch((err) => {
      facePromises.delete(key);
      throw err;
    });
    facePromises.set(key, p);
  }
  return p;
}

/** Preload bundled font faces used for scan glyph template matching. */
export async function preloadScanMatchFonts(): Promise<void> {
  await Promise.allSettled(MATCH_KEYS.map((k) => loadFaceFor(k)));
}

export function scoreDensitySimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
    sumA += a[i];
    sumB += b[i];
  }
  const cosine = na > 1e-6 && nb > 1e-6 ? dot / Math.sqrt(na * nb) : 0;
  const ca = sumA / a.length;
  const cb = sumB / b.length;
  const densityDiff = ca > 1e-4 && cb > 1e-4 ? Math.abs(Math.log(ca / cb)) : Math.abs(ca - cb) * 10;
  return cosine - Math.min(0.25, densityDiff * 0.35);
}

function inkDensityFromPixels(data: Uint8ClampedArray, bgLuma: number, invert: boolean): Float32Array {
  const out = new Float32Array(data.length / 4);
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const v = invert ? luma : bgLuma - luma;
    out[j] = Math.max(0, Math.min(1, v / Math.max(30, Math.abs(bgLuma))));
  }
  return out;
}

function tightBoxOfDensity(d: Float32Array, w: number, h: number, threshold = 0.18): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  const minPerCol = Math.max(1, Math.floor(h * 0.025));
  const colCounts = new Array<number>(w).fill(0);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (d[y * w + x] > threshold) colCounts[x]++;
  }
  for (let x = 0; x < w; x++) {
    if (colCounts[x] >= minPerCol) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
    }
  }
  if (x1 < x0) return null;
  const rowCounts = new Array<number>(h).fill(0);
  for (let y = 0; y < h; y++) {
    for (let x = x0; x <= x1; x++) if (d[y * w + x] > threshold) rowCounts[y]++;
  }
  const minRow = Math.max(1, Math.floor((x1 - x0) * 0.012));
  for (let y = 0; y < h; y++) {
    if (rowCounts[y] >= minRow) {
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return y1 >= y0 ? { x0, y0, x1, y1 } : null;
}

function resampleDensity(src: Float32Array, sw: number, sh: number, box: { x0: number; y0: number; x1: number; y1: number }, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh);
  const bw = Math.max(1, box.x1 - box.x0 + 1);
  const bh = Math.max(1, box.y1 - box.y0 + 1);
  for (let y = 0; y < dh; y++) {
    const sy0 = box.y0 + (y / dh) * bh;
    const sy1 = box.y0 + ((y + 1) / dh) * bh;
    for (let x = 0; x < dw; x++) {
      const sx0 = box.x0 + (x / dw) * bw;
      const sx1 = box.x0 + ((x + 1) / dw) * bw;
      let sum = 0;
      let n = 0;
      const iy0 = Math.floor(sy0), iy1 = Math.min(sh - 1, Math.ceil(sy1) - 1);
      const ix0 = Math.floor(sx0), ix1 = Math.min(sw - 1, Math.ceil(sx1) - 1);
      for (let yy = iy0; yy <= iy1; yy++) {
        for (let xx = ix0; xx <= ix1; xx++) {
          sum += src[yy * sw + xx];
          n++;
        }
      }
      out[y * dw + x] = n > 0 ? sum / n : 0;
    }
  }
  return out;
}

/** Match a scanned line's glyph bitmap against bundled font renderings via normalized template correlation. */
export async function matchScanFontTemplate(
  raw: RawBitmap,
  page: { width: number; height: number },
  seg: { x0: number; x1: number; yTop: number; yBottom: number },
  text: string,
): Promise<{ fontKey: TextEditFontKey | null; scores: Partial<Record<TextEditFontKey, number>> }> {
  const cleanText = (text || "").trim().slice(0, 24);
  if (!cleanText) return { fontKey: null, scores: {} };

  const sx = raw.width / Math.max(1, page.width);
  const sy = raw.height / Math.max(1, page.height);
  const px0 = Math.max(0, Math.floor(seg.x0 * sx));
  const px1 = Math.min(raw.width - 1, Math.ceil(seg.x1 * sx));
  const py0 = Math.max(0, Math.floor(seg.yTop * sy));
  const py1 = Math.min(raw.height - 1, Math.ceil(seg.yBottom * sy));
  const w = px1 - px0 + 1;
  const h = py1 - py0 + 1;
  if (w < 4 || h < 4) return { fontKey: null, scores: {} };

  // Border luminance median as paper background brightness.
  const borderLuma: number[] = [];
  const pushLuma = (x: number, y: number) => {
    const i = (y * raw.width + x) * 4;
    borderLuma.push(0.299 * raw.data[i] + 0.587 * raw.data[i + 1] + 0.114 * raw.data[i + 2]);
  };
  for (let x = px0; x <= px1; x += 2) {
    pushLuma(x, Math.max(0, py0 - 3));
    pushLuma(x, Math.min(raw.height - 1, py1 + 3));
  }
  borderLuma.sort((a, b) => a - b);
  const bgLuma = borderLuma[Math.floor(borderLuma.length / 2)] || 240;
  const lightText = bgLuma < 128;

  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = ((py0 + y) * raw.width + (px0 + x)) * 4;
      const di = (y * w + x) * 4;
      rgba[di] = raw.data[si];
      rgba[di + 1] = raw.data[si + 1];
      rgba[di + 2] = raw.data[si + 2];
      rgba[di + 3] = 255;
    }
  }
  const origDensity = inkDensityFromPixels(rgba, bgLuma, lightText);
  const origBox = tightBoxOfDensity(origDensity, w, h);
  if (!origBox) return { fontKey: null, scores: {} };
  const origCanon = resampleDensity(origDensity, w, h, origBox, CANON_W, CANON_H);
  const origAspect = ((origBox.x1 - origBox.x0 + 1) / sx) / Math.max(1, (origBox.y1 - origBox.y0 + 1) / sy);

  const results = await Promise.allSettled(MATCH_KEYS.map((k) => loadFaceFor(k)));
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { fontKey: null, scores: {} };

  const scores: Partial<Record<TextEditFontKey, number>> = {};
  const fontPx = 44;
  canvas.width = 2200;
  canvas.height = Math.round(fontPx * 2);

  MATCH_KEYS.forEach((key, idx) => {
    const loaded = results[idx];
    if (loaded.status !== "fulfilled") return;
    const family = loaded.value;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#000000";
    ctx.font = `400 ${fontPx}px "${family}"`;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(cleanText, 24, Math.round(fontPx * 1.25));
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const dens = new Float32Array(canvas.width * canvas.height);
    for (let i = 0, j = 0; i < imgData.length; i += 4, j++) dens[j] = 1 - imgData[i] / 255;
    const box = tightBoxOfDensity(dens, canvas.width, canvas.height, 0.25);
    if (!box) return;
    const canon = resampleDensity(dens, canvas.width, canvas.height, box, CANON_W, CANON_H);
    const sim = scoreDensitySimilarity(origCanon, canon);
    const candAspect = (box.x1 - box.x0 + 1) / Math.max(1, box.y1 - box.y0 + 1);
    const aspectPenalty = Math.min(0.18, Math.abs(Math.log(origAspect / Math.max(0.1, candAspect))) * 0.12);
    scores[key] = sim - aspectPenalty;
  });

  let bestKey: TextEditFontKey | null = null;
  let bestScore = -Infinity;
  for (const k of MATCH_KEYS) {
    const s = scores[k];
    if (s !== undefined && s > bestScore) {
      bestScore = s;
      bestKey = k;
    }
  }
  return { fontKey: bestKey, scores };
}
