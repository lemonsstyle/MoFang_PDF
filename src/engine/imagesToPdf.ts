import { PDFDocument, type PDFImage } from "pdf-lib";
import { AppError } from "../lib/rpc";
import { savePdf } from "./pdfOps";

export interface ImageInput {
  name: string;
  bytes: Uint8Array;
  mime: string;
}

export interface ImagesToPdfOptions {
  pageSize: "auto" | "a4" | "letter";
  orientation: "auto" | "portrait" | "landscape";
  margin: number;
  fit: "contain" | "cover" | "stretch";
  jpegQuality?: number;
}

export interface ImagesToPdfResult {
  bytes: Uint8Array;
  pages: number;
  notes: string[];
}

const PAGE_SIZES: Record<string, [number, number]> = {
  a4: [595.28, 841.89],
  letter: [612, 792],
};

/** Read EXIF orientation (1–8) from a JPEG buffer. */
export function getJpegExifOrientation(bytes: Uint8Array): number {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker === 0xd9 || marker === 0xda) break;
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (length < 2) break;
    if (marker === 0xe1 && offset + 10 <= bytes.length) {
      const app1 = bytes.subarray(offset + 4, offset + 2 + length);
      if (app1[0] === 0x45 && app1[1] === 0x78 && app1[2] === 0x69 && app1[3] === 0x66) {
        const tiff = app1.subarray(6);
        const little = tiff[0] === 0x49 && tiff[1] === 0x49;
        const read16 = (o: number) => (little ? tiff[o] | (tiff[o + 1] << 8) : (tiff[o] << 8) | tiff[o + 1]);
        const read32 = (o: number) =>
          little
            ? (tiff[o] | (tiff[o + 1] << 8) | (tiff[o + 2] << 16) | (tiff[o + 3] << 24)) >>> 0
            : ((tiff[o] << 24) | (tiff[o + 1] << 16) | (tiff[o + 2] << 8) | tiff[o + 3]) >>> 0;
        const ifdOffset = read32(4);
        if (ifdOffset + 2 <= tiff.length) {
          const entries = read16(ifdOffset);
          for (let i = 0; i < entries; i++) {
            const entry = ifdOffset + 2 + i * 12;
            if (entry + 12 > tiff.length) break;
            if (read16(entry) === 0x0112) {
              const value = read16(entry + 8);
              return value >= 1 && value <= 8 ? value : 1;
            }
          }
        }
      }
    }
    offset += 2 + length;
  }
  return 1;
}

function makeCanvas(width: number, height: number): OffscreenCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  throw new AppError("当前浏览器不支持 OffscreenCanvas，无法转换此图片格式。", "NO_OFFSCREEN");
}

async function canvasToBytes(canvas: OffscreenCanvas, type: string, quality?: number): Promise<Uint8Array> {
  const blob = await canvas.convertToBlob({ type, quality });
  return new Uint8Array(await blob.arrayBuffer());
}

export interface DecodedImage {
  width: number;
  height: number;
  bytes: Uint8Array;
  mime: "image/jpeg" | "image/png";
  converted: boolean;
}

/** Normalize any browser-decodable image into JPEG or PNG, fixing EXIF orientation. */
export async function normalizeImage(input: ImageInput, jpegQuality = 0.92): Promise<DecodedImage> {
  const blob = new Blob([input.bytes as BlobPart], { type: input.mime || "application/octet-stream" });
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    throw new AppError(`无法解码图片「${input.name}」，请确认格式为 JPG、PNG、WebP 或 GIF。`, "BAD_IMAGE");
  }
  try {
    const width = bitmap.width;
    const height = bitmap.height;
    if (width === 0 || height === 0) throw new AppError(`图片「${input.name}」尺寸无效。`, "BAD_IMAGE");

    const isJpeg = input.mime === "image/jpeg" || /\.jpe?g$/i.test(input.name);
    if (isJpeg && getJpegExifOrientation(input.bytes) === 1) {
      return { width, height, bytes: input.bytes, mime: "image/jpeg", converted: false };
    }
    if (input.mime === "image/png") {
      // PNG is embedded as-is (alpha supported by pdf-lib).
      return { width, height, bytes: input.bytes, mime: "image/png", converted: false };
    }

    // Re-encode JPEG (rotated) and other formats through canvas.
    const canvas = makeCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new AppError("无法创建画布。", "NO_CANVAS");
    ctx.drawImage(bitmap, 0, 0);
    // WebP/GIF/BMP: keep transparency as PNG, else JPEG for compact size.
    const preferPng = input.mime === "image/webp" || input.mime === "image/gif";
    if (preferPng) {
      const png = await canvasToBytes(canvas, "image/png");
      return { width, height, bytes: png, mime: "image/png", converted: true };
    }
    const jpg = await canvasToBytes(canvas, "image/jpeg", jpegQuality);
    return { width, height, bytes: jpg, mime: "image/jpeg", converted: true };
  } finally {
    bitmap.close();
  }
}

export async function imagesToPdf(
  images: ImageInput[],
  options: ImagesToPdfOptions,
): Promise<ImagesToPdfResult> {
  if (images.length === 0) throw new AppError("请至少添加一张图片。", "NO_INPUT");
  const doc = await PDFDocument.create();
  doc.setCreator("墨方 PDF");
  doc.setProducer("墨方 PDF · pdf-lib");
  const notes: string[] = [];
  const margin = Math.max(0, options.margin ?? 0);

  for (let i = 0; i < images.length; i++) {
    const decoded = await normalizeImage(images[i], options.jpegQuality ?? 0.92);
    if (decoded.converted) notes.push(`${images[i].name}：已转换为 ${decoded.mime === "image/png" ? "PNG" : "JPEG"}`);
    let embedded: PDFImage;
    if (decoded.mime === "image/png") {
      embedded = await doc.embedPng(decoded.bytes);
    } else {
      embedded = await doc.embedJpg(decoded.bytes);
    }

    let pageWidth: number;
    let pageHeight: number;
    if (options.pageSize === "auto") {
      const scale = 72 / 150; // 150 DPI print mapping
      pageWidth = decoded.width * scale + margin * 2;
      pageHeight = decoded.height * scale + margin * 2;
      const maxSide = Math.max(pageWidth, pageHeight);
      if (maxSide > 1684) {
        const shrink = 1684 / maxSide;
        pageWidth *= shrink;
        pageHeight *= shrink;
      }
    } else {
      const [shortSide, longSide] = PAGE_SIZES[options.pageSize] ?? PAGE_SIZES.a4;
      const landscape =
        options.orientation === "landscape" ||
        (options.orientation === "auto" && decoded.width > decoded.height);
      pageWidth = landscape ? longSide : shortSide;
      pageHeight = landscape ? shortSide : longSide;
    }

    const page = doc.addPage([pageWidth, pageHeight]);
    const availW = Math.max(1, pageWidth - margin * 2);
    const availH = Math.max(1, pageHeight - margin * 2);
    let drawW: number;
    let drawH: number;
    if (options.fit === "stretch") {
      drawW = availW;
      drawH = availH;
    } else {
      const scale =
        options.fit === "cover"
          ? Math.max(availW / decoded.width, availH / decoded.height)
          : Math.min(availW / decoded.width, availH / decoded.height);
      drawW = decoded.width * scale;
      drawH = decoded.height * scale;
    }
    const x = margin + (availW - drawW) / 2;
    const y = margin + (availH - drawH) / 2;
    page.drawImage(embedded, { x, y, width: drawW, height: drawH });
  }

  return { bytes: await savePdf(doc), pages: images.length, notes };
}

export interface RasterPageInput {
  jpegBytes: Uint8Array;
  width: number;
  height: number;
  /** Visible page size in points. */
  pageWidth: number;
  pageHeight: number;
}

/** Assemble a PDF from full-page JPEG images (used by strong compression). */
export async function assembleRasterPdf(pages: RasterPageInput[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setCreator("墨方 PDF");
  doc.setProducer("墨方 PDF · 栅格化压缩");
  for (const item of pages) {
    const img = await doc.embedJpg(item.jpegBytes);
    const page = doc.addPage([item.pageWidth, item.pageHeight]);
    page.drawImage(img, { x: 0, y: 0, width: item.pageWidth, height: item.pageHeight });
  }
  return savePdf(doc);
}
