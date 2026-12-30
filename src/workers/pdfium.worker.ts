import { PDFiumLibrary, type PDFiumDocument } from "@hyzyla/pdfium";
import wasmUrl from "@hyzyla/pdfium/pdfium.wasm?url";
import { AppError, serveWorker } from "../lib/rpc";
import { installWorkerNetMonitor } from "../lib/workerNet";

installWorkerNetMonitor("pdfium");

let libraryPromise: Promise<PDFiumLibrary> | null = null;

function getLibrary(): Promise<PDFiumLibrary> {
  if (!libraryPromise) {
    libraryPromise = PDFiumLibrary.init({ wasmUrl }).catch((error) => {
      libraryPromise = null;
      throw error;
    });
  }
  return libraryPromise;
}

interface OpenDocument {
  doc: PDFiumDocument;
  sizes: { width: number; height: number }[];
}

const documents = new Map<string, OpenDocument>();
let nextDocId = 1;

const MAX_PIXELS = 60_000_000;
const MAX_EDGE = 12000;

serveWorker({
  async open(payload: { bytes: ArrayBuffer; password?: string }) {
    const library = await getLibrary();
    let doc: PDFiumDocument;
    try {
      doc = await library.loadDocument(new Uint8Array(payload.bytes), payload.password);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/password/i.test(message)) {
        throw new AppError("这份 PDF 已加密，需要提供打开密码。", "PASSWORD");
      }
      throw new AppError(`无法打开 PDF：${message || "文件可能已损坏"}`, "PDF_OPEN");
    }
    const pageCount = doc.getPageCount();
    const sizes: { width: number; height: number }[] = [];
    for (let i = 0; i < pageCount; i++) {
      const page = doc.getPage(i);
      try {
        const size = page.getOriginalSize();
        sizes.push({
          width: Math.round(size.originalWidth),
          height: Math.round(size.originalHeight),
        });
      } finally {
        page.close();
      }
    }
    const docId = `doc-${nextDocId++}`;
    documents.set(docId, { doc, sizes });
    return { docId, pageCount, sizes };
  },

  async render(
    payload: {
      docId: string;
      pageIndex: number;
      scale: number;
      format?: "png" | "jpeg" | "webp" | "raw";
      quality?: number;
      renderFormFields?: boolean;
    },
    ctx,
  ) {
    await ctx.tick();
    const record = documents.get(payload.docId);
    if (!record) throw new AppError("文档会话已失效，请重新打开。", "NO_DOC");
    if (payload.pageIndex < 0 || payload.pageIndex >= record.sizes.length) {
      throw new AppError("页码超出范围。", "BAD_PAGE");
    }
    const base = record.sizes[payload.pageIndex];
    let scale = Math.max(0.05, payload.scale || 1);
    const pxW = base.width * scale;
    const pxH = base.height * scale;
    const overflow = Math.max(pxW / MAX_EDGE, pxH / MAX_EDGE, Math.sqrt((pxW * pxH) / MAX_PIXELS));
    if (overflow > 1) scale = scale / overflow;

    const page = record.doc.getPage(payload.pageIndex);
    try {
      const rendered = await page.render({
        scale,
        renderFormFields: payload.renderFormFields ?? true,
        colorSpace: "RGBA",
      });
      const { data, width, height } = rendered;
      const format = payload.format ?? "jpeg";
      if (format === "raw") {
        return {
          width,
          height,
          buffer: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
        };
      }
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d");
      if (!context) throw new AppError("无法创建离屏画布。", "NO_CANVAS");
      const pixels = new Uint8ClampedArray(data.length);
      pixels.set(data);
      context.putImageData(new ImageData(pixels, width, height), 0, 0);
      const mime = format === "png" ? "image/png" : format === "webp" ? "image/webp" : "image/jpeg";
      const blob = await canvas.convertToBlob({
        type: mime,
        quality: format === "png" ? undefined : Math.max(0.2, Math.min(1, payload.quality ?? 0.9)),
      });
      return { width, height, blob };
    } finally {
      page.close();
    }
  },

  async pageText(payload: { docId: string; pageIndex: number }) {
    const record = documents.get(payload.docId);
    if (!record) throw new AppError("文档会话已失效。", "NO_DOC");
    const page = record.doc.getPage(payload.pageIndex);
    try {
      return { text: page.getText() };
    } finally {
      page.close();
    }
  },

  async close(payload: { docId: string }) {
    const record = documents.get(payload.docId);
    if (record) {
      try {
        record.doc.destroy();
      } catch {
        // ignore
      }
      documents.delete(payload.docId);
    }
    return { ok: true };
  },
});
