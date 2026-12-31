import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  StandardFonts,
  decodePDFRawStream,
  rgb,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import {
  applyTextEdits,
  inspectTextRunStyles,
  type TextEditSpec,
} from "../../src/engine/textEdit";
import { indexPageTextObjects } from "../../src/engine/pdfTextObjects";
import { getFontCodec } from "../../src/engine/fontCodec";
import { loadPdf } from "../../src/engine/pdfOps";
import { buildTtfSubset } from "../../src/engine/ttfSubset";
import { analyzeScanLinePatch } from "../../src/lib/scanPatch";
import { scoreLocalFont, type LocalFontInfo } from "../../src/lib/localFonts";
import { getPdfium, loadCjkFont, pdfText } from "./helpers";

const liberationPath = new URL("../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url);
const liberationTtf = new Uint8Array(readFileSync(liberationPath));
const sans = loadCjkFont("NotoSansSC-Regular.ttf");
const vtFor = (h: number): [number, number, number, number, number, number] => [1, 0, 0, -1, 0, h];

async function makeSpec(bytes: Uint8Array, overrides: Partial<TextEditSpec> & { pageNumber: number }): Promise<TextEditSpec> {
  const H = overrides.pageViewHeight ?? 300;
  return {
    mode: "replace",
    bounds: { x0: 40, y0: 80, x1: 180, y1: 115 },
    anchorX: 50,
    baselineY: 100,
    originalText: "",
    newText: "x",
    fontKey: "sans",
    fontSize: 24,
    color: { r: 0, g: 0, b: 0 },
    coverColor: { r: 1, g: 1, b: 1 },
    autoShrink: false,
    wrap: false,
    align: "left",
    viewportTransform: vtFor(H),
    pageViewWidth: 400,
    pageViewHeight: H,
    pageRotation: 0,
    ...overrides,
  };
}

async function renderDarkCount(bytes: Uint8Array): Promise<number> {
  const lib = await getPdfium();
  const doc = await lib.loadDocument(bytes);
  const page = doc.getPage(0);
  try {
    const r = await page.render({ scale: 2 });
    let dark = 0;
    for (let i = 0; i < r.data.length; i += 4) if (r.data[i] < 128) dark++;
    return dark;
  } finally {
    page.close();
    doc.destroy();
  }
}

async function makeSimpleDifferencesSubsetPdf(): Promise<{ bytes: Uint8Array; vb: { x0: number; y0: number; x1: number; y1: number } }> {
  const d0 = await PDFDocument.create();
  d0.registerFontkit(fontkit);
  const embedded = await d0.embedFont(liberationTtf, { subset: true });
  const p0 = d0.addPage([200, 100]);
  p0.drawText("abcd", { x: 10, y: 40, size: 12, font: embedded });
  const bytes0 = await d0.save();
  const d0r = await PDFDocument.load(bytes0);
  let fontFileObj: any;
  for (const [, obj] of (d0r.context as any).enumerateIndirectObjects()) {
    const d: PDFDict | undefined = obj?.dict || (obj instanceof PDFDict ? obj : undefined);
    const ff = d?.get(PDFName.of("FontFile2"));
    if (ff) {
      fontFileObj = d0r.context.lookup(ff as any);
      break;
    }
  }
  const subsetBytes = decodePDFRawStream(fontFileObj).decode();
  const fk: any = fontkit.create(liberationTtf);
  const upem = fk.unitsPerEm;
  const widths = [97, 98, 99, 100].map((cp) => Math.round((fk.glyphForCodePoint(cp).advanceWidth * 1000) / upem));

  const doc = await PDFDocument.create();
  const ffStream = doc.context.flateStream(subsetBytes);
  ffStream.dict.set(PDFName.of("Length1"), PDFNumber.of(subsetBytes.length));
  const ffRef = doc.context.register(ffStream);
  const page = doc.addPage([400, 300]);
  const fd = doc.context.obj({
    Type: "FontDescriptor", FontName: "ABCDEF+LiberationSans", Flags: 32, FontBBox: [0, -200, 1000, 900],
    ItalicAngle: 0, Ascent: 900, Descent: -200, CapHeight: 700, StemV: 80, FontFile2: ffRef,
  });
  const diffsArr = PDFArray.withContext(doc.context);
  diffsArr.push(PDFNumber.of(1));
  for (const n of ["a", "b", "c", "d"]) diffsArr.push(PDFName.of(n));
  const encDict = doc.context.obj({});
  encDict.set(PDFName.of("BaseEncoding"), PDFName.of("WinAnsiEncoding"));
  encDict.set(PDFName.of("Differences"), diffsArr);
  const fontDict = doc.context.obj({
    Type: "Font", Subtype: "TrueType", BaseFont: "ABCDEF+LiberationSans",
    FirstChar: 1, LastChar: 4, Widths: widths, FontDescriptor: doc.context.register(fd),
  });
  fontDict.set(PDFName.of("Encoding"), doc.context.register(encDict));
  const cmap = `begincmap\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n4 beginbfchar\n<01> <0061>\n<02> <0062>\n<03> <0063>\n<04> <0064>\nendbfchar\nendcmap`;
  fontDict.set(PDFName.of("ToUnicode"), doc.context.register(doc.context.flateStream(new TextEncoder().encode(cmap))));
  page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: doc.context.obj({ F1: doc.context.register(fontDict) }) }));
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(new TextEncoder().encode("BT /F1 24 Tf 0 0 0 rg 1 0 0 1 50 200 Tm <01020304> Tj ET"))));
  const bytes = await doc.save();

  const doc2 = await loadPdf(bytes);
  const r = indexPageTextObjects(doc2, doc2.getPage(0)).runs[0];
  const vb = { x0: r.bounds.x0, y0: 300 - r.bounds.y1, x1: r.bounds.x1, y1: 300 - r.bounds.y0 };
  return { bytes, vb };
}

describe("font encoding correctness (phantom codes & ToUnicode gaps)", () => {
  it("encodes Differences codes by their real codes and never invents phantom digit codes on subset fonts", async () => {
    const { bytes, vb } = await makeSimpleDifferencesSubsetPdf();
    const doc = await loadPdf(bytes);
    const fd = doc.getPage(0).node.Resources()!.lookup(PDFName.of("Font"), PDFDict)!.lookup(PDFName.of("F1"), PDFDict)!;
    const codec = getFontCodec(doc, fd);
    expect(Array.from(codec.encode("abcd").bytes)).toEqual([1, 2, 3, 4]);
    expect(codec.canEncodeChar("5")).toBe(false);
    expect(codec.encode("5").missing).toEqual(["5"]);

    const spec = await makeSpec(bytes, { bounds: vb, originalText: "abcd", newText: "55", pageNumber: 0 });
    const out = await applyTextEdits(bytes, [spec], { sans });
    expect(out.results[0].mode).toBe("object");
    expect(out.results[0].fontSource).not.toBe("embedded");
    const text = (await pdfText(out.bytes))[0];
    expect(text.replace(/\s/g, "")).toBe("55");
    expect(await renderDarkCount(out.bytes)).toBeGreaterThan(150);
  });

  it("augments incomplete ToUnicode from embedded TrueType cmap and the default identity CIDToGIDMap", async () => {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const font = await doc.embedFont(liberationTtf, { subset: false });
    const page = doc.addPage([400, 300]);
    page.drawText("A", { x: 50, y: 200, size: 28, font: font });
    const b0 = await doc.save();

    const d1 = await PDFDocument.load(b0);
    const fDict = d1.getPage(0).node.Resources()!.lookup(PDFName.of("Font"), PDFDict)!.values()
      .map((v) => d1.context.lookup(v as any, PDFDict))[0];
    const c1 = getFontCodec(d1, fDict);
    const codeA = (c1.encode("A").bytes[0] << 8) | c1.encode("A").bytes[1];
    const codeHex = codeA.toString(16).padStart(4, "0").toUpperCase();
    const miniCMap = `begincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfchar\n<${codeHex}> <0041>\nendbfchar\nendcmap`;
    fDict.set(PDFName.of("ToUnicode"), d1.context.register(d1.context.flateStream(new TextEncoder().encode(miniCMap))));
    const descendant = fDict.lookup(PDFName.of("DescendantFonts"), PDFArray).lookup(0, PDFDict);
    descendant.delete(PDFName.of("CIDToGIDMap"));
    const b1 = await d1.save();

    const doc2 = await loadPdf(b1);
    const fd2 = doc2.getPage(0).node.Resources()!.lookup(PDFName.of("Font"), PDFDict)!.values()
      .map((v) => doc2.context.lookup(v as any, PDFDict))[0];
    const codec2 = getFontCodec(doc2, fd2);
    expect(codec2.canEncodeChar("B")).toBe(true);

    const spec = await makeSpec(b1, { bounds: { x0: 45, y0: 65, x1: 85, y1: 105 }, originalText: "A", newText: "B", fontSize: 28, pageNumber: 0 });
    const out = await applyTextEdits(b1, [spec], { sans });
    expect(out.results[0].fontSource).toBe("embedded");
    const text = (await pdfText(out.bytes))[0];
    expect(text.replace(/\s/g, "")).toBe("B");
    expect(await renderDarkCount(out.bytes)).toBeGreaterThan(100);
  });
});

describe("minimal per-run diff and invisible OCR layer handling", () => {
  it("edits only the changed run and leaves the label run, font, and positioning bytes untouched", async () => {
    const doc = await PDFDocument.create();
    const fBold = await doc.embedFont(StandardFonts.HelveticaBold);
    const fMono = await doc.embedFont(StandardFonts.Courier);
    const page = doc.addPage([400, 300]);
    page.node.Resources()!.set(PDFName.of("Font"), doc.context.obj({ FB: fBold.ref, FM: fMono.ref }) as any);
    const stream = doc.context.flateStream(new TextEncoder().encode(
      "BT /FB 14 Tf 0 0 0 rg 1 0 0 1 50 200 Tm (Label: ) Tj ET BT /FM 14 Tf 0 0 0 rg 1 0 0 1 100 200 Tm (INV-1001) Tj ET",
    ));
    page.node.set(PDFName.of("Contents"), doc.context.register(stream));
    const bytes = await doc.save();

    const loaded = await loadPdf(bytes);
    const runs = indexPageTextObjects(loaded, loaded.getPage(0)).runs;
    expect(runs.map((r) => r.text)).toEqual(["Label: ", "INV-1001"]);
    const H = 300;
    const vb = { x0: 48, y0: H - 218, x1: 185, y1: H - 184 };
    const out = await applyTextEdits(bytes, [await makeSpec(bytes, {
      bounds: vb,
      runIds: runs.map((r) => r.id),
      originalText: "Label: INV-1001",
      newText: "Label: INV-2002",
      fontSize: 14,
      pageNumber: 0,
    })], { sans });

    expect(out.results[0].fontSource).toBe("embedded");
    const afterDoc = await PDFDocument.load(out.bytes);
    const cs: any = afterDoc.getPage(0).node.lookup(PDFName.of("Contents"));
    const afterRaw = Buffer.from(decodePDFRawStream(cs).decode()).toString("latin1");
    // Label run bytes completely untouched, Courier run patched in place, no new fonts needed.
    expect(afterRaw).toContain("1 0 0 1 50 200 Tm (Label: ) Tj");
    expect(afterRaw).toContain("<494e562d32303032>");
    expect(afterRaw).not.toContain("MFFont");
    expect((await pdfText(out.bytes))[0].replace(/\s+/g, " ")).toContain("Label: INV-2002");
  });

  it("detects Tr 3 hidden OCR text, replaces it with visible text on cover, and removes old hidden text from extraction", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([400, 300]);
    page.drawRectangle({ x: 0, y: 0, width: 400, height: 300, color: rgb(0.94, 0.92, 0.86) });
    page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: doc.context.obj({ F1: font.ref }) }) as any);
    const stream = doc.context.flateStream(new TextEncoder().encode(
      "BT /F1 16 Tf 0 0 0 rg 3 Tr 1 0 0 1 40 150 Tm (20261230) Tj ET",
    ));
    page.node.set(PDFName.of("Contents"), doc.context.register(stream));
    const bytes = await doc.save();

    const H = 300;
    const vb = { x0: 38, y0: H - 170, x1: 130, y1: H - 142 };
    const insp = await inspectTextRunStyles(bytes, [{ pageNumber: 0, bounds: vb, viewportTransform: vtFor(H) }]);
    expect(insp.styles[0]?.invisible).toBe(true);

    const spec = await makeSpec(bytes, {
      bounds: vb,
      runIds: insp.runIds[0],
      forceCover: true,
      useOriginalFont: false,
      fontKey: "sans",
      standardFont: StandardFonts.Helvetica,
      originalText: "20261230",
      newText: "20269999",
      color: { r: 0.08, g: 0.08, b: 0.08 },
      fontSize: 16,
      anchorX: 40,
      baselineY: H - 150,
      pageNumber: 0,
    });
    const out = await applyTextEdits(bytes, [spec], { sans });
    const text = (await pdfText(out.bytes))[0];
    expect(text).toContain("20269999");
    expect(text).not.toContain("20261230");
    expect(await renderDarkCount(out.bytes)).toBeGreaterThan(100);
  });
});

describe("color-only edits and missing ToUnicode Chinese decoding", () => {
  const fullSansTtf = new Uint8Array(readFileSync(new URL("../../public/fonts/NotoSansSC-Regular.ttf", import.meta.url)));

  async function makeCleanSubsetPdf(line: string, stripToUnicode = false) {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const subBytes = buildTtfSubset(fullSansTtf, line);
    const font = await doc.embedFont(subBytes, { subset: false });
    const page = doc.addPage([500, 300]);
    page.drawText(line, { x: 40, y: 200, size: 20, font, color: rgb(0.1, 0.1, 0.1) });
    let bytes = await doc.save();
    if (stripToUnicode) {
      const d = await PDFDocument.load(bytes);
      const fd = d.getPage(0).node.Resources()!.lookup(PDFName.of("Font"), PDFDict)!.values().map((v) => d.context.lookup(v as any, PDFDict))[0];
      fd.delete(PDFName.of("ToUnicode"));
      bytes = await d.save();
    }
    return bytes;
  }

  it("applies color-only changes without duplicating or skipping text", async () => {
    const line = "季度合同金额确认";
    const bytes = await makeCleanSubsetPdf(line);
    const loaded = await loadPdf(bytes);
    const r = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    expect(r.text).toBe(line);
    const vb = { x0: r.bounds.x0 - 2, y0: 300 - r.bounds.y1 - 2, x1: r.bounds.x1 + 4, y1: 300 - r.bounds.y0 + 2 };
    const spec = await makeSpec(bytes, {
      bounds: vb,
      runIds: [r.id],
      originalText: line,
      newText: line,
      color: { r: 0.85, g: 0.12, b: 0.1 },
      fontSize: 20,
      pageNumber: 0,
    });
    const out = await applyTextEdits(bytes, [spec], { sans: sans });
    expect(out.results[0].mode).toBe("object");
    const text = (await pdfText(out.bytes))[0].replace(/\s+/g, "");
    expect(text).toBe(line);

    const lib = await getPdfium();
    const d = await lib.loadDocument(out.bytes);
    const pg = d.getPage(0);
    const img = await pg.render({ scale: 2 });
    let red = 0;
    for (let i = 0; i < img.data.length; i += 4) if (img.data[i] > 150 && img.data[i + 1] < 90 && img.data[i + 2] < 90) red++;
    expect(red).toBeGreaterThan(200);
    pg.close();
    d.destroy();
  });

  it("decodes Type0 run text from embedded cmap when ToUnicode is missing and edits locally", async () => {
    const line = "编号壹贰叁肆伍陆";
    const bytes = await makeCleanSubsetPdf(line, true);
    const loaded = await loadPdf(bytes);
    const r = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    expect(r.text).toBe(line);

    const vb = { x0: r.bounds.x0 - 1, y0: 300 - r.bounds.y1 - 2, x1: r.bounds.x1 + 2, y1: 300 - r.bounds.y0 + 2 };
    const spec = await makeSpec(bytes, {
      bounds: vb,
      runIds: [r.id],
      originalText: line,
      newText: "编号柒捌玖拾",
      fontSize: 20,
      pageNumber: 0,
    });
    const out = await applyTextEdits(bytes, [spec], { sans: sans });
    expect(out.results[0].mode).toBe("object");
    expect(await renderDarkCount(out.bytes)).toBeGreaterThan(500);
  });
  it("keeps a contiguous newly typed CJK cluster on one fallback font", async () => {
    const bytes = await makeCleanSubsetPdf("甲乙丙丁");
    const loaded = await loadPdf(bytes);
    const run = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    const vb = { x0: run.bounds.x0, y0: 300 - run.bounds.y1, x1: run.bounds.x1, y1: 300 - run.bounds.y0 };
    const out = await applyTextEdits(bytes, [await makeSpec(bytes, {
      bounds: vb,
      runIds: [run.id],
      originalText: "甲乙丙丁",
      newText: "甲乙丙丁甲龘",
      fontSize: 20,
      pageNumber: 0,
    })], { sans: fullSansTtf });
    expect(out.results[0].mode).toBe("object");
    expect(out.results[0].uncoveredChars).toBeUndefined();
    expect((await pdfText(out.bytes))[0].replace(/\s+/g, "")).toBe("甲乙丙丁甲龘");
    const after = await PDFDocument.load(out.bytes);
    const stream: any = after.getPage(0).node.lookup(PDFName.of("Contents"));
    const raw = Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
    expect(raw.match(/ Tj/g)).toHaveLength(2);
  });
});

describe("user-provided font embedding and textured scan cover patches", () => {
  it("uses a provided TTF custom font with subset:true embedding and exact rendering", async () => {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const subsetFont = await doc.embedFont(liberationTtf, { subset: true });
    const page = doc.addPage([400, 300]);
    page.drawText("abcd", { x: 50, y: 200, size: 24, font: subsetFont });
    const bytes = await doc.save();
    const loaded = await loadPdf(bytes);
    const r = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    const vb = { x0: r.bounds.x0 - 2, y0: 300 - r.bounds.y1 - 2, x1: r.bounds.x1 + 2, y1: 300 - r.bounds.y0 + 2 };

    const out = await applyTextEdits(bytes, [await makeSpec(bytes, {
      bounds: vb,
      runIds: [r.id],
      customFontId: "user1",
      useOriginalFont: false,
      originalText: "abcd",
      newText: "abZ9",
      pageNumber: 0,
    })], { sans }, {}, [], { userFonts: { user1: liberationTtf } });
    expect(out.results[0].uncoveredChars).toBeUndefined();
    expect((await pdfText(out.bytes))[0].replace(/\s/g, "")).toBe("abZ9");
    expect(out.bytes.length - bytes.length).toBeLessThan(300_000);
  });

  it("uses the extracted original embedded font for newly inserted text", async () => {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const original = await doc.embedFont(liberationTtf, { subset: false });
    const page = doc.addPage([400, 300]);
    page.drawText("Original", { x: 50, y: 200, size: 24, font: original });
    const bytes = await doc.save();
    const loaded = await loadPdf(bytes);
    const run = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    const vb = { x0: run.bounds.x0, y0: 300 - run.bounds.y1, x1: run.bounds.x1, y1: 300 - run.bounds.y0 };
    const inspection = await inspectTextRunStyles(bytes, [{ pageNumber: 0, bounds: vb, viewportTransform: vtFor(300) }]);
    const id = inspection.styles[0]?.embeddedFontId;
    expect(id).toBeTruthy();
    const originalFonts = Object.fromEntries(Object.entries(inspection.embeddedFonts).map(([key, value]) => [key, value.bytes]));

    const out = await applyTextEdits(bytes, [await makeSpec(bytes, {
      mode: "insert",
      useOriginalFont: true,
      embeddedFontId: id,
      originalText: "",
      newText: "Zebra",
      bounds: { x0: 50, y0: 120, x1: 180, y1: 150 },
      anchorX: 50,
      baselineY: 150,
      pageNumber: 0,
    })], { sans }, originalFonts);
    expect(out.results[0].fontName).toContain("LiberationSans");
    expect((await pdfText(out.bytes))[0]).toContain("Zebra");
  });

  it("draws a supplied coverImage patch XObject instead of a flat polygon", async () => {
    const png = new Uint8Array(readFileSync(new URL("../fixtures/photo-2.png", import.meta.url)));
    const pdfDoc = await PDFDocument.create();
    const f = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const p = pdfDoc.addPage([400, 300]);
    p.drawText("old", { x: 50, y: 100, size: 20, font: f });
    const bytes = await pdfDoc.save();
    const out = await applyTextEdits(bytes, [await makeSpec(bytes, {
      bounds: { x0: 45, y0: 190, x1: 90, y1: 208 },
      forceCover: true,
      useOriginalFont: false,
      originalText: "old",
      newText: "new",
      coverImage: { bounds: { x0: 45, y0: 188, x1: 92, y1: 210 }, imageBytes: png, imageMime: "image/png" },
      pageNumber: 0,
    })], { sans });
    expect(out.results[0].mode).toBe("cover");
    const after = await PDFDocument.load(out.bytes);
    const xobjs = after.getPage(0).node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
    expect(xobjs.keys().length).toBeGreaterThanOrEqual(1);
    expect((await pdfText(out.bytes))[0]).toContain("new");
  });
});

describe("position stability, dragging, and character-local styles", () => {
  async function standardLinePdf(text = "Alpha One Beta Two") {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([500, 300]);
    page.drawText(text, { x: 50, y: 200, size: 18, font });
    return doc.save();
  }

  it("keeps the following suffix anchored when replacement text becomes shorter", async () => {
    const bytes = await standardLinePdf();
    const loaded = await loadPdf(bytes);
    const before = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    const suffixCode = before.codes.findIndex((_, index) => before.codec.decodeBytes(before.bytes.slice(before.codes[index].byteOffset)).startsWith(" Beta Two"));
    expect(suffixCode).toBeGreaterThan(0);
    const expectedX = before.codes[suffixCode].centerUser.x;
    const vb = { x0: before.bounds.x0, y0: 300 - before.bounds.y1, x1: before.bounds.x1, y1: 300 - before.bounds.y0 };
    const out = await applyTextEdits(bytes, [await makeSpec(bytes, {
      bounds: vb,
      runIds: [before.id],
      originalText: before.text,
      newText: "Alpha X Beta Two",
      fontSize: 18,
      pageNumber: 0,
    })], { sans });
    const afterDoc = await loadPdf(out.bytes);
    const suffix = indexPageTextObjects(afterDoc, afterDoc.getPage(0)).runs.find((run) => run.text === " Beta Two");
    expect(suffix).toBeTruthy();
    expect(suffix!.codes[0].centerUser.x).toBeCloseTo(expectedX, 1);
  });

  it("writes expanded text outside an old clipping path at page level so every new character stays visible", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([400, 300]);
    page.node.Resources()!.set(PDFName.of("Font"), doc.context.obj({ F1: font.ref }) as any);
    const stream = doc.context.flateStream(new TextEncoder().encode(
      "q 0 0 90 300 re W n BT /F1 18 Tf 1 0 0 1 50 200 Tm (ABC) Tj ET Q",
    ));
    page.node.set(PDFName.of("Contents"), doc.context.register(stream));
    const bytes = await doc.save();
    const loaded = await loadPdf(bytes);
    const run = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    expect(run.clipped).toBe(true);
    const vb = { x0: run.bounds.x0, y0: 300 - run.bounds.y1, x1: run.bounds.x1, y1: 300 - run.bounds.y0 };
    const out = await applyTextEdits(bytes, [await makeSpec(bytes, {
      bounds: vb,
      runIds: [run.id],
      originalText: "ABC",
      newText: "ABCDEF",
      anchorX: 50,
      baselineY: 100,
      fontSize: 18,
      pageNumber: 0,
    })], { sans });
    expect((await pdfText(out.bytes))[0].replace(/\s+/g, "")).toBe("ABCDEF");
    const pdfium = await getPdfium();
    const renderedDoc = await pdfium.loadDocument(out.bytes);
    const renderedPage = renderedDoc.getPage(0);
    const image = await renderedPage.render({ scale: 1 });
    let darkOutsideOldClip = 0;
    for (let y = 0; y < image.height; y++) for (let x = 95; x < 140; x++) {
      const i = (y * image.width + x) * 4;
      if (image.data[i] < 100) darkOutsideOldClip++;
    }
    expect(darkOutsideOldClip).toBeGreaterThan(20);
    renderedPage.close();
    renderedDoc.destroy();
  });

  it("moves a replaced line by the requested drag offset in PDF user space", async () => {
    const bytes = await standardLinePdf("Move Me");
    const loaded = await loadPdf(bytes);
    const before = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    const vb = { x0: before.bounds.x0, y0: 300 - before.bounds.y1, x1: before.bounds.x1, y1: 300 - before.bounds.y0 };
    const out = await applyTextEdits(bytes, [await makeSpec(bytes, {
      bounds: { x0: vb.x0 + 30, y0: vb.y0 + 20, x1: vb.x1 + 30, y1: vb.y1 + 20 },
      sourceBounds: vb,
      offsetX: 30,
      offsetY: 20,
      runIds: [before.id],
      originalText: before.text,
      newText: before.text,
      anchorX: before.baselineStart.x + 30,
      baselineY: 300 - before.baselineStart.y + 20,
      fontSize: 18,
      pageNumber: 0,
    })], { sans });
    const afterDoc = await loadPdf(out.bytes);
    const moved = indexPageTextObjects(afterDoc, afterDoc.getPage(0)).runs.find((run) => run.text === "Move Me");
    expect(moved).toBeTruthy();
    expect(moved!.baselineStart.x - before.baselineStart.x).toBeCloseTo(30, 1);
    expect(moved!.baselineStart.y - before.baselineStart.y).toBeCloseTo(-20, 1);
  });

  it("drags text out of a scaled Form XObject without applying its transform twice", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const inner = doc.context.flateStream(new TextEncoder().encode("BT /FInner 16 Tf 1 0 0 1 0 0 Tm (Scaled) Tj ET"));
    inner.dict.set(PDFName.of("Type"), PDFName.of("XObject"));
    inner.dict.set(PDFName.of("Subtype"), PDFName.of("Form"));
    inner.dict.set(PDFName.of("BBox"), doc.context.obj([0, 0, 100, 30]) as any);
    inner.dict.set(PDFName.of("Resources"), doc.context.obj({ Font: { FInner: font.ref } }) as any);
    const formRef = doc.context.register(inner);
    const page = doc.addPage([400, 300]);
    page.node.set(PDFName.of("Resources"), doc.context.obj({ XObject: { Fm1: formRef } }) as any);
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(new TextEncoder().encode("q 2 0 0 2 40 180 cm /Fm1 Do Q"))));
    const bytes = await doc.save();
    const loaded = await loadPdf(bytes);
    const before = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    expect(before.streamId).not.toBe("page");
    const vb = { x0: before.bounds.x0, y0: 300 - before.bounds.y1, x1: before.bounds.x1, y1: 300 - before.bounds.y0 };
    const out = await applyTextEdits(bytes, [await makeSpec(bytes, {
      bounds: { x0: vb.x0 + 30, y0: vb.y0 + 20, x1: vb.x1 + 30, y1: vb.y1 + 20 },
      sourceBounds: vb,
      offsetX: 30,
      offsetY: 20,
      runIds: [before.id],
      originalText: "Scaled",
      newText: "Scaled",
      anchorX: 70,
      baselineY: 140,
      fontSize: before.visualFontSize,
      pageNumber: 0,
    })], { sans });
    const afterDoc = await loadPdf(out.bytes);
    const runs = indexPageTextObjects(afterDoc, afterDoc.getPage(0)).runs.filter((run) => run.text === "Scaled");
    expect(runs).toHaveLength(1);
    expect(runs[0].baselineStart.x).toBeCloseTo(70, 1);
    expect(runs[0].baselineStart.y).toBeCloseTo(160, 1);
  });

  it("applies font and color only to the selected character range", async () => {
    const bytes = await standardLinePdf("Black Line");
    const loaded = await loadPdf(bytes);
    const run = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    const vb = { x0: run.bounds.x0, y0: 300 - run.bounds.y1, x1: run.bounds.x1, y1: 300 - run.bounds.y0 };
    const out = await applyTextEdits(bytes, [await makeSpec(bytes, {
      bounds: vb,
      runIds: [run.id],
      originalText: run.text,
      newText: run.text,
      styleRanges: [{ start: 0, end: 5, fontKey: "serif", useOriginalFont: false, color: { r: 0.85, g: 0.05, b: 0.05 } }],
      fontSize: 18,
      pageNumber: 0,
    })], { sans, serif: loadCjkFont("NotoSerifSC-Regular.ttf") });
    expect((await pdfText(out.bytes))[0].replace(/\s+/g, " ")).toContain("Black Line");
    const after = await PDFDocument.load(out.bytes);
    const stream: any = after.getPage(0).node.lookup(PDFName.of("Contents"));
    const raw = Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
    expect(raw).toContain("0.85 0.05 0.05 rg");
    expect(raw).toContain("MFFont");
  });

  it("applies character-local styles to inserted text as well", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([400, 300]);
    const bytes = await doc.save();
    const out = await applyTextEdits(bytes, [await makeSpec(bytes, {
      mode: "insert",
      originalText: "",
      newText: "ABCD",
      styleRanges: [{ start: 1, end: 3, fontKey: "serif", useOriginalFont: false, color: { r: 0.85, g: 0.05, b: 0.05 } }],
      fontSize: 18,
      pageNumber: 0,
    })], { sans, serif: loadCjkFont("NotoSerifSC-Regular.ttf") });
    expect((await pdfText(out.bytes))[0].replace(/\s+/g, "")).toBe("ABCD");
    const after = await PDFDocument.load(out.bytes);
    const stream: any = after.getPage(0).node.lookup(PDFName.of("Contents"));
    const raw = Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
    expect(raw).toContain("0.85 0.05 0.05 rg");
  });
});

describe("scan patch analysis and local font scoring", () => {
  it("inpaints a noisy paper background without leaving dark ink or hard edges and estimates baseline/boldness", () => {
    const W = 300, H = 100;
    const data = new Uint8Array(W * H * 4);
    const paper = { r: 242, g: 238, b: 224 };
    let seed = 42;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const n = ((seed >>> 24) / 255 - 0.5) * 10;
        const i = (y * W + x) * 4;
        data[i] = paper.r + n;
        data[i + 1] = paper.g + n;
        data[i + 2] = paper.b + n;
        data[i + 3] = 255;
      }
    }
    // Thick bold glyph strokes at y 34..50 (baseline y=51), x 20..160.
    for (let y = 34; y <= 51; y++) {
      for (let x = 20; x <= 160; x++) {
        if (x % 11 <= 4 || (y >= 48 && y <= 51)) {
          const i = (y * W + x) * 4;
          data[i] = 25; data[i + 1] = 25; data[i + 2] = 25;
        }
      }
    }
    const raw = { width: W, height: H, data };
    const a = analyzeScanLinePatch(raw, { width: 300, height: 100 }, { x0: 15, x1: 165, yTop: 30, yBottom: 55 }, { text: "BOLD 123", hintFontSize: 20 });
    expect(a.metrics.foundInk).toBe(true);
    expect(a.metrics.baselineY).toBeGreaterThanOrEqual(49);
    expect(a.metrics.baselineY).toBeLessThanOrEqual(52.5);
    expect(a.metrics.bold).toBe(true);

    // Composite patch over raw and inspect interior: ink must be gone and alpha feather must reach 0 at corners.
    let interiorDark = 0;
    const bx0 = Math.ceil(a.boundsViewport.x0 * W);
    const bx1 = Math.floor(a.boundsViewport.x1 * W) - 1;
    const by0 = Math.ceil(a.boundsViewport.y0 * H);
    const by1 = Math.floor(a.boundsViewport.y1 * H) - 1;
    for (let y = by0; y <= by1; y++) {
      for (let x = bx0; x <= bx1; x++) {
        const px = x - bx0, py = y - by0;
        const idx = (py * a.width + px) * 4;
        const alpha = a.rgba[idx + 3] / 255;
        const origIdx = (y * W + x) * 4;
        const r = data[origIdx] * (1 - alpha) + a.rgba[idx] * alpha;
        if (x > bx0 + 6 && x < bx1 - 6 && y > by0 + 6 && y < by1 - 6 && r < 120) interiorDark++;
      }
    }
    expect(interiorDark).toBe(0);
    expect(a.rgba[3]).toBe(0);
    const centerIdx = ((Math.floor(a.height / 2) * a.width) + Math.floor(a.width / 2)) * 4;
    expect(a.rgba[centerIdx + 3]).toBe(255);
  });

  it("expands ink detection beyond an underestimated OCR box so outer glyph strokes are fully covered", () => {
    const W = 200, H = 80;
    const data = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      data[i] = 246; data[i + 1] = 244; data[i + 2] = 236; data[i + 3] = 255;
    }
    // Strokes from x=20..78, but OCR box ends early at x1=68 (cuts through final glyph).
    for (let y = 28; y <= 48; y++) for (let x = 20; x <= 78; x++) {
      if (x < 24 || (x > 62 && x < 78)) {
        const i = (y * W + x) * 4;
        data[i] = 20; data[i + 1] = 20; data[i + 2] = 20;
      }
    }
    const a = analyzeScanLinePatch({ width: W, height: H, data }, { width: W, height: H }, { x0: 18, x1: 68, yTop: 25, yBottom: 52 }, { text: "Box" });
    expect(a.boundsViewport.x1).toBeGreaterThan(80);
    // Composite and verify zero dark pixels remain inside opaque interior including x 62..80.
    const bx0 = Math.ceil(a.boundsViewport.x0);
    const bx1 = Math.floor(a.boundsViewport.x1) - 1;
    const by0 = Math.ceil(a.boundsViewport.y0);
    const by1 = Math.floor(a.boundsViewport.y1) - 1;
    let darkLeft = 0;
    for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
      const px = x - bx0, py = y - by0;
      const idx = (py * a.width + px) * 4;
      const al = a.rgba[idx + 3] / 255;
      const oi = (y * W + x) * 4;
      const r = data[oi] * (1 - al) + a.rgba[idx] * al;
      if (al > 0.98 && r < 120) darkLeft++;
    }
    expect(darkLeft).toBe(0);
  });

  it("scores exact PostScript names above loose family matches", () => {
    const mk = (family: string, fullName: string, postscriptName: string, style: string): LocalFontInfo => ({
      family, fullName, postscriptName, style, blob: async () => new Blob(),
    });
    const list = [
      mk("Arial", "Arial Regular", "ArialMT", "Regular"),
      mk("Arial", "Arial Bold", "Arial-BoldMT", "Bold"),
      mk("Arial Unicode MS", "Arial Unicode MS", "ArialUnicodeMS", "Regular"),
    ];
    const q = { baseFont: "ABCDEF+Arial-BoldMT", bold: true, italic: false };
    const scores = list.map((f) => scoreLocalFont(q, f));
    expect(scores[1]).toBeGreaterThan(scores[0]);
    expect(scores[1]).toBeGreaterThan(scores[2]);
    expect(scores[1]).toBeGreaterThan(1000);
  });
});
