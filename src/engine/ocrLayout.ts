import type { OcrLineData, PageTextItem } from "../lib/types";

export function ocrLinesToPageItems(
  lines: OcrLineData[],
  imageWidth: number,
  imageHeight: number,
  pageWidth: number,
  pageHeight: number,
): PageTextItem[] {
  const sx = pageWidth / Math.max(1, imageWidth);
  const sy = pageHeight / Math.max(1, imageHeight);
  return lines.flatMap((line) => {
    const x0 = Math.max(0, Math.min(pageWidth, line.bbox.x0 * sx));
    const x1 = Math.max(0, Math.min(pageWidth, line.bbox.x1 * sx));
    const y0 = Math.max(0, Math.min(pageHeight, line.bbox.y0 * sy));
    const y1 = Math.max(0, Math.min(pageHeight, line.bbox.y1 * sy));
    const width = x1 - x0;
    const height = y1 - y0;
    if (!line.text.trim() || width <= 0 || height <= 0) return [];
    const fontSize = Math.max(4, height / 1.15);
    return [{
      str: line.text.trim(),
      x: x0,
      y: y0 + fontSize * 0.85,
      width,
      height,
      fontSize,
      fontName: "OCR",
      hasEOL: true,
    }];
  });
}
