import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { PDFiumLibrary } from "@hyzyla/pdfium";
import { buildTtfSubset } from "../../src/engine/ttfSubset";
import { scoreDensitySimilarity } from "../../src/lib/scanFontMatch";

describe("clean TrueType subsetter (buildTtfSubset)", () => {
  it("builds a tiny valid glyf subset that PDFium renders completely and text extraction matches", async () => {
    const bytes = new Uint8Array(readFileSync(new URL("../../public/fonts/NotoSansSC-Regular.ttf", import.meta.url)));
    const sample = "清体子集测试éüé123ABC";
    const subBytes = buildTtfSubset(bytes, sample);

    // Fontkit itself must be able to decode every glyph outline (fontkit's own TTFSubset fails this).
    const fk: any = fontkit.create(subBytes);
    for (let gid = 0; gid < fk.numGlyphs; gid++) {
      const g = fk.getGlyph(gid);
      expect(() => g.path).not.toThrow();
    }

    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const font = await doc.embedFont(subBytes, { subset: false });
    const page = doc.addPage([700, 120]);
    page.drawText(sample, { x: 30, y: 50, size: 24, font });
    const pdfBytes = await doc.save();
    expect(pdfBytes.length).toBeLessThan(40_000);

    const lib = await PDFiumLibrary.init();
    const d = await lib.loadDocument(pdfBytes);
    const pg = d.getPage(0);
    const r = await pg.render({ scale: 2 });
    let dark = 0;
    for (let i = 0; i < r.data.length; i += 4) if (r.data[i] < 128) dark++;
    expect(pg.getText().replace(/\s+/g, "")).toBe(sample.replace(/\s+/g, ""));
    expect(dark).toBeGreaterThan(2500);
    pg.close();
    d.destroy();
  });
});

describe("scan template density similarity", () => {
  it("scores identical glyph density masks higher than mismatched density", () => {
    const a = new Float32Array(64).map((_, i) => (i % 4 < 2 ? 0.8 : 0.05));
    const b = new Float32Array(a);
    const c = new Float32Array(64).map((_, i) => (i % 4 >= 2 ? 0.9 : 0.02));
    expect(scoreDensitySimilarity(a, b)).toBeGreaterThan(0.95);
    expect(scoreDensitySimilarity(a, c)).toBeLessThan(0.6);
  });
});
