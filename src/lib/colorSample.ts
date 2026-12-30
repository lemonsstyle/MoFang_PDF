import type { PageTextData } from "./types";

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export function rgbToHex({ r, g, b }: RGB): string {
  const to = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

export function hexToRgb(hex: string, fallback: RGB = { r: 0, g: 0, b: 0 }): RGB {
  const clean = (hex || "").replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

export function rgbUnit(hex: string, fallback = { r: 0, g: 0, b: 0 }): { r: number; g: number; b: number } {
  const c = hexToRgb(hex, { r: fallback.r * 255, g: fallback.g * 255, b: fallback.b * 255 });
  return { r: c.r / 255, g: c.g / 255, b: c.b / 255 };
}

export interface RawBitmap {
  width: number;
  height: number;
  /** RGBA, width * height * 4 bytes. */
  data: Uint8Array;
}

export interface SampledColors {
  textHex: string;
  backgroundHex: string;
}

function samplePixel(raw: RawBitmap, px: number, py: number): RGB | null {
  const x = Math.max(0, Math.min(raw.width - 1, Math.round(px)));
  const y = Math.max(0, Math.min(raw.height - 1, Math.round(py)));
  const idx = (y * raw.width + x) * 4;
  if (idx + 2 >= raw.data.length) return null;
  return { r: raw.data[idx], g: raw.data[idx + 1], b: raw.data[idx + 2] };
}

/**
 * Sample text colour and background colour for a line segment from a rendered page bitmap.
 * Background = mode of a ring around the bbox; text = average of the highest-contrast pixels.
 */
export function sampleSegmentColors(
  raw: RawBitmap,
  page: PageTextData,
  segment: { x0: number; x1: number; yTop: number; yBottom: number },
): SampledColors {
  const sx = raw.width / Math.max(1, page.width);
  const sy = raw.height / Math.max(1, page.height);
  const x0 = segment.x0 * sx;
  const x1 = segment.x1 * sx;
  const y0 = segment.yTop * sy;
  const y1 = segment.yBottom * sy;
  const pad = Math.max(3, 3 * sx);

  // ---- background ring ----
  const buckets = new Map<number, { count: number; r: number; g: number; b: number }>();
  const addRingPixel = (px: number, py: number) => {
    const c = samplePixel(raw, px, py);
    if (!c) return;
    const key = ((c.r >> 4) << 8) | ((c.g >> 4) << 4) | (c.b >> 4);
    const entry = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 };
    entry.count += 1;
    entry.r += c.r;
    entry.g += c.g;
    entry.b += c.b;
    buckets.set(key, entry);
  };
  const stepX = Math.max(1, (x1 - x0) / 24);
  const stepY = Math.max(1, (y1 - y0) / 8);
  for (let px = x0; px <= x1; px += stepX) {
    addRingPixel(px, y0 - pad);
    addRingPixel(px, y1 + pad);
  }
  for (let py = y0; py <= y1; py += stepY) {
    addRingPixel(x0 - pad, py);
    addRingPixel(x1 + pad, py);
  }
  addRingPixel(x0 - pad, y0 - pad);
  addRingPixel(x1 + pad, y0 - pad);
  addRingPixel(x0 - pad, y1 + pad);
  addRingPixel(x1 + pad, y1 + pad);

  let bg: RGB = { r: 255, g: 255, b: 255 };
  let bestCount = -1;
  for (const entry of buckets.values()) {
    if (entry.count > bestCount) {
      bestCount = entry.count;
      bg = { r: entry.r / entry.count, g: entry.g / entry.count, b: entry.b / entry.count };
    }
  }

  // ---- text pixels inside bbox ----
  const candidates: { dist: number; r: number; g: number; b: number }[] = [];
  const ix0 = Math.max(0, Math.floor(x0));
  const ix1 = Math.min(raw.width - 1, Math.ceil(x1));
  const iy0 = Math.max(0, Math.floor(y0));
  const iy1 = Math.min(raw.height - 1, Math.ceil(y1));
  const step = Math.max(1, Math.round(Math.max(sx, sy) * 0.75));
  for (let py = iy0; py <= iy1; py += step) {
    for (let px = ix0; px <= ix1; px += step) {
      const c = samplePixel(raw, px, py);
      if (!c) continue;
      const dist = Math.abs(c.r - bg.r) + Math.abs(c.g - bg.g) + Math.abs(c.b - bg.b);
      if (dist > 45) candidates.push({ dist, r: c.r, g: c.g, b: c.b });
    }
  }
  let text: RGB = { r: 26, g: 24, b: 21 };
  if (candidates.length > 0) {
    candidates.sort((a, b) => b.dist - a.dist);
    const take = Math.max(1, Math.min(candidates.length, Math.max(6, Math.floor(candidates.length * 0.12))));
    let sum = { r: 0, g: 0, b: 0 };
    for (let i = 0; i < take; i++) {
      sum.r += candidates[i].r;
      sum.g += candidates[i].g;
      sum.b += candidates[i].b;
    }
    text = { r: sum.r / take, g: sum.g / take, b: sum.b / take };
  }

  return { textHex: rgbToHex(text), backgroundHex: rgbToHex(bg) };
}
