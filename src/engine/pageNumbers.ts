import { PDFDocument, StandardFonts, type PDFFont } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { AppError } from "../lib/rpc";
import { loadPdf, savePdf } from "./pdfOps";
import { drawViewText, getPageGeometry } from "./pageGeometry";

export type PageNumberPosition =
  | "bottom-center"
  | "bottom-left"
  | "bottom-right"
  | "top-center"
  | "top-left"
  | "top-right";

export interface PageNumberOptions {
  format?: string;
  position?: PageNumberPosition;
  fontSize?: number;
  margin?: number;
  startNumber?: number;
  skipFirst?: boolean;
  color?: { r: number; g: number; b: number };
  opacity?: number;
  fontBytes?: Uint8Array;
  /** Page indices selected (0-based); default all. */
  pages?: number[];
}

export function formatPageNumber(
  template: string,
  n: number,
  total: number,
): string {
  return (template || "{n} / {total}")
    .replaceAll("{n}", String(n))
    .replaceAll("{page}", String(n))
    .replaceAll("{total}", String(total))
    .replaceAll("{pages}", String(total));
}

export async function addPageNumbers(
  bytes: Uint8Array,
  options: PageNumberOptions,
): Promise<{ bytes: Uint8Array; pages: number }> {
  const doc = await loadPdf(bytes);
  const allPages = doc.getPages();
  const total = allPages.length;
  const indices = options.pages ?? allPages.map((_, i) => i);
  const format = options.format || "{n} / {total}";
  const fontSize = options.fontSize ?? 10;
  const margin = options.margin ?? 28;
  const startNumber = options.startNumber ?? 1;
  const skipFirst = options.skipFirst ?? false;
  const color = options.color ?? { r: 0.25, g: 0.25, b: 0.25 };
  const opacity = options.opacity ?? 1;
  const position = options.position ?? "bottom-center";

  let font: PDFFont;
  const sample = formatPageNumber(format, 1, total);
  const needsCjk = /[^\u0000-\u00ff]/.test(sample);
  if (options.fontBytes) {
    doc.registerFontkit(fontkit);
    font = await doc.embedFont(options.fontBytes, { subset: false });
  } else if (needsCjk) {
    throw new AppError("页码格式包含中文字符，需要加载内置字体。", "FONT_REQUIRED");
  } else {
    font = await doc.embedFont(StandardFonts.Helvetica);
  }

  let current = startNumber;
  let numbered = 0;
  for (const index of indices) {
    const page = allPages[index];
    if (!page) continue;
    if (skipFirst && index === indices[0]) continue;
    const text = formatPageNumber(format, current, total);
    current += 1;
    numbered += 1;
    const width = font.widthOfTextAtSize(text, fontSize);
    const g = getPageGeometry(page);
    const ascent = fontSize * 0.8;
    let x = margin;
    let y = margin;
    const [vertical, horizontal] = position.split("-");
    if (horizontal === "center") x = (g.viewWidth - width) / 2;
    else if (horizontal === "right") x = g.viewWidth - margin - width;
    else x = margin;
    if (vertical === "top") y = g.viewHeight - margin - ascent;
    else y = margin;
    drawViewText(page, g, {
      text,
      font,
      size: fontSize,
      color,
      opacity,
      x,
      y,
    });
  }
  return { bytes: await savePdf(doc), pages: numbered };
}
