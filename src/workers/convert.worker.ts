import { DOCX_MIME_TYPE, PdfToDocxError, pdfToDocx } from "pdf-to-docx-browser";
import { AppError, CancelledError, serveWorker } from "../lib/rpc";
import { installWorkerNetMonitor } from "../lib/workerNet";
import { hasNonLatin, loadFont, loadFonts } from "../engine/fonts";
import type { TextEditFontKey } from "../engine/textEdit";
import {
  getPageInfos,
  loadPdf,
  mergePdfs,
  organizePdf,
  readMetadata,
  rotatePdf,
  savePdf,
  splitPdf,
  writeMetadata,
  type MetadataPatch,
} from "../engine/pdfOps";
import { addWatermark, type WatermarkOptions } from "../engine/watermark";
import { addPageNumbers, type PageNumberOptions } from "../engine/pageNumbers";
import { assembleRasterPdf, imagesToPdf, type ImagesToPdfOptions, type ImageInput } from "../engine/imagesToPdf";
import { compressImages, compressLossless } from "../engine/compress";
import { buildXlsx, type XlsxSheet } from "../engine/xlsxWriter";
import { applyTextEdits, type ImageEditSpec, type TextEditSpec } from "../engine/textEdit";
import { removeTextInRegions, viewportRectToUserBounds } from "../engine/contentStream";
import type { EmbeddedFontData, TextBounds, TextStyleInfo } from "../lib/types";
import { applyFillAndSign, inspectForm, type FieldValue, type StampItem } from "../engine/forms";

installWorkerNetMonitor("convert");

function u8(value: ArrayBuffer | Uint8Array): Uint8Array {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

const DOCX_ERROR_MESSAGES: Record<string, string> = {
  empty: "这份 PDF 是空的，没有可转换的内容。",
  "not-pdf": "文件不是有效的 PDF。",
  corrupt: "PDF 文件已损坏，无法读取。",
  password: "这份 PDF 已加密，请输入打开密码。",
  "wrong-password": "PDF 打开密码不正确。",
  encrypted: "这份 PDF 使用了暂不支持的加密方式。",
  "no-pages": "没有可转换的页面。",
  range: "页码范围无效。",
  "no-text": "这份 PDF 没有可提取的文字（可能是扫描件），请先使用 OCR 识别。",
  unreadable: "PDF 中有无法读取的内容。",
};

serveWorker({
  "pdf.merge": async (payload: { sources: { name: string; bytes: ArrayBuffer; pages?: number[] }[] }) => {
    return await mergePdfs(
      payload.sources.map((s) => ({ name: s.name, bytes: u8(s.bytes), pages: s.pages })),
    );
  },

  "pdf.split": async (payload: {
    bytes: ArrayBuffer;
    mode: "every" | "chunks" | "ranges" | "extract";
    chunkSize?: number;
    rangeSpec?: string;
  }) => {
    return { outputs: await splitPdf(u8(payload.bytes), payload) };
  },

  "pdf.organize": async (payload: {
    sources: { bytes: ArrayBuffer }[];
    plan: { source: number; page: number; rotation?: number }[];
  }) => {
    return {
      bytes: await organizePdf(
        payload.sources.map((s) => ({ bytes: u8(s.bytes) })),
        payload.plan,
      ),
    };
  },

  "pdf.rotate": async (payload: { bytes: ArrayBuffer; angle: number; pages?: number[] }) => {
    return { bytes: await rotatePdf(u8(payload.bytes), payload.angle, payload.pages) };
  },

  "pdf.info": async (payload: { bytes: ArrayBuffer }) => {
    return { pages: await getPageInfos(u8(payload.bytes)) };
  },

  "pdf.metadata.read": async (payload: { bytes: ArrayBuffer }) => {
    return await readMetadata(u8(payload.bytes));
  },

  "pdf.metadata.write": async (payload: { bytes: ArrayBuffer; patch: MetadataPatch }) => {
    return { bytes: await writeMetadata(u8(payload.bytes), payload.patch) };
  },

  "pdf.compress.lossless": async (payload: {
    bytes: ArrayBuffer;
    options?: { stripMetadata?: boolean; removeThumbnails?: boolean };
  }) => {
    return await compressLossless(u8(payload.bytes), payload.options || {});
  },

  "pdf.compress.images": async (
    payload: { bytes: ArrayBuffer; options: { quality: number; maxEdge: number } },
    ctx,
  ) => {
    return await compressImages(u8(payload.bytes), payload.options, (value, stage) =>
      ctx.progress(value, stage),
    );
  },

  "pdf.watermark": async (payload: { bytes: ArrayBuffer; options: WatermarkOptions }) => {
    const options = { ...payload.options };
    if (options.type === "text" && options.text && hasNonLatin(options.text) && !options.fontBytes) {
      options.fontBytes = await loadFont("sans");
    }
    const result = await addWatermark(u8(payload.bytes), options);
    return result;
  },

  "pdf.pageNumbers": async (payload: { bytes: ArrayBuffer; options: PageNumberOptions }) => {
    const options = { ...payload.options };
    const sample = options.format || "";
    if (hasNonLatin(sample) && !options.fontBytes) {
      options.fontBytes = await loadFont("sans");
    }
    return await addPageNumbers(u8(payload.bytes), options);
  },

  "images.toPdf": async (payload: { images: { name: string; bytes: ArrayBuffer; mime: string }[]; options: ImagesToPdfOptions }) => {
    const images: ImageInput[] = payload.images.map((img) => ({
      name: img.name,
      bytes: u8(img.bytes),
      mime: img.mime,
    }));
    return await imagesToPdf(images, payload.options);
  },

  "raster.assemble": async (payload: {
    pages: { jpegBytes: ArrayBuffer; width: number; height: number; pageWidth: number; pageHeight: number }[];
  }) => {
    const bytes = await assembleRasterPdf(
      payload.pages.map((p) => ({
        jpegBytes: u8(p.jpegBytes),
        width: p.width,
        height: p.height,
        pageWidth: p.pageWidth,
        pageHeight: p.pageHeight,
      })),
    );
    return { bytes };
  },

  "docx.convert": async (
    payload: {
      bytes: ArrayBuffer;
      options?: {
        pages?: string;
        password?: string;
        mode?: "layout" | "plain";
        images?: boolean;
        headersFooters?: "word" | "text" | "remove";
        pageBreaks?: "auto" | "all" | "none";
      };
      ocr?: [number, string][];
    },
    ctx,
  ) => {
    try {
      const ocrMap = payload.ocr?.length ? new Map<number, string>(payload.ocr) : undefined;
      const result = await pdfToDocx(u8(payload.bytes), {
        pages: payload.options?.pages || undefined,
        password: payload.options?.password || undefined,
        mode: payload.options?.mode || "layout",
        images: payload.options?.images ?? true,
        headersFooters: payload.options?.headersFooters || "word",
        pageBreaks: payload.options?.pageBreaks || "auto",
        ocr: ocrMap,
        title: "由墨方 PDF 转换",
        creator: "墨方 PDF",
        application: "墨方 PDF",
        onProgress: async (done, total) => {
          if (ctx.isCancelled()) throw new CancelledError();
          ctx.progress(total > 0 ? done / total : 1, `重建文档结构 ${done}/${total}`);
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          if (ctx.isCancelled()) throw new CancelledError();
        },
      });
      return {
        docx: result.docx,
        report: result.report,
        mime: DOCX_MIME_TYPE,
      };
    } catch (error) {
      if (error instanceof PdfToDocxError) {
        const message = DOCX_ERROR_MESSAGES[error.code] || `转换失败：${error.code}`;
        throw new AppError(message, error.code);
      }
      if ((error as Error)?.name === "AbortError") throw error;
      throw error;
    }
  },

  "xlsx.build": async (payload: { sheets: XlsxSheet[]; autoNumber?: boolean }) => {
    return { bytes: buildXlsx(payload.sheets, { autoNumber: payload.autoNumber ?? true }) };
  },

  "textEdit.inspectStyles": async (
    payload: {
      bytes: ArrayBuffer;
      targets: {
        pageNumber: number;
        bounds: TextBounds;
        viewportTransform: [number, number, number, number, number, number];
      }[];
    },
    ctx,
  ) => {
    const doc = await loadPdf(u8(payload.bytes));
    const styles: (TextStyleInfo | null)[] = payload.targets.map(() => null);
    const embeddedFonts: Record<string, EmbeddedFontData> = {};
    const byPage = new Map<number, number[]>();
    payload.targets.forEach((target, index) => {
      const list = byPage.get(target.pageNumber) ?? [];
      list.push(index);
      byPage.set(target.pageNumber, list);
    });
    for (const [pageNumber, indices] of byPage.entries()) {
      await ctx.tick();
      const page = doc.getPage(pageNumber);
      if (!page) continue;
      const bounds = indices.map((i) =>
        viewportRectToUserBounds(payload.targets[i].viewportTransform, payload.targets[i].bounds),
      );
      try {
        const report = removeTextInRegions(doc, page, bounds, { dryRun: true });
        Object.assign(embeddedFonts, report.embeddedFonts || {});
        indices.forEach((targetIndex, k) => {
          styles[targetIndex] = report.styles?.[k] ?? null;
        });
      } catch {
        // style inspection is best-effort; UI falls back to PDF.js heuristics
      }
    }
    return { styles, embeddedFonts };
  },

  "textEdit.apply": async (payload: {
    bytes: ArrayBuffer;
    edits: TextEditSpec[];
    fontKeys?: TextEditFontKey[];
    originalFonts?: Record<string, ArrayBuffer | Uint8Array>;
    images?: (Omit<ImageEditSpec, "imageBytes"> & { imageBytes: ArrayBuffer | Uint8Array })[];
  }) => {
    const keys = new Set<TextEditFontKey>(payload.fontKeys || []);
    for (const edit of payload.edits) {
      if (edit.newText?.trim()) keys.add(edit.fontKey);
    }
    const fonts = await loadFonts(keys);
    const originalFonts = Object.fromEntries(
      Object.entries(payload.originalFonts || {}).map(([id, bytes]) => [id, u8(bytes)]),
    );
    const images = (payload.images || []).map((image) => ({ ...image, imageBytes: u8(image.imageBytes) }));
    return await applyTextEdits(u8(payload.bytes), payload.edits, fonts, originalFonts, images);
  },

  "forms.inspect": async (payload: { bytes: ArrayBuffer }) => {
    return await inspectForm(u8(payload.bytes));
  },

  "forms.apply": async (payload: {
    bytes: ArrayBuffer;
    fieldValues?: Record<string, FieldValue>;
    flatten?: boolean;
    stamps?: (Omit<StampItem, "imageBytes"> & { imageBytes?: ArrayBuffer })[];
  }) => {
    const fontKeys = new Set<TextEditFontKey>();
    const stamps: StampItem[] = (payload.stamps || []).map((s) => {
      if (s.type === "text") {
        fontKeys.add(s.fontKey || "sans");
      }
      return {
        ...s,
        imageBytes: s.imageBytes ? u8(s.imageBytes) : undefined,
      };
    });
    let needsCjk = false;
    for (const value of Object.values(payload.fieldValues || {})) {
      const texts = Array.isArray(value) ? value : [String(value)];
      if (texts.some((t) => hasNonLatin(t))) needsCjk = true;
    }
    for (const stamp of stamps) {
      if (stamp.type === "text" && hasNonLatin(stamp.text)) needsCjk = true;
    }
    if (needsCjk) fontKeys.add("sans");
    const fonts = fontKeys.size > 0 ? await loadFonts(fontKeys) : undefined;
    const result = await applyFillAndSign(u8(payload.bytes), {
      fieldValues: payload.fieldValues,
      flatten: payload.flatten,
      stamps,
      fontBytes: fonts,
    });
    return result;
  },

  "pdf.resave": async (payload: { bytes: ArrayBuffer }) => {
    const doc = await import("../engine/pdfOps").then((m) => m.loadPdf(u8(payload.bytes)));
    return { bytes: await savePdf(doc) };
  },
});
