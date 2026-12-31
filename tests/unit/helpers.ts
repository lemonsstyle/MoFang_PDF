import { readFileSync } from "node:fs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { PDFiumLibrary } from "@hyzyla/pdfium";

export async function makeTextPdf(
  pages: string[],
  options: { width?: number; height?: number; fontSize?: number } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const width = options.width ?? 400;
  const height = options.height ?? 300;
  for (const text of pages) {
    const page = doc.addPage([width, height]);
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      page.drawText(line, {
        x: 40,
        y: height - 60 - i * 28,
        size: options.fontSize ?? 16,
        font,
        color: rgb(0.1, 0.1, 0.1),
      });
    });
  }
  return doc.save();
}

export function loadCjkFont(name = "NotoSansSC-Regular.ttf"): Uint8Array {
  const buf = readFileSync(new URL(`../../public/fonts/${name}`, import.meta.url));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
}

let library: PDFiumLibrary | null = null;

export async function getPdfium(): Promise<PDFiumLibrary> {
  if (!library) library = await PDFiumLibrary.init();
  return library;
}

export async function pdfText(bytes: Uint8Array): Promise<string[]> {
  const lib = await getPdfium();
  const doc = await lib.loadDocument(bytes);
  const out: string[] = [];
  for (let i = 0; i < doc.getPageCount(); i++) {
    const page = doc.getPage(i);
    try {
      out.push(page.getText());
    } finally {
      page.close();
    }
  }
  doc.destroy();
  return out;
}
