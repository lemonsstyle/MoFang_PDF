import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  decodePDFRawStream,
  type PDFRef,
} from "pdf-lib";
import { unzlibSync, zlibSync } from "fflate";
import { AppError } from "../lib/rpc";
import { loadPdf, savePdf } from "./pdfOps";

export interface LosslessCompressResult {
  bytes: Uint8Array;
  notes: string[];
}

export async function compressLossless(
  bytes: Uint8Array,
  options: { stripMetadata?: boolean; removeThumbnails?: boolean } = {},
): Promise<LosslessCompressResult> {
  const doc = await loadPdf(bytes);
  const notes: string[] = [];
  if (options.removeThumbnails !== false) {
    let removed = 0;
    for (const page of doc.getPages()) {
      if (page.node.get(PDFName.of("Thumb"))) {
        page.node.delete(PDFName.of("Thumb"));
        removed++;
      }
    }
    if (removed > 0) notes.push(`移除 ${removed} 个页面缩略图`);
  }
  if (options.stripMetadata) {
    doc.catalog.delete(PDFName.of("Metadata"));
    try {
      const info = (doc as any).getInfoDict();
      for (const key of ["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate"]) {
        info.delete(PDFName.of(key));
      }
    } catch {
      // Info dictionary may be absent.
    }
    notes.push("已清除文档元数据");
  }
  const out = await savePdf(doc);
  notes.push("重新打包对象流并压缩交叉引用表");
  return { bytes: out, notes };
}

export interface ImageCompressOptions {
  quality: number;
  maxEdge: number;
  minBytes?: number;
}

export interface ImageCompressDetail {
  id: string;
  before: number;
  after: number;
  width: number;
  height: number;
  newWidth: number;
  newHeight: number;
  kept: boolean;
  reason?: string;
}

export interface ImageCompressResult {
  bytes: Uint8Array;
  totalImages: number;
  recompressed: number;
  skipped: number;
  savedBytes: number;
  details: ImageCompressDetail[];
  notes: string[];
}

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodePng(width: number, height: number, channels: 1 | 3, pixels: Uint8Array): Uint8Array {
  const rowBytes = width * channels;
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (rowBytes + 1)] = 0;
    raw.set(pixels.subarray(y * rowBytes, (y + 1) * rowBytes), y * (rowBytes + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = channels === 3 ? 2 : 0; // color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const idat = zlibSync(raw, { level: 6 });
  const parts = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", new Uint8Array()),
  ];
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterPng(data: Uint8Array, width: number, height: number, channels: number): Uint8Array | null {
  const rowBytes = width * channels;
  if (data.length !== height * (rowBytes + 1)) return null;
  const out = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const filter = data[y * (rowBytes + 1)];
    const src = data.subarray(y * (rowBytes + 1) + 1, (y + 1) * (rowBytes + 1));
    const dst = out.subarray(y * rowBytes, (y + 1) * rowBytes);
    const prev = y > 0 ? out.subarray((y - 1) * rowBytes, y * rowBytes) : null;
    for (let i = 0; i < rowBytes; i++) {
      const x = src[i];
      const a = i >= channels ? dst[i - channels] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= channels ? prev[i - channels] : 0;
      let value: number;
      switch (filter) {
        case 0:
          value = x;
          break;
        case 1:
          value = x + a;
          break;
        case 2:
          value = x + b;
          break;
        case 3:
          value = x + ((a + b) >> 1);
          break;
        case 4:
          value = x + paeth(a, b, c);
          break;
        default:
          return null;
      }
      dst[i] = value & 0xff;
    }
  }
  return out;
}

function applyFixedPredictor(
  data: Uint8Array,
  width: number,
  height: number,
  channels: number,
  predictor: number,
): Uint8Array | null {
  const rowBytes = width * channels;
  if (data.length !== rowBytes * height) return null;
  const filter = predictor - 10;
  const out = new Uint8Array(data.length);
  for (let y = 0; y < height; y++) {
    const src = data.subarray(y * rowBytes, (y + 1) * rowBytes);
    const dst = out.subarray(y * rowBytes, (y + 1) * rowBytes);
    const prev = y > 0 ? out.subarray((y - 1) * rowBytes, y * rowBytes) : null;
    for (let i = 0; i < rowBytes; i++) {
      const a = i >= channels ? dst[i - channels] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= channels ? prev[i - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) add = paeth(a, b, c);
      dst[i] = (src[i] + add) & 0xff;
    }
  }
  return out;
}

function filterName(dict: PDFDict): string {
  const filter = dict.get(PDFName.of("Filter"));
  if (!filter) return "";
  const single = filter instanceof PDFArray ? filter.lookup(0) : filter;
  return single ? single.toString().replace(/^\//, "") : "";
}

function hasKey(dict: PDFDict, key: string): boolean {
  const obj = dict.get(PDFName.of(key));
  return obj !== undefined && obj.toString() !== "null";
}

function flateToPng(stream: PDFRawStream, dict: PDFDict): Uint8Array | null {
  const width = dict.lookupMaybe(PDFName.of("Width"), PDFNumber)?.asNumber();
  const height = dict.lookupMaybe(PDFName.of("Height"), PDFNumber)?.asNumber();
  const bpc = dict.lookupMaybe(PDFName.of("BitsPerComponent"), PDFNumber)?.asNumber() ?? 8;
  if (!width || !height || bpc !== 8) return null;
  const cs = dict.get(PDFName.of("ColorSpace"));
  if (!cs) return null;
  const csName = cs.toString();
  let channels: 1 | 3;
  if (csName.includes("DeviceRGB") || csName.includes("CalRGB")) channels = 3;
  else if (csName.includes("DeviceGray") || csName.includes("CalGray")) channels = 1;
  else return null;

  let raw: Uint8Array;
  try {
    raw = decodePDFRawStream(stream).decode();
  } catch {
    return null;
  }
  const params = dict.lookupMaybe(PDFName.of("DecodeParms"), PDFDict);
  const predictor = params?.lookupMaybe(PDFName.of("Predictor"), PDFNumber)?.asNumber() ?? 1;
  const rowBytes = width * channels;

  let pixels: Uint8Array | null = null;
  if (predictor === 1) {
    if (raw.length < rowBytes * height) return null;
    pixels = raw.subarray(0, rowBytes * height);
  } else if (predictor >= 10 && predictor <= 15) {
    if (raw.length === height * (rowBytes + 1)) {
      pixels = unfilterPng(raw, width, height, channels);
    } else if (raw.length === height * rowBytes) {
      pixels = predictor === 15 ? null : applyFixedPredictor(raw, width, height, channels, predictor);
    }
  }
  if (!pixels) return null;
  return encodePng(width, height, channels, pixels);
}

function canTryImage(dict: PDFDict): { ok: boolean; reason?: string; filter: string } {
  const filter = filterName(dict);
  if (!["DCTDecode", "FlateDecode"].includes(filter)) return { ok: false, reason: "不支持的压缩滤镜", filter };
  if (hasKey(dict, "SMask") || hasKey(dict, "Mask") || hasKey(dict, "ImageMask")) {
    return { ok: false, reason: "含透明蒙版", filter };
  }
  if (hasKey(dict, "Decode")) return { ok: false, reason: "自定义解码表", filter };
  const cs = dict.get(PDFName.of("ColorSpace"));
  if (filter === "FlateDecode") {
    const csName = cs?.toString() ?? "";
    if (!csName.includes("DeviceRGB") && !csName.includes("DeviceGray") && !csName.includes("CalRGB") && !csName.includes("CalGray")) {
      return { ok: false, reason: "非 RGB/灰度色彩空间", filter };
    }
    const bpc = dict.lookupMaybe(PDFName.of("BitsPerComponent"), PDFNumber)?.asNumber();
    if (bpc !== 8) return { ok: false, reason: "非 8 位色深", filter };
  }
  const width = dict.lookupMaybe(PDFName.of("Width"), PDFNumber)?.asNumber();
  const height = dict.lookupMaybe(PDFName.of("Height"), PDFNumber)?.asNumber();
  if (!width || !height) return { ok: false, reason: "缺少尺寸", filter };
  return { ok: true, filter };
}

/**
 * Re-encode raster image XObjects as optimized JPEG. Must run in a browser/worker
 * context (uses createImageBitmap + OffscreenCanvas).
 */
export async function compressImages(
  bytes: Uint8Array,
  options: ImageCompressOptions,
  onProgress?: (value: number, stage?: string) => void,
): Promise<ImageCompressResult> {
  if (typeof createImageBitmap === "undefined" || typeof OffscreenCanvas === "undefined") {
    throw new AppError("当前环境不支持图片重编码。", "NO_CANVAS");
  }
  const doc = await loadPdf(bytes);
  const quality = Math.max(0.2, Math.min(0.95, options.quality ?? 0.72));
  const maxEdge = Math.max(200, options.maxEdge ?? 2000);

  interface Candidate {
    ref: PDFRef;
    stream: PDFRawStream;
    dict: PDFDict;
    width: number;
    height: number;
    bytes: number;
    filter: string;
    id: string;
  }
  const candidates: Candidate[] = [];
  const details: ImageCompressDetail[] = [];
  const notes: string[] = [];

  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const dict = obj.dict;
    const subtype = dict.get(PDFName.of("Subtype"))?.toString() ?? "";
    if (!subtype.includes("Image")) continue;
    const id = ref.toString();
    const width = dict.lookupMaybe(PDFName.of("Width"), PDFNumber)?.asNumber() ?? 0;
    const height = dict.lookupMaybe(PDFName.of("Height"), PDFNumber)?.asNumber() ?? 0;
    const before = obj.contents.length;
    const check = canTryImage(dict);
    if (!check.ok) {
      details.push({ id, before, after: before, width, height, newWidth: width, newHeight: height, kept: true, reason: check.reason });
      continue;
    }
    if (before < 2048) {
      details.push({ id, before, after: before, width, height, newWidth: width, newHeight: height, kept: true, reason: "过小" });
      continue;
    }
    candidates.push({ ref, stream: obj, dict, width, height, bytes: before, filter: check.filter, id });
  }

  let totalBefore = 0;
  let totalAfter = 0;
  for (const c of candidates) {
    totalBefore += c.bytes;
    try {
      let source: ImageBitmapSource;
      let tempBlob: Blob | null = null;
      if (c.filter === "DCTDecode") {
        source = new Blob([c.stream.contents as BlobPart], { type: "image/jpeg" });
      } else {
        const png = flateToPng(c.stream, c.dict);
        if (!png) {
          details.push({ id: c.id, before: c.bytes, after: c.bytes, width: c.width, height: c.height, newWidth: c.width, newHeight: c.height, kept: true, reason: "原始像素无法解码" });
          totalAfter += c.bytes;
          continue;
        }
        tempBlob = new Blob([png as BlobPart], { type: "image/png" });
        source = tempBlob;
      }
      let bitmap: ImageBitmap;
      try {
        bitmap = await createImageBitmap(source, { imageOrientation: "none" });
      } catch {
        details.push({ id: c.id, before: c.bytes, after: c.bytes, width: c.width, height: c.height, newWidth: c.width, newHeight: c.height, kept: true, reason: "图片解码失败" });
        totalAfter += c.bytes;
        continue;
      }
      const w = bitmap.width;
      const h = bitmap.height;
      const scale = Math.min(1, maxEdge / Math.max(w, h));
      const nw = Math.max(1, Math.round(w * scale));
      const nh = Math.max(1, Math.round(h * scale));
      const canvas = new OffscreenCanvas(nw, nh);
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        bitmap.close();
        throw new AppError("无法创建离屏画布。", "NO_CANVAS");
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      // Flatten any alpha over white
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, nw, nh);
      ctx.drawImage(bitmap, 0, 0, nw, nh);
      bitmap.close();
      const jpegBlob = await canvas.convertToBlob({ type: "image/jpeg", quality });
      const jpeg = new Uint8Array(await jpegBlob.arrayBuffer());

      if (jpeg.length >= c.bytes * 0.97) {
        details.push({ id: c.id, before: c.bytes, after: c.bytes, width: c.width, height: c.height, newWidth: w, newHeight: h, kept: true, reason: "重编码后未变小" });
        totalAfter += c.bytes;
        continue;
      }

      const newDict = c.dict.clone(doc.context);
      newDict.set(PDFName.of("Width"), PDFNumber.of(nw));
      newDict.set(PDFName.of("Height"), PDFNumber.of(nh));
      newDict.set(PDFName.of("Filter"), PDFName.of("DCTDecode"));
      newDict.set(PDFName.of("ColorSpace"), PDFName.of("DeviceRGB"));
      newDict.set(PDFName.of("BitsPerComponent"), PDFNumber.of(8));
      newDict.set(PDFName.of("Length"), PDFNumber.of(jpeg.length));
      newDict.delete(PDFName.of("DecodeParms"));
      newDict.delete(PDFName.of("Decode"));
      const newStream = PDFRawStream.of(newDict, jpeg);
      doc.context.assign(c.ref as PDFRef, newStream);
      details.push({ id: c.id, before: c.bytes, after: jpeg.length, width: w, height: h, newWidth: nw, newHeight: nh, kept: false });
      totalAfter += jpeg.length;
    } catch (error) {
      details.push({ id: c.id, before: c.bytes, after: c.bytes, width: c.width, height: c.height, newWidth: c.width, newHeight: c.height, kept: true, reason: error instanceof Error ? error.message : "处理失败" });
      totalAfter += c.bytes;
    }
    onProgress?.(Math.min(1, details.length / Math.max(1, candidates.length)), "重编码图片");
  }

  // Images we skipped entirely are part of the document too
  const skippedBytes = details.filter((d) => d.kept).reduce((s, d) => s + d.before, 0);

  // Re-save with object streams
  const out = await savePdf(doc);
  const recompressed = details.filter((d) => !d.kept).length;
  const skipped = details.filter((d) => d.kept).length;

  if (candidates.length === 0) notes.push("没有找到可重新编码的位图（可能已是矢量内容或带透明蒙版）");
  if (recompressed === 0 && candidates.length > 0) notes.push("现有图片已足够紧凑，未替换任何图片");
  notes.push("已重新打包文档对象流");

  return {
    bytes: out,
    totalImages: details.length,
    recompressed,
    skipped,
    savedBytes: out.length < bytes.length ? bytes.length - out.length : 0,
    details,
    notes,
  };
}
