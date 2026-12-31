import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  PDFDocument,
  PDFName,
  PDFDict,
  PDFNumber,
  PDFHexString,
  StandardFonts,
  rgb,
  decodePDFRawStream,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { PDFiumLibrary } from "@hyzyla/pdfium";
import {
  applyTextEdits,
  inspectTextRunStyles,
  type TextEditSpec,
} from "../../src/engine/textEdit";
import { indexPageTextObjects } from "../../src/engine/pdfTextObjects";
import { getFontCodec } from "../../src/engine/fontCodec";
import { loadPdf } from "../../src/engine/pdfOps";
import { buildTtfSubset } from "../../src/engine/ttfSubset";
import { loadCjkFont, pdfText } from "./helpers";

const sans = loadCjkFont("NotoSansSC-Regular.ttf");
const sansBold = loadCjkFont("NotoSansSC-Bold.ttf");
const vtFor = (h: number): [number, number, number, number, number, number] => [1, 0, 0, -1, 0, h];

function hexOf(text: string): string {
  return "<" + Array.from(new TextEncoder().encode(text)).map((b) => b.toString(16).padStart(2, "0")).join("") + ">";
}

function blankGlyph(bytes: Uint8Array, ch: string): Uint8Array {
  const out = bytes.slice();
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const tables = new Map<string, number>();
  for (let i = 0; i < view.getUint16(4); i++) {
    const at = 12 + i * 16;
    tables.set(String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3)), view.getUint32(at + 8));
  }
  const fk: any = fontkit.create(out);
  const gid = fk.glyphForCodePoint(ch.codePointAt(0)!).id as number;
  const head = tables.get("head")!;
  const loca = tables.get("loca")!;
  if (view.getInt16(head + 50) === 0) {
    view.setUint16(loca + (gid + 1) * 2, view.getUint16(loca + gid * 2));
  } else {
    view.setUint32(loca + (gid + 1) * 4, view.getUint32(loca + gid * 4));
  }
  const check: any = fontkit.create(out);
  expect(check.glyphForCodePoint(ch.codePointAt(0)!).path.commands).toHaveLength(0);
  return out;
}

async function countDarkPixels(bytes: Uint8Array, region?: { x0: number; y0: number; x1: number; y1: number }): Promise<number> {
  const lib = await PDFiumLibrary.init();
  const doc = await lib.loadDocument(bytes);
  const page = doc.getPage(0);
  try {
    const r = await page.render({ scale: 1 });
    let n = 0;
    for (let y = 0; y < r.height; y++) {
      if (region && (y < region.y0 || y >= region.y1)) continue;
      for (let x = 0; x < r.width; x++) {
        if (region && (x < region.x0 || x >= region.x1)) continue;
        const i = (y * r.width + x) * 4;
        if (r.data[i] < 120 && r.data[i + 1] < 120 && r.data[i + 2] < 120) n++;
      }
    }
    return n;
  } finally {
    page.close();
    doc.destroy();
  }
}

async function pixelDiffOutside(
  before: Uint8Array,
  after: Uint8Array,
  keepBand: { x0: number; y0: number; x1: number; y1: number },
): Promise<{ outside: number; inside: number }> {
  const lib = await PDFiumLibrary.init();
  const d0 = await lib.loadDocument(before);
  const d1 = await lib.loadDocument(after);
  const p0 = d0.getPage(0);
  const p1 = d1.getPage(0);
  try {
    const r0 = await p0.render({ scale: 1 });
    const r1 = await p1.render({ scale: 1 });
    let outside = 0;
    let inside = 0;
    for (let y = 0; y < r0.height; y++) {
      for (let x = 0; x < r0.width; x++) {
        const i = (y * r0.width + x) * 4;
        const diff = Math.abs(r0.data[i] - r1.data[i]) + Math.abs(r0.data[i + 1] - r1.data[i + 1]) + Math.abs(r0.data[i + 2] - r1.data[i + 2]);
        if (diff > 20) {
          if (y < keepBand.y0 - 2 || y > keepBand.y1 + 2) outside++;
          else inside++;
        }
      }
    }
    return { outside, inside };
  } finally {
    p0.close();
    p1.close();
    d0.destroy();
    d1.destroy();
  }
}

async function makeEmbeddedType0Pdf(): Promise<{ bytes: Uint8Array; line1: string; line2: string }> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(sans, { subset: false });
  const bold = await doc.embedFont(sansBold, { subset: false });
  const page = doc.addPage([595.28, 841.89]);
  page.drawText("季度交付报告", { x: 56, y: 720, size: 18, font: bold, color: rgb(0.1, 0.1, 0.09) });
  page.drawText("本季度各区域团队保持稳定增长，交付效率提升。", { x: 56, y: 680, size: 12, font, color: rgb(0.2, 0.2, 0.2) });
  page.drawText("客户满意度持续改善，未改行的字保持不变。", { x: 56, y: 650, size: 12, font, color: rgb(0.1, 0.1, 0.09) });
  return { bytes: await doc.save(), line1: "本季度各区域团队保持稳定增长，交付效率提升。", line2: "客户满意度持续改善，未改行的字保持不变。" };
}

describe("high-fidelity in-place text editing", () => {
  it("edits embedded Type0 TrueType text using its original font and leaves every other pixel untouched", async () => {
    const { bytes, line1, line2 } = await makeEmbeddedType0Pdf();
    const doc = await loadPdf(bytes);
    const index = indexPageTextObjects(doc, doc.getPage(0));
    expect(index.runs.length).toBe(3);
    const r1 = index.runs[1];
    expect(r1.text).toBe(line1);
    expect(r1.codec.kind).toBe("type0");
    const fontDicts = doc.getPage(0).node.Resources()!.lookup(PDFName.of("Font")) as PDFDict;
    const beforeFontKeys = fontDicts.keys().length;

    const H = 841.89;
    const vb = { x0: r1.bounds.x0, y0: H - r1.bounds.y1, x1: r1.bounds.x1, y1: H - r1.bounds.y0 };
    const insp = await inspectTextRunStyles(bytes, [{ pageNumber: 0, bounds: vb, viewportTransform: vtFor(H) }]);
    expect(insp.styles[0]).not.toBeNull();
    expect(insp.styles[0]!.color!.r).toBeCloseTo(0.2, 2);
    const embeddedId = insp.styles[0]!.embeddedFontId;
    expect(embeddedId).toBeTruthy();
    expect(insp.embeddedFonts[embeddedId!].bytes.length).toBeGreaterThan(1000);

    // Only characters already covered by the subset (drawn with same font object).
    const newText = "客户满意度各区域增长";
    const spec: TextEditSpec = {
      pageNumber: 0,
      runIds: insp.runIds[0],
      bounds: vb,
      anchorX: r1.baselineStart.x,
      baselineY: vb.y1,
      originalText: line1,
      newText,
      fontKey: "sans",
      fontSize: r1.visualFontSize,
      color: r1.color,
      coverColor: { r: 1, g: 1, b: 1 },
      autoShrink: false,
      wrap: false,
      align: "left",
      viewportTransform: vtFor(H),
      pageViewWidth: 595.28,
      pageViewHeight: H,
      pageRotation: 0,
    };
    const out = await applyTextEdits(bytes, [spec], { sans });
    expect(out.results[0].mode).toBe("object");
    expect(out.results[0].fontSource).toBe("embedded");
    expect(out.results[0].fontName).toContain("NotoSans");

    const afterDoc = await PDFDocument.load(out.bytes);
    const afterFonts = afterDoc.getPage(0).node.Resources()!.lookup(PDFName.of("Font")) as PDFDict;
    expect(afterFonts.keys().length).toBe(beforeFontKeys); // zero extra font objects embedded

    const text = (await pdfText(out.bytes))[0];
    expect(text).toContain(newText);
    expect(text).not.toContain(line1);
    expect(text).toContain(line2);
    expect(text).toContain("季度交付报告");

    const diff = await pixelDiffOutside(bytes, out.bytes, vb);
    expect(diff.inside).toBeGreaterThan(50);
    expect(diff.outside).toBe(0);
  });

  it("handles subset-missing glyphs with mixed fallback, exact read-back, and honest uncovered reporting", async () => {
    const ttf = readFileSync(new URL("../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url));
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const latinSubset = await doc.embedFont(ttf, { subset: true });
    const page = doc.addPage([500, 200]);
    page.drawText("Original Report ABC", { x: 40, y: 120, size: 20, font: latinSubset, color: rgb(0.1, 0.1, 0.1) });
    page.drawText("Untouched neighbor line", { x: 40, y: 70, size: 20, font: latinSubset });
    const bytes = await doc.save();

    const loaded = await loadPdf(bytes);
    const index = indexPageTextObjects(loaded, loaded.getPage(0));
    const r1 = index.runs.find((r) => r.text === "Original Report ABC")!;
    expect(r1.codec.kind).toBe("type0"); // pdf-lib embeds custom TrueType fonts as Type0 Identity-H
    const H = 200;
    const vb = { x0: r1.bounds.x0, y0: H - r1.bounds.y1, x1: r1.bounds.x1, y1: H - r1.bounds.y0 };
    const newText = "Report 发票鑫";
    const spec: TextEditSpec = {
      pageNumber: 0,
      runIds: [r1.id],
      bounds: vb,
      anchorX: r1.baselineStart.x,
      baselineY: vb.y1,
      originalText: r1.text,
      newText,
      fontKey: "sans",
      fontSize: 20,
      color: r1.color,
      coverColor: { r: 1, g: 1, b: 1 },
      autoShrink: false,
      wrap: false,
      align: "left",
      viewportTransform: vtFor(H),
      pageViewWidth: 500,
      pageViewHeight: H,
      pageRotation: 0,
    };
    const out = await applyTextEdits(bytes, [spec], { sans });
    expect(out.results[0].mode).toBe("object");
    expect(out.results[0].fontSource).toBe("mixed");
    expect(out.results[0].uncoveredChars).toBeUndefined();
    expect((await pdfText(out.bytes))[0]).toContain(newText);
    expect(await countDarkPixels(out.bytes, vb)).toBeGreaterThan(150);

    const diff = await pixelDiffOutside(bytes, out.bytes, vb);
    expect(diff.outside).toBe(0);

    // The expanded bundled Sans covers CJK Extension A; unsupported astral characters are still reported atomically.
    const rareSpec = { ...spec, newText: "Report 龘𠮷" };
    const out2 = await applyTextEdits(bytes, [rareSpec], { sans });
    expect(out2.results[0].uncoveredChars).toEqual(["𠮷"]);
    const text2 = (await pdfText(out2.bytes))[0];
    expect(text2).toContain("Report");
    expect(text2).toContain("龘");
    expect(text2).not.toContain("𠮷");
  });

  it("replaces only the selected slice of a wide TJ operator and keeps untouched bytes and positions", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([500, 200]);
    page.node.Resources()!.set(PDFName.of("Font"), doc.context.obj({ F1: font.ref }) as any);
    const str = PDFHexString.fromText("Alpha One Beta Two").toString();
    // Single TJ operator spanning both phrases with kerning array intact around replaced span.
    const content = `BT /F1 18 Tf 1 0 0 1 40 120 Tm [${str} -20 <21>] TJ ET`;
    // Use pure ASCII kerning content:
    const text = "Alpha One Beta Two";
    const bytesStr = new TextEncoder().encode(text);
    let hex = "";
    for (const b of bytesStr) hex += b.toString(16).padStart(2, "0");
    void str;
    const stream = doc.context.flateStream(new TextEncoder().encode(`BT /F1 18 Tf 1 0 0 1 40 120 Tm [<${hex.slice(0, 18)}> -30 <${hex.slice(18)}>] TJ ET`));
    page.node.set(PDFName.of("Contents"), doc.context.register(stream));
    const bytes = await doc.save();

    const vb = { x0: 40, y0: 200 - 120 - 16, x1: 40 + 75, y1: 200 - 120 + 5 };
    const out = await applyTextEdits(bytes, [{
      pageNumber: 0,
      bounds: vb,
      anchorX: 40,
      baselineY: 84,
      originalText: "Alpha One",
      newText: "Gamma",
      fontKey: "sans",
      fontSize: 18,
      color: { r: 0, g: 0, b: 0 },
      coverColor: { r: 1, g: 1, b: 1 },
      autoShrink: false,
      wrap: false,
      align: "left",
      viewportTransform: vtFor(200),
      pageViewWidth: 500,
      pageViewHeight: 200,
      pageRotation: 0,
    }], { sans });
    expect(out.results[0].mode).toBe("object");
    const extracted = (await pdfText(out.bytes))[0].replace(/\s+/g, " ");
    expect(extracted).toContain("Gamma");
    expect(extracted).toContain("Beta Two");
    expect(extracted).not.toContain("Alpha One");

    const afterDoc = await PDFDocument.load(out.bytes);
    const afterStream = afterDoc.getPage(0).node.lookup(PDFName.of("Contents")) as any;
    const afterRaw = Buffer.from(decodePDFRawStream(afterStream).decode()).toString("latin1");
    expect(extracted.replace(/\s+/g, " ").trim()).toBe("Gamma Beta Two");
    expect(afterRaw.toLowerCase()).toContain("<20426574612054776f>"); // kerning number and untouched " Beta Two" raw bytes preserved
  });

  it("edits one placement of a shared Form XObject without altering other placements", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const inner = doc.context.flateStream(new TextEncoder().encode(`BT /FInner 16 Tf 1 0 0 1 0 0 Tm ${hexOf("Shared Line")} Tj ET`));
    inner.dict.set(PDFName.of("Type"), PDFName.of("XObject"));
    inner.dict.set(PDFName.of("Subtype"), PDFName.of("Form"));
    inner.dict.set(PDFName.of("BBox"), doc.context.obj([0, 0, 200, 24]) as any);
    inner.dict.set(PDFName.of("Resources"), doc.context.obj({ Font: { FInner: font.ref } }) as any);
    const formRef = doc.context.register(inner);

    const page = doc.addPage([400, 320]);
    page.node.set(PDFName.of("Resources"), doc.context.obj({
      XObject: { Fm1: formRef },
    }) as any);
    const pageStream = doc.context.flateStream(new TextEncoder().encode("q 1 0 0 1 40 210 cm /Fm1 Do Q\nq 1 0 0 1 40 110 cm /Fm1 Do Q"));
    page.node.set(PDFName.of("Contents"), doc.context.register(pageStream));
    const bytes = await doc.save();

    const loaded = await loadPdf(bytes);
    const index = indexPageTextObjects(loaded, loaded.getPage(0));
    const inXObj = index.runs.filter((r) => r.streamId !== "page");
    expect(inXObj.length).toBe(2);
    expect(inXObj[0].text).toBe("Shared Line");

    const H = 320;
    const upper = inXObj[0].bounds.y0 > inXObj[1].bounds.y0 ? inXObj[0] : inXObj[1];
    const vb = { x0: upper.bounds.x0, y0: H - upper.bounds.y1, x1: upper.bounds.x1, y1: H - upper.bounds.y0 };
    const out = await applyTextEdits(bytes, [{
      pageNumber: 0,
      runIds: [upper.id],
      bounds: vb,
      anchorX: vb.x0,
      baselineY: vb.y1,
      originalText: "Shared Line",
      newText: "Edited Top",
      fontKey: "sans",
      fontSize: 16,
      color: { r: 0, g: 0, b: 0 },
      coverColor: { r: 1, g: 1, b: 1 },
      autoShrink: false,
      wrap: false,
      align: "left",
      viewportTransform: vtFor(H),
      pageViewWidth: 400,
      pageViewHeight: H,
      pageRotation: 0,
    }], { sans });

    expect(out.results[0].mode).toBe("object");
    const text = (await pdfText(out.bytes))[0];
    const newCount = text.split("Edited Top").length - 1;
    const oldCount = text.split("Shared Line").length - 1;
    expect(newCount).toBe(1);
    expect(oldCount).toBe(1);
    const afterDoc = await loadPdf(out.bytes);
    const edited = indexPageTextObjects(afterDoc, afterDoc.getPage(0)).runs.find((run) => run.text === "Edited Top");
    expect(edited).toBeTruthy();
    expect(edited!.baselineStart.x).toBeCloseTo(upper.baselineStart.x, 1);
    expect(edited!.baselineStart.y).toBeCloseTo(upper.baselineStart.y, 1);
  });

  it("isolates appended text from an unbalanced page-level CTM when editing and dragging clipped text", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([400, 200]);
    page.node.Resources()!.set(PDFName.of("Font"), doc.context.obj({ F1: font.ref }) as any);
    const content = `2 0 0 2 0 0 cm\nq 20 40 50 20 re W n\nBT /F1 12 Tf 1 0 0 1 20 40 Tm ${hexOf("Scaled")} Tj ET\nQ`;
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(new TextEncoder().encode(content))));
    const bytes = await doc.save();

    const loaded = await loadPdf(bytes);
    const run = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    expect(run.text).toBe("Scaled");
    expect(run.clipped).toBe(true);
    expect(run.baselineStart).toEqual({ x: 40, y: 80 });
    const vb = { x0: run.bounds.x0, y0: 200 - run.bounds.y1, x1: run.bounds.x1, y1: 200 - run.bounds.y0 };
    const out = await applyTextEdits(bytes, [{
      pageNumber: 0,
      runIds: [run.id],
      bounds: { x0: vb.x0 + 15, y0: vb.y0 + 10, x1: vb.x1 + 15, y1: vb.y1 + 10 },
      sourceBounds: vb,
      offsetX: 15,
      offsetY: 10,
      anchorX: vb.x0 + 15,
      baselineY: vb.y1 + 10,
      originalText: run.text,
      newText: "Scaled!",
      fontKey: "sans",
      fontSize: run.visualFontSize,
      color: run.color,
      coverColor: { r: 1, g: 1, b: 1 },
      autoShrink: false,
      wrap: false,
      align: "left",
      viewportTransform: vtFor(200),
      pageViewWidth: 400,
      pageViewHeight: 200,
      pageRotation: 0,
    }], { sans });

    expect(out.results[0].mode).toBe("object");
    const afterDoc = await loadPdf(out.bytes);
    const edited = indexPageTextObjects(afterDoc, afterDoc.getPage(0)).runs.find((r) => r.text === "Scaled!");
    expect(edited).toBeTruthy();
    expect(edited!.baselineStart.x).toBeCloseTo(run.baselineStart.x + 15, 1);
    expect(edited!.baselineStart.y).toBeCloseTo(run.baselineStart.y - 10, 1);
    expect(edited!.ctm).toEqual([1, 0, 0, 1, 0, 0]);
    expect((await pdfText(out.bytes))[0]).toContain("Scaled!");
    expect(await countDarkPixels(out.bytes, {
      x0: vb.x0 + 10,
      y0: vb.y0 + 5,
      x1: vb.x1 + 35,
      y1: vb.y1 + 25,
    })).toBeGreaterThan(100);
  });

  it("falls back when an embedded font maps a character to a blank glyph", async () => {
    const serif = loadCjkFont("NotoSerifSC-Regular.ttf");
    const broken = blankGlyph(buildTtfSubset(serif, "AB龘"), "龘");
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const font = await doc.embedFont(broken, { subset: false });
    const page = doc.addPage([400, 200]);
    page.drawText("AB", { x: 40, y: 100, size: 18, font });
    const bytes = await doc.save();

    const loaded = await loadPdf(bytes);
    const run = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    const embedded = run.codec.embeddedFont!;
    expect((fontkit.create(embedded.bytes) as any).glyphForCodePoint("龘".codePointAt(0)!).path.commands).toHaveLength(0);
    const vb = { x0: run.bounds.x0, y0: 200 - run.bounds.y1, x1: run.bounds.x1, y1: 200 - run.bounds.y0 };
    const out = await applyTextEdits(bytes, [{
      pageNumber: 0,
      runIds: [run.id],
      bounds: { ...vb, x0: vb.x0 + 12, x1: vb.x1 + 12 },
      sourceBounds: vb,
      offsetX: 12,
      anchorX: vb.x0 + 12,
      baselineY: vb.y1,
      originalText: "AB",
      newText: "AB龘",
      fontKey: "sans",
      useOriginalFont: true,
      embeddedFontId: embedded.id,
      fontSize: 18,
      color: run.color,
      coverColor: { r: 1, g: 1, b: 1 },
      autoShrink: false,
      wrap: false,
      align: "left",
      viewportTransform: vtFor(200),
      pageViewWidth: 400,
      pageViewHeight: 200,
      pageRotation: 0,
    }], { sans }, { [embedded.id]: embedded.bytes });

    expect(out.results[0].fontName).toBe("NotoSansSC-Regular");
    expect((await pdfText(out.bytes))[0]).toContain("AB龘");
    expect(await countDarkPixels(out.bytes, { x0: 45, y0: 75, x1: 100, y1: 110 })).toBeGreaterThan(50);
  });

  it("normalizes compatibility ideographs without dropping them or changing full-width punctuation", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([400, 200]);
    page.drawText("AB", { x: 40, y: 100, size: 18, font });
    const bytes = await doc.save();
    const loaded = await loadPdf(bytes);
    const run = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    const vb = { x0: run.bounds.x0, y0: 200 - run.bounds.y1, x1: run.bounds.x1, y1: 200 - run.bounds.y0 };
    const out = await applyTextEdits(bytes, [{
      pageNumber: 0,
      runIds: [run.id],
      bounds: { ...vb, x0: vb.x0 + 12, x1: vb.x1 + 12 },
      sourceBounds: vb,
      offsetX: 12,
      anchorX: vb.x0 + 12,
      baselineY: vb.y1,
      originalText: "AB",
      newText: "AB⼦（测）",
      fontKey: "sans",
      useOriginalFont: false,
      fontSize: 18,
      color: run.color,
      coverColor: { r: 1, g: 1, b: 1 },
      autoShrink: false,
      wrap: false,
      align: "left",
      viewportTransform: vtFor(200),
      pageViewWidth: 400,
      pageViewHeight: 200,
      pageRotation: 0,
    }], { sans });

    expect(out.results[0].uncoveredChars).toBeUndefined();
    const text = (await pdfText(out.bytes))[0];
    expect(text).toContain("AB子（测）");
    expect(text).not.toContain("⼦");
    expect(await countDarkPixels(out.bytes, { x0: 45, y0: 70, x1: 130, y1: 110 })).toBeGreaterThan(100);
  });

  it("uses the forward viewport transform when a cropped page has a non-zero origin", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([400, 300]);
    page.drawText("Offset", { x: 58.5, y: 158.5, size: 16, font });
    const mediaBox = doc.context.obj([8.5, 8.5, 408.5, 308.5]);
    page.node.set(PDFName.of("MediaBox"), mediaBox as any);
    page.node.set(PDFName.of("CropBox"), mediaBox as any);
    const bytes = await doc.save();

    const loaded = await loadPdf(bytes);
    const run = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    const crop = loaded.getPage(0).getCropBox();
    const transform: [number, number, number, number, number, number] = [1, 0, 0, -1, -crop.x, crop.y + crop.height];
    const bounds = {
      x0: run.bounds.x0 - crop.x,
      y0: crop.y + crop.height - run.bounds.y1,
      x1: run.bounds.x1 - crop.x,
      y1: crop.y + crop.height - run.bounds.y0,
    };
    const baseline = { x: run.baselineStart.x - crop.x, y: crop.y + crop.height - run.baselineStart.y };
    const out = await applyTextEdits(bytes, [{
      pageNumber: 0,
      runIds: [run.id],
      bounds: { x0: bounds.x0 + 12, y0: bounds.y0 - 8, x1: bounds.x1 + 12, y1: bounds.y1 - 8 },
      sourceBounds: bounds,
      offsetX: 12,
      offsetY: -8,
      anchorX: baseline.x + 12,
      baselineY: baseline.y - 8,
      originalText: run.text,
      newText: "Offset!",
      fontKey: "sans",
      fontSize: run.visualFontSize,
      color: run.color,
      coverColor: { r: 1, g: 1, b: 1 },
      autoShrink: false,
      wrap: false,
      align: "left",
      viewportTransform: transform,
      pageViewWidth: crop.width,
      pageViewHeight: crop.height,
      pageRotation: 0,
    }], { sans });

    const afterDoc = await loadPdf(out.bytes);
    const edited = indexPageTextObjects(afterDoc, afterDoc.getPage(0)).runs.find((r) => r.text === "Offset!");
    expect(edited).toBeTruthy();
    expect(edited!.baselineStart.x).toBeCloseTo(run.baselineStart.x + 12, 3);
    expect(edited!.baselineStart.y).toBeCloseTo(run.baselineStart.y + 8, 3);
  });

  it("keeps Form text intact through font failures and only removes it after a visible replacement exists", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const inner = doc.context.flateStream(new TextEncoder().encode(`BT /FInner 16 Tf 1 0 0 1 0 0 Tm ${hexOf("Shared Line")} Tj ET`));
    inner.dict.set(PDFName.of("Type"), PDFName.of("XObject"));
    inner.dict.set(PDFName.of("Subtype"), PDFName.of("Form"));
    inner.dict.set(PDFName.of("BBox"), doc.context.obj([0, 0, 200, 24]) as any);
    inner.dict.set(PDFName.of("Resources"), doc.context.obj({ Font: { FInner: font.ref } }) as any);
    const formRef = doc.context.register(inner);
    const page = doc.addPage([400, 320]);
    page.node.set(PDFName.of("Resources"), doc.context.obj({ XObject: { Fm1: formRef } }) as any);
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(new TextEncoder().encode("q 1 0 0 1 40 210 cm /Fm1 Do Q\nq 1 0 0 1 40 110 cm /Fm1 Do Q"))));
    const bytes = await doc.save();
    const loaded = await loadPdf(bytes);
    const run = indexPageTextObjects(loaded, loaded.getPage(0)).runs[0];
    const vb = { x0: run.bounds.x0, y0: 320 - run.bounds.y1, x1: run.bounds.x1, y1: 320 - run.bounds.y0 };
    const spec: TextEditSpec = {
      pageNumber: 0,
      runIds: [run.id],
      bounds: vb,
      anchorX: 40,
      baselineY: 110,
      originalText: "Shared Line",
      newText: "Edited Top龘",
      fontKey: "sans",
      useOriginalFont: true,
      embeddedFontId: "broken-original",
      fontSize: 16,
      color: { r: 0, g: 0, b: 0 },
      coverColor: { r: 1, g: 1, b: 1 },
      autoShrink: false,
      wrap: false,
      align: "left",
      viewportTransform: vtFor(320),
      pageViewWidth: 400,
      pageViewHeight: 320,
      pageRotation: 0,
    };
    const originalFonts = { "broken-original": new Uint8Array([0, 1, 2, 3, 4]) };
    const out = await applyTextEdits(bytes, [spec], { sans }, originalFonts);
    expect(out.results[0].mode).toBe("object");
    expect((await pdfText(out.bytes))[0]).toContain("Edited Top龘");
    expect(await countDarkPixels(out.bytes, vb)).toBeGreaterThan(100);

    const failed = await applyTextEdits(bytes, [spec], {}, originalFonts, [], {
      loadFontBytes: async () => { throw new Error("font load failed"); },
    });
    expect(failed.results[0].mode).toBe("failed");
    const preserved = (await pdfText(failed.bytes))[0];
    expect(preserved.split("Shared Line").length - 1).toBe(2);
    expect(preserved).not.toContain("Edited Top");
  });

  it("skips inline images safely and still edits text operators on the same page", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([300, 200]);
    page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: { F1: font.ref } }) as any);
    const header = new TextEncoder().encode(`q 2 0 0 2 200 150 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID `);
    const payload = Uint8Array.from([0x12, 0x34, 0x56, 0x20, 0x45, 0x49, 0x0a]); // bytes + space + EI\n
    const tail = new TextEncoder().encode(`Q\nBT /F1 16 Tf 1 0 0 1 40 80 Tm ${hexOf("Inline Adjacent")} Tj ET\n`);
    const full = new Uint8Array(header.length + payload.length + tail.length);
    full.set(header, 0);
    full.set(payload, header.length);
    full.set(tail, header.length + payload.length);
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(full)));
    const bytes = await doc.save();

    const vb = { x0: 40, y0: 200 - 80 - 14, x1: 40 + 95, y1: 200 - 80 + 4 };
    const out = await applyTextEdits(bytes, [{
      pageNumber: 0,
      bounds: vb,
      anchorX: 40,
      baselineY: 80,
      originalText: "Inline Adjacent",
      newText: "Worked",
      fontKey: "sans",
      fontSize: 16,
      color: { r: 0, g: 0, b: 0 },
      coverColor: { r: 1, g: 1, b: 1 },
      autoShrink: false,
      wrap: false,
      align: "left",
      viewportTransform: vtFor(200),
      pageViewWidth: 300,
      pageViewHeight: 200,
      pageRotation: 0,
    }], { sans });
    expect(out.results[0].mode).toBe("object");
    expect((await pdfText(out.bytes))[0]).toContain("Worked");
  });

  it("keeps an overlapping preceding field when inspecting style boundaries", async () => {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const font = await doc.embedFont(sans, { subset: true });
    const page = doc.addPage([300, 200]);
    page.drawText("名", { x: 50, y: 100, size: 9, font, color: rgb(0.5, 0, 0) });
    page.drawText("王裕灿（个人）", { x: 56, y: 100, size: 9, font, color: rgb(0, 0, 0) });
    const bytes = await doc.save();
    const loaded = await loadPdf(bytes);
    const runs = indexPageTextObjects(loaded, loaded.getPage(0)).runs;
    const bounds = {
      x0: Math.min(...runs.map((r) => r.bounds.x0)),
      y0: 200 - Math.max(...runs.map((r) => r.bounds.y1)),
      x1: Math.max(...runs.map((r) => r.bounds.x1)),
      y1: 200 - Math.min(...runs.map((r) => r.bounds.y0)),
    };
    const inspected = await inspectTextRunStyles(bytes, [{ pageNumber: 0, bounds, viewportTransform: vtFor(200) }]);
    expect(inspected.runDetails[0].map((run) => run.text)).toEqual(["名", "王裕灿（个人）"]);
    expect(inspected.runDetails[0].map((run) => run.color)).toEqual([{ r: 0.5, g: 0, b: 0 }, { r: 0, g: 0, b: 0 }]);
  });

  it("applies explicit color changes while restoring the surrounding fill colour", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([300, 200]);
    page.drawText("Black Line", { x: 40, y: 100, size: 16, font, color: rgb(0, 0, 0) });
    const bytes = await doc.save();
    const vb = { x0: 40, y0: 80, x1: 130, y1: 106 };
    const out = await applyTextEdits(bytes, [{
      pageNumber: 0,
      bounds: vb,
      anchorX: 40,
      baselineY: 100,
      originalText: "Black Line",
      newText: "Red Line",
      fontKey: "sans",
      fontSize: 16,
      color: { r: 0.85, g: 0.05, b: 0.05 },
      coverColor: { r: 1, g: 1, b: 1 },
      autoShrink: false,
      wrap: false,
      align: "left",
      viewportTransform: vtFor(200),
      pageViewWidth: 300,
      pageViewHeight: 200,
      pageRotation: 0,
    }], { sans });
    expect(out.results[0].mode).toBe("object");
    const afterDoc = await PDFDocument.load(out.bytes);
    const c = afterDoc.getPage(0).node.lookup(PDFName.of("Contents")) as any;
    const raw = Buffer.from(decodePDFRawStream(c).decode()).toString("latin1");
    expect(raw).toContain("0.85 0.05 0.05 rg");
    const lib = await PDFiumLibrary.init();
    const pd = await lib.loadDocument(out.bytes);
    const img = await pd.getPage(0).render({ scale: 1 });
    let redPixels = 0;
    for (let i = 0; i < img.data.length; i += 4) {
      if (img.data[i] > 160 && img.data[i + 1] < 80 && img.data[i + 2] < 80) redPixels++;
    }
    expect(redPixels).toBeGreaterThan(50);
  });
});

describe("Type0 CFF subset sequence fonts (like report-zh.pdf)", () => {
  it("indexes 2-byte CID codes via ToUnicode and rewrites operator in place without changing font dict", async () => {
    const bytes = new Uint8Array(readFileSync(new URL("../fixtures/report-zh.pdf", import.meta.url)));
    const loaded = await loadPdf(bytes);
    const page = loaded.getPage(0);
    const index = indexPageTextObjects(loaded, page);
    const r = index.runs.find((x) => x.text.includes("本季度各区域"))!;
    expect(r).toBeTruthy();
    expect(r.codec.kind).toBe("type0");
    expect(r.bytes.length).toBe(r.codes.length * 2);

    const fontDicts = page.node.Resources()!.lookup(PDFName.of("Font")) as PDFDict;
    const countBefore = fontDicts.keys().length;
    const H = 841.89;
    const vb = { x0: r.bounds.x0, y0: H - r.bounds.y1, x1: r.bounds.x1, y1: H - r.bounds.y0 };
    const out = await applyTextEdits(bytes, [{
      pageNumber: 0,
      runIds: [r.id],
      bounds: vb,
      anchorX: vb.x0,
      baselineY: vb.y1,
      originalText: r.text,
      newText: r.text, // unchanged text -> codec round-trip
      fontKey: "sans",
      fontSize: r.visualFontSize,
      color: r.color,
      coverColor: { r: 1, g: 1, b: 1 },
      autoShrink: false,
      wrap: false,
      align: "left",
      viewportTransform: vtFor(H),
      pageViewWidth: 595.28,
      pageViewHeight: H,
      pageRotation: 0,
    }], { sans });
    expect(out.results[0].mode).toBe("object");
    expect(out.results[0].fontSource).toBe("embedded");
    const after = await PDFDocument.load(out.bytes);
    const afterFonts = after.getPage(0).node.Resources()!.lookup(PDFName.of("Font")) as PDFDict;
    expect(afterFonts.keys().length).toBe(countBefore);
    expect((await pdfText(out.bytes))[0]).toContain(r.text);
  });
});

describe("font codec", () => {
  it("parses ToUnicode bfchar/bfrange and W width arrays for Type0 fonts", async () => {
    const doc = await PDFDocument.create();
    const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
2 beginbfchar
<0001> <4E2D>
<0002> <6587>
endbfchar
1 beginbfrange
<0003> <0004> [<5B57> <4F53>]
endbfrange
endcmap
CMapName currentdict /CMap defineresource pop
end
end`;
    const tuStream = doc.context.flateStream(new TextEncoder().encode(cmap));
    const fontDict = doc.context.obj({
      Type: PDFName.of("Font"),
      Subtype: PDFName.of("Type0"),
      BaseFont: PDFName.of("ABCDEF+TestCJK"),
      Encoding: PDFName.of("Identity-H"),
      ToUnicode: tuStream,
    }) as PDFDict;
    // Ensure DescendantFonts inner dict is PDFDict for lookupMaybe.
    const descDict = doc.context.obj({
      Type: PDFName.of("Font"),
      Subtype: PDFName.of("CIDFontType2"),
      DW: PDFNumber.of(1000),
      W: doc.context.obj([1, [500, 600], 3, 4, 800]),
    });
    fontDict.set(PDFName.of("DescendantFonts"), doc.context.obj([descDict]));
    const codec = getFontCodec(doc, fontDict);
    expect(codec.encode("中文")).toEqual({ bytes: new Uint8Array([0, 1, 0, 2]), encodedCount: 2, missing: [] });
    expect(codec.encode("字体")).toEqual({ bytes: new Uint8Array([0, 3, 0, 4]), encodedCount: 2, missing: [] });
    expect(codec.decodeBytes(new Uint8Array([0, 3, 0, 4]))).toBe("字体");
    expect(codec.widthOfCode(1)).toBe(500);
    expect(codec.widthOfCode(2)).toBe(600);
    expect(codec.widthOfCode(4)).toBe(800);
    expect(codec.widthOfCode(99)).toBe(1000);
  });

  it("encodes simple fonts with Encoding Differences glyph names", async () => {
    const doc = await PDFDocument.create();
    const fontDict = doc.context.obj({
      Type: PDFName.of("Font"),
      Subtype: PDFName.of("Type1"),
      BaseFont: PDFName.of("CustomSans"),
      FirstChar: PDFNumber.of(32),
      Widths: doc.context.obj(Array.from({ length: 95 }, (_, i) => 400 + i)),
      Encoding: {
        BaseEncoding: PDFName.of("WinAnsiEncoding"),
        Differences: [65, PDFName.of("endash"), PDFName.of("emdash")],
      },
    }) as PDFDict;
    const codec = getFontCodec(doc, fontDict);
    expect(codec.encode("C").bytes[0]).toBe(67); // unmodified WinAnsi code 67 still maps to C
    const enc = codec.encode("–—");
    expect(Array.from(enc.bytes)).toEqual([65, 66]);
    expect(codec.widthOfCode(65)).toBe(400 + (65 - 32));
  });
});
