import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, rgb, degrees } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { applyTextEdits, type TextEditSpec } from "../../src/engine/textEdit";
import { ocrLinesToPageItems } from "../../src/engine/ocrLayout";
import { buildLineSegments } from "../../src/engine/textLayout";
import { removeTextInRegions } from "../../src/engine/contentStream";
import { loadPdf } from "../../src/engine/pdfOps";
import { addWatermark } from "../../src/engine/watermark";
import { addPageNumbers } from "../../src/engine/pageNumbers";
import { inspectForm, applyFillAndSign } from "../../src/engine/forms";
import {
  getPageGeometry,
  userToView,
  viewToUser,
  userToViewport,
  viewportToUser,
} from "../../src/engine/pageGeometry";
import { compressLossless } from "../../src/engine/compress";
import { makeTextPdf, pdfText, loadCjkFont, getPdfium } from "./helpers";
import { formatUnicodeChars } from "../../src/lib/format";

const font = loadCjkFont();

async function makeEditFixture(): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const doc = await PDFDocument.create();
  const helvetica = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 300]);
  page.drawText("Alpha One", { x: 40, y: 150, size: 20, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText("Beta Two", { x: 40, y: 100, size: 20, font: helvetica, color: rgb(0, 0, 0) });
  return { bytes: await doc.save(), width: 400, height: 300 };
}

function makeEdit(overrides: Partial<TextEditSpec>): TextEditSpec {
  return {
    pageNumber: 0,
    bounds: { x0: 40, y0: 133, x1: 130, y1: 156 },
    anchorX: 40,
    baselineY: 150,
    originalText: "Alpha One",
    newText: "Gamma 9",
    fontKey: "sans",
    fontSize: 20,
    color: { r: 0, g: 0, b: 0 },
    coverColor: { r: 1, g: 1, b: 1 },
    autoShrink: true,
    wrap: false,
    align: "left",
    viewportTransform: [1, 0, 0, -1, 0, 300],
    pageViewWidth: 400,
    pageViewHeight: 300,
    pageRotation: 0,
    ...overrides,
  };
}

describe("OCR layout editing", () => {
  it("maps OCR pixel boxes to exact editable PDF line bounds", () => {
    const items = ocrLinesToPageItems([
      { text: "Recognized line", confidence: 96, bbox: { x0: 100, y0: 50, x1: 300, y1: 100 } },
    ], 400, 200, 200, 100);
    const page = {
      pageNumber: 0,
      width: 200,
      height: 100,
      rotation: 0,
      items,
      styles: { OCR: { fontFamily: "sans-serif" } },
      viewportTransform: [1, 0, 0, -1, 0, 100] as [number, number, number, number, number, number],
    };
    const [segment] = buildLineSegments(page);
    expect(segment.text).toBe("Recognized line");
    expect(segment.x0).toBe(50);
    expect(segment.x1).toBe(150);
    expect(segment.yTop).toBe(25);
    expect(segment.yBottom).toBe(50);
  });
});

describe("content stream text editing", () => {
  it("formats uncovered invisible and astral characters with unambiguous Unicode code points", () => {
    expect(formatUnicodeChars(["\u200d", "\u200d", "𠮷"])).toBe("不可见字符（U+200D）、𠮷（U+20BB7）");
  });

  it("removes the original text operator and writes new text", async () => {
    const { bytes } = await makeEditFixture();
    const result = await applyTextEdits(bytes, [makeEdit({})], { sans: font });
    expect(result.results[0].mode).toBe("object");
    expect(result.removedOps).toBe(1);
    const reloaded = await PDFDocument.load(result.bytes);
    expect(reloaded.getPageCount()).toBe(1);
    const texts = await pdfText(result.bytes);
    expect(texts[0]).toContain("Gamma 9");
    expect(texts[0]).toContain("Beta Two");
    expect(texts[0]).not.toContain("Alpha One");
  });

  it("can replace with Chinese text using the bundled font", async () => {
    const { bytes } = await makeEditFixture();
    const result = await applyTextEdits(
      bytes,
      [makeEdit({ newText: "你好，墨方 PDF", fontKey: "sans" })],
      { sans: font },
    );
    expect(result.results[0].mode).toBe("object");
    const texts = await pdfText(result.bytes);
    expect(texts[0]).toContain("你好，墨方 PDF");
    expect(texts[0]).not.toContain("Alpha One");
  });

  it("renders bundled CJK glyphs as visible pixels, not only extractable text", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([400, 300]);
    const bytes = await doc.save();
    const result = await applyTextEdits(bytes, [makeEdit({
      mode: "insert",
      originalText: "",
      newText: "发票号码",
      standardFont: undefined,
      embeddedFontId: undefined,
    })], { sans: font });
    const pdfium = await getPdfium();
    const output = await pdfium.loadDocument(result.bytes);
    const page = output.getPage(0);
    try {
      const rendered = await page.render({ scale: 1 });
      let darkPixels = 0;
      for (let i = 0; i < rendered.data.length; i += 4) {
        if (rendered.data[i] < 100 && rendered.data[i + 1] < 100 && rendered.data[i + 2] < 100) darkPixels++;
      }
      expect(darkPixels).toBeGreaterThan(100);
    } finally {
      page.close();
      output.destroy();
    }
  });

  it("reuses the original standard font and falls back only for uncovered glyphs", async () => {
    const { bytes } = await makeEditFixture();
    const latin = await applyTextEdits(
      bytes,
      [makeEdit({ newText: "Gamma — 9", standardFont: StandardFonts.Helvetica })],
      { sans: font },
    );
    expect(latin.results[0].fontName).toBe(StandardFonts.Helvetica);
    expect((await pdfText(latin.bytes))[0]).toContain("Gamma — 9");

    const cjk = await applyTextEdits(
      bytes,
      [makeEdit({ newText: "新编号 9", standardFont: StandardFonts.Helvetica })],
      { sans: font },
    );
    expect(cjk.results[0].fontName).not.toBe(StandardFonts.Helvetica);
    expect((await pdfText(cjk.bytes))[0]).toContain("新编号 9");
  });

  it("tries another available bundled font when the preferred family lacks a glyph", async () => {
    const { bytes } = await makeEditFixture();
    const result = await applyTextEdits(
      bytes,
      [makeEdit({ newText: "编号①", fontKey: "fangsong" })],
      { fangsong: loadCjkFont("ZhuqueFangSong-Regular.ttf"), sans: font },
    );
    expect(result.results[0].mode).toBe("object");
    expect(result.results[0].fontName).toContain("NotoSans");
    expect(result.results[0].uncoveredChars).toBeUndefined();
    expect((await pdfText(result.bytes))[0]).toContain("编号①");
  });

  it("inserts new text without removing underlying or neighboring content", async () => {
    const { bytes } = await makeEditFixture();
    const inserted = makeEdit({
      mode: "insert",
      originalText: "",
      newText: "Inserted Note",
      standardFont: StandardFonts.Helvetica,
      bounds: { x0: 40, y0: 35, x1: 180, y1: 58 },
      anchorX: 40,
      baselineY: 55,
    });
    const result = await applyTextEdits(bytes, [makeEdit({}), inserted], { sans: font });
    expect(result.results.map((r) => r.mode)).toEqual(["object", "insert"]);
    expect(result.results[1].fontName).toBe(StandardFonts.Helvetica);
    expect(result.removedOps).toBe(1);
    const text = (await pdfText(result.bytes))[0];
    expect(text).toContain("Gamma 9");
    expect(text).toContain("Inserted Note");
    expect(text).toContain("Beta Two");
    expect(text).not.toContain("Alpha One");
  });

  it("embeds an inserted image without removing page text", async () => {
    const { bytes } = await makeEditFixture();
    const imageBytes = new Uint8Array(readFileSync(new URL("../fixtures/scan-en.png", import.meta.url)));
    const result = await applyTextEdits(bytes, [], {}, {}, [{
      pageNumber: 0,
      bounds: { x0: 180, y0: 30, x1: 300, y1: 150 },
      imageBytes,
      imageMime: "image/png",
      name: "scan-en.png",
    }]);
    expect(result.imageCount).toBe(1);
    expect(result.results).toEqual([]);
    const doc = await PDFDocument.load(result.bytes);
    const embeddedImages = doc.context.enumerateIndirectObjects().filter(([, object]) =>
      object instanceof PDFRawStream && object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")
    );
    expect(embeddedImages).toHaveLength(1);
    const text = (await pdfText(result.bytes))[0];
    expect(text).toContain("Alpha One");
    expect(text).toContain("Beta Two");
  });

  it("covers an OCR-scanned line instead of removing nonexistent text operators", async () => {
    const { bytes } = await makeEditFixture();
    const result = await applyTextEdits(bytes, [makeEdit({
      forceCover: true,
      newText: "Corrected scan",
      standardFont: StandardFonts.Helvetica,
    })], { sans: font });
    expect(result.results[0].mode).toBe("cover");
    expect(result.removedOps).toBe(0);
    const text = (await pdfText(result.bytes))[0];
    expect(text).toContain("Corrected scan");
    expect(text).toContain("Beta Two");
  });

  it("shrink-to-fit keeps long replacement on one line", async () => {
    const { bytes } = await makeEditFixture();
    const result = await applyTextEdits(
      bytes,
      [makeEdit({ newText: "A much longer replacement line that needs to fit", autoShrink: true })],
      { sans: font },
    );
    expect(result.results[0].mode).toBe("object");
    expect(result.results[0].fontSize).toBeLessThan(20);
    expect(result.results[0].lines).toHaveLength(1);
  });

  it("keeps original font size when a replacement grows longer", async () => {
    const { bytes } = await makeEditFixture();
    const result = await applyTextEdits(
      bytes,
      [makeEdit({ newText: "Alpha One Extended", autoShrink: false })],
      { sans: font },
    );
    expect(result.results[0].mode).toBe("object");
    expect(result.results[0].fontSize).toBe(20);
    expect(result.results[0].lines).toHaveLength(1);
    const texts = await pdfText(result.bytes);
    expect(texts[0]).toContain("Alpha One Extended");
  });

  it("wraps long replacement when requested", async () => {
    const { bytes } = await makeEditFixture();
    const result = await applyTextEdits(
      bytes,
      [makeEdit({ newText: "This is a long sentence that should be wrapped into several lines because it does not fit.", wrap: true, autoShrink: false })],
      { sans: font },
    );
    expect(result.results[0].lines.length).toBeGreaterThan(1);
    const texts = await pdfText(result.bytes);
    expect(texts[0]).toContain("wrapped");
  });

  it("falls back to a cover rectangle when no operator matches", async () => {
    const { bytes } = await makeEditFixture();
    const edit = makeEdit({
      bounds: { x0: 200, y0: 220, x1: 320, y1: 250 },
      anchorX: 200,
      baselineY: 240,
      originalText: "",
      newText: "Covered",
    });
    const result = await applyTextEdits(bytes, [edit], { sans: font });
    expect(result.results[0].mode).toBe("cover");
    expect(result.removedOps).toBe(0);
    const texts = await pdfText(result.bytes);
    expect(texts[0]).toContain("Covered");
    expect(texts[0]).toContain("Beta Two");
  });
});

describe("watermark & page numbers", () => {
  it("adds Latin and Chinese watermarks to all pages", async () => {
    const src = await makeTextPdf(["Page one", "Page two"]);
    const result = await addWatermark(src, {
      type: "text",
      text: "机密 CONFIDENTIAL",
      fontBytes: font,
      layout: "tile",
      opacity: 0.2,
      rotation: 30,
    });
    expect(result.pages).toBe(2);
    const texts = await pdfText(result.bytes);
    expect(texts[0]).toContain("CONFIDENTIAL");
    expect(texts[1]).toContain("机密");
  });

  it("adds page numbers with format, start and skipFirst", async () => {
    const src = await makeTextPdf(["A", "B", "C"]);
    const result = await addPageNumbers(src, {
      format: "第 {n} / {total} 页",
      fontBytes: font,
      startNumber: 1,
      skipFirst: true,
      position: "bottom-center",
    });
    expect(result.pages).toBe(2);
    const texts = await pdfText(result.bytes);
    expect(texts[0]).not.toContain("第 1");
    expect(texts[1]).toContain("第 1 / 3");
    expect(texts[2]).toContain("第 2 / 3");
  });

  it("handles rotated pages without throwing", async () => {
    const src = await makeTextPdf(["Rotated"]);
    const doc = await PDFDocument.load(src);
    doc.getPage(0).setRotation(degrees(90));
    const rotated = await doc.save();
    const numbered = await addPageNumbers(rotated, { format: "{n}", position: "bottom-right" });
    const marked = await addWatermark(numbered.bytes, {
      type: "text",
      text: "WM",
      layout: "center",
    });
    const texts = await pdfText(marked.bytes);
    expect(texts[0]).toContain("WM");
  });
});

describe("page geometry", () => {
  it("round-trips user <-> view and viewport coordinates for all rotations", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 200]);
    for (const angle of [0, 90, 180, 270]) {
      page.setRotation(degrees(angle));
      const g = getPageGeometry(page);
      expect(g.rotation).toBe(angle);
      if (angle === 90 || angle === 270) {
        expect([g.viewWidth, g.viewHeight]).toEqual([200, 300]);
      } else {
        expect([g.viewWidth, g.viewHeight]).toEqual([300, 200]);
      }
      const view = userToView(g, 37, 91);
      const back = viewToUser(g, view.vx, view.vy);
      expect(back.x).toBeCloseTo(37, 6);
      expect(back.y).toBeCloseTo(91, 6);
      const vp = userToViewport(g, 37, 91);
      const ub = viewportToUser(g, vp.x, vp.y);
      expect(ub.x).toBeCloseTo(37, 6);
      expect(ub.y).toBeCloseTo(91, 6);
    }
  });
});

describe("forms", () => {
  async function makeFormPdf(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 300]);
    const form = doc.getForm();
    const name = form.createTextField("name");
    name.addToPage(page, { x: 40, y: 220, width: 200, height: 28 });
    const agree = form.createCheckBox("agree");
    agree.addToPage(page, { x: 40, y: 170, width: 18, height: 18 });
    const color = form.createDropdown("color");
    color.addOptions(["red", "blue"]);
    color.addToPage(page, { x: 40, y: 120, width: 120, height: 24 });
    return doc.save();
  }

  it("inspects fields with page geometry", async () => {
    const bytes = await makeFormPdf();
    const info = await inspectForm(bytes);
    expect(info.hasForm).toBe(true);
    expect(info.fields.map((f) => f.name).sort()).toEqual(["agree", "color", "name"]);
    const name = info.fields.find((f) => f.name === "name")!;
    expect(name.type).toBe("text");
    expect(Math.abs(name.rect.x0 - 40)).toBeLessThan(2);
    expect(info.pages[0].width).toBe(400);
  });

  it("fills fields (including CJK) and flattens", async () => {
    const bytes = await makeFormPdf();
    const result = await applyFillAndSign(bytes, {
      fieldValues: { name: "张三 Zhang", agree: true, color: "blue" },
      flatten: false,
      fontBytes: { sans: font },
    });
    expect(result.filled).toBe(3);
    const doc = await PDFDocument.load(result.bytes);
    const form = doc.getForm();
    expect(form.getTextField("name").getText()).toBe("张三 Zhang");
    expect(form.getCheckBox("agree").isChecked()).toBe(true);
    expect(form.getDropdown("color").getSelected()).toEqual(["blue"]);

    const flat = await applyFillAndSign(bytes, {
      fieldValues: { name: "张三", agree: true },
      flatten: true,
      fontBytes: { sans: font },
    });
    const flatDoc = await PDFDocument.load(flat.bytes);
    expect(flatDoc.getForm().getFields()).toHaveLength(0);
  });

  it("stamps signature and text items", async () => {
    const bytes = await makeFormPdf();
    const png = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const result = await applyFillAndSign(bytes, {
      stamps: [
        {
          id: "sig",
          pageIndex: 0,
          type: "signature",
          rect: { x0: 250, y0: 200, x1: 330, y1: 240 },
          imageBytes: png,
          imageMime: "image/png",
        },
        {
          id: "date",
          pageIndex: 0,
          type: "text",
          rect: { x0: 250, y0: 160, x1: 350, y1: 180 },
          text: "2026-12-30 墨方",
          fontKey: "sans",
        },
      ],
      fontBytes: { sans: font },
    });
    expect(result.stamped).toBe(2);
    const doc = await PDFDocument.load(result.bytes);
    expect(doc.getPageCount()).toBe(1);
    const texts = await pdfText(result.bytes);
    expect(texts[0]).toContain("2026-12-30");
  });
});

describe("lossless compression", () => {
  it("re-saves and optionally strips metadata", async () => {
    const src = await makeTextPdf(["Compress me"]);
    const result = await compressLossless(src, { stripMetadata: true });
    const doc = await PDFDocument.load(result.bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBeFalsy();
    expect(result.notes.join(" ")).toContain("元数据");
  });
});
describe("original font detection", () => {
  it("detects bold/serif/italic font metadata in a dry run without touching the page", async () => {
    const doc = await PDFDocument.create();
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const italic = await doc.embedFont(StandardFonts.TimesRomanItalic);
    doc.registerFontkit(fontkit);
    const cjkBold = await doc.embedFont(loadCjkFont("NotoSansSC-Bold.ttf"), { subset: true });
    const page = doc.addPage([400, 320]);
    page.drawText("Bold Line", { x: 40, y: 240, size: 20, font: bold });
    page.drawText("Italic Line", { x: 40, y: 180, size: 20, font: italic });
    page.drawText("中文加粗", { x: 40, y: 120, size: 20, font: cjkBold });
    const bytes = await doc.save();

    const loaded = await loadPdf(bytes);
    const p = loaded.getPage(0);
    const targets = [
      { x0: 38, y0: 232, x1: 200, y1: 262 },
      { x0: 38, y0: 172, x1: 200, y1: 202 },
      { x0: 38, y0: 112, x1: 200, y1: 142 },
    ];
    const report = removeTextInRegions(loaded, p, targets, { dryRun: true });
    expect(report.supported).toBe(true);
    expect(report.styles?.[0]).toMatchObject({ serif: false, bold: true });
    expect(report.styles?.[0]?.baseFont).toContain("Helvetica-Bold");
    expect(report.styles?.[0]?.standardFont).toBe(StandardFonts.HelveticaBold);
    expect(report.styles?.[1]).toMatchObject({ serif: true, italic: true, standardFont: StandardFonts.TimesRomanItalic });
    expect(report.styles?.[2]).toMatchObject({ serif: false, bold: true });
    expect(report.removed).toEqual([false, false, false]);
    // dry run must not modify the document text
    const texts = await pdfText(await loaded.save());
    expect(texts[0]).toContain("Bold Line");
    expect(texts[0]).toContain("中文加粗");
  });

  it("reuses a complete embedded TrueType font and rejects uncovered glyphs", async () => {
    const ttf = readFileSync(new URL("../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url));
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const liberation = await doc.embedFont(ttf, { subset: false });
    const page = doc.addPage([400, 300]);
    page.drawText("Original ABC", { x: 40, y: 150, size: 20, font: liberation });
    const bytes = await doc.save();
    const loaded = await loadPdf(bytes);
    const inspection = removeTextInRegions(
      loaded,
      loaded.getPage(0),
      [{ x0: 38, y0: 135, x1: 180, y1: 175 }],
      { dryRun: true },
    );
    const embeddedFontId = inspection.styles?.[0]?.embeddedFontId;
    expect(embeddedFontId).toBeTruthy();
    const embedded = inspection.embeddedFonts?.[embeddedFontId!];
    expect(embedded?.bytes.length).toBeGreaterThan(1000);

    const originalFonts = { [embeddedFontId!]: embedded!.bytes };
    const reused = await applyTextEdits(
      bytes,
      [makeEdit({ originalText: "Original ABC", newText: "Original CAB", embeddedFontId })],
      { sans: font },
      originalFonts,
    );
    expect(reused.results[0].fontSource).toBe("embedded");
    expect((await pdfText(reused.bytes))[0]).toContain("Original CAB");

    const fallback = await applyTextEdits(
      bytes,
      [makeEdit({ originalText: "Original ABC", newText: "中文替换", embeddedFontId })],
      { sans: font },
      originalFonts,
    );
    expect(fallback.results[0].fontSource).toBe("fallback");
    expect((await pdfText(fallback.bytes))[0]).toContain("中文替换");
  });
});
