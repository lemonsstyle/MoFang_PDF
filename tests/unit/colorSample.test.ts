import { describe, expect, it } from "vitest";
import { hexToRgb, rgbToHex, sampleSegmentColors, type RawBitmap } from "../../src/lib/colorSample";
import type { PageTextData } from "../../src/lib/types";

describe("color sampling", () => {
  it("hex conversions round-trip", () => {
    const rgb = hexToRgb("#c34a2c");
    expect(rgb).toEqual({ r: 195, g: 74, b: 44 });
    expect(rgbToHex(rgb)).toBe("#c34a2c");
    expect(hexToRgb("bad", { r: 1, g: 2, b: 3 })).toEqual({ r: 1, g: 2, b: 3 });
  });

  it("detects background and dark text colours from a rendered bitmap", () => {
    const width = 200;
    const height = 100;
    const data = new Uint8Array(width * height * 4);
    // beige background
    for (let i = 0; i < width * height; i++) {
      data[i * 4] = 244;
      data[i * 4 + 1] = 236;
      data[i * 4 + 2] = 220;
      data[i * 4 + 3] = 255;
    }
    // dark text block at viewport coords x 20..100, y 20..40 (scale 2 → px 40..200, 40..80)
    for (let y = 44; y < 76; y++) {
      for (let x = 44; x < 180; x += 4) {
        const i = (y * width + x) * 4;
        data[i] = 40;
        data[i + 1] = 30;
        data[i + 2] = 20;
      }
    }
    const raw: RawBitmap = { width, height, data };
    const page: PageTextData = {
      pageNumber: 0,
      width: 100,
      height: 50,
      rotation: 0,
      styles: {},
      viewportTransform: [1, 0, 0, -1, 0, 50],
      items: [],
    };
    const colors = sampleSegmentColors(raw, page, { x0: 20, x1: 92, yTop: 20, yBottom: 40 });
    expect(colors.backgroundHex).toBe("#f4ecdc");
    expect(hexToRgb(colors.textHex).r).toBeLessThan(80);
    expect(hexToRgb(colors.textHex).g).toBeLessThan(70);
  });
});
