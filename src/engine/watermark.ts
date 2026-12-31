import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFImage,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { AppError } from "../lib/rpc";
import { loadPdf, savePdf } from "./pdfOps";
import { drawCenteredImage, drawCenteredText, getPageGeometry, type PageGeometry } from "./pageGeometry";

export interface WatermarkOptions {
  type: "text" | "image";
  text?: string;
  fileName?: string;
  imageBytes?: Uint8Array;
  imageMime?: string;
  fontBytes?: Uint8Array;
  fontSize?: number;
  color?: { r: number; g: number; b: number };
  opacity?: number;
  /** Visual CCW angle; default 30. */
  rotation?: number;
  layout: "center" | "tile";
  tileGapX?: number;
  tileGapY?: number;
  /** Image width as a fraction of the shorter visible page edge. */
  scale?: number;
  /** Page indices (0-based); default all. */
  pages?: number[];
}

export interface WatermarkResult {
  bytes: Uint8Array;
  pages: number;
  elements: number;
}

const FALLBACK_COLOR = { r: 0.45, g: 0.45, b: 0.45 };

export async function addWatermark(
  bytes: Uint8Array,
  options: WatermarkOptions,
): Promise<WatermarkResult> {
  const doc = await loadPdf(bytes);
  let font: PDFFont | undefined;
  let image: PDFImage | undefined;

  if (options.type === "text") {
    const text = (options.text || "").trim();
    if (!text) throw new AppError("请输入水印文字。", "EMPTY_TEXT");
    const hasNonLatin = /[^\u0000-\u00ff]/.test(text);
    if (options.fontBytes) {
      doc.registerFontkit(fontkit);
      font = await doc.embedFont(options.fontBytes, { subset: false });
    } else if (hasNonLatin) {
      throw new AppError("水印包含中文等非拉丁字符，需要加载内置中文字体。", "FONT_REQUIRED");
    } else {
      font = await doc.embedFont(StandardFonts.Helvetica);
    }
  } else {
    if (!options.imageBytes || !options.imageMime) {
      throw new AppError("请上传水印图片。", "EMPTY_IMAGE");
    }
    if (options.imageMime === "image/png") {
      image = await doc.embedPng(options.imageBytes);
    } else if (options.imageMime === "image/jpeg") {
      image = await doc.embedJpg(options.imageBytes);
    } else {
      throw new AppError("水印图片仅支持 PNG 或 JPG。", "BAD_IMAGE");
    }
  }

  const pages = doc.getPages();
  const indices = options.pages ?? pages.map((_, i) => i);
  const opacity = Math.max(0.02, Math.min(1, options.opacity ?? 0.18));
  const visualRotation = options.rotation ?? 30;
  const color = options.color ?? FALLBACK_COLOR;
  const fontSize = options.fontSize ?? 48;
  let elements = 0;

  const drawAt = (page: any, g: PageGeometry, cx: number, cy: number) => {
    if (options.type === "text" && font) {
      drawCenteredText(page, g, {
        text: options.text!.trim(),
        font,
        size: fontSize,
        color,
        opacity,
        visualRotation,
        centerX: cx,
        centerY: cy,
      });
    } else if (image) {
      const scale = options.scale ?? 0.35;
      const base = Math.min(g.viewWidth, g.viewHeight) * scale;
      const ratio = image.height / image.width;
      const w = base;
      const h = base * ratio;
      drawCenteredImage(page, g, {
        image,
        width: w,
        height: h,
        opacity,
        visualRotation,
        centerX: cx,
        centerY: cy,
      });
    }
    elements++;
  };

  for (const index of indices) {
    const page = pages[index];
    if (!page) continue;
    const g = getPageGeometry(page);
    if (options.layout === "center") {
      drawAt(page, g, g.viewWidth / 2, g.viewHeight / 2);
    } else {
      let stepX = options.tileGapX ?? 220;
      let stepY = options.tileGapY ?? 160;
      if (options.type === "text" && font) {
        const w = font.widthOfTextAtSize(options.text!.trim(), fontSize);
        stepX = Math.max(stepX, w + 90);
        stepY = Math.max(stepY, fontSize * 2.6);
      }
      const marginX = stepX * 0.6;
      const marginY = stepY * 0.6;
      const startX = -marginX;
      const endX = g.viewWidth + marginX;
      const startY = -marginY;
      const endY = g.viewHeight + marginY;
      let row = 0;
      for (let cy = startY; cy <= endY; cy += stepY, row++) {
        const offset = row % 2 === 0 ? 0 : stepX / 2;
        for (let cx = startX + offset; cx <= endX; cx += stepX) {
          drawAt(page, g, cx, cy);
        }
      }
    }
  }

  return { bytes: await savePdf(doc), pages: indices.length, elements };
}

export function parseHexColor(hex: string): { r: number; g: number; b: number } {
  const clean = (hex || "").replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return FALLBACK_COLOR;
  return {
    r: parseInt(clean.slice(0, 2), 16) / 255,
    g: parseInt(clean.slice(2, 4), 16) / 255,
    b: parseInt(clean.slice(4, 6), 16) / 255,
  };
}
