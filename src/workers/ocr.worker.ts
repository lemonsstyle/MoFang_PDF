import { createWorker, type Worker as TesseractWorker } from "tesseract.js";
import { AppError, CancelledError, serveWorker } from "../lib/rpc";
import { installWorkerNetMonitor } from "../lib/workerNet";
import type { OcrLineData, OcrPageResult } from "../lib/types";

installWorkerNetMonitor("ocr");

let cached: { langs: string; worker: TesseractWorker } | null = null;
let progressSink: ((progress: number, status: string) => void) | null = null;

async function getTesseract(langs: string): Promise<TesseractWorker> {
  if (cached?.langs === langs) return cached.worker;
  if (cached) {
    try {
      await cached.worker.terminate();
    } catch {
      // ignore
    }
    cached = null;
  }
  const worker = await createWorker(langs, 1, {
    workerPath: new URL("../tesseract/worker.min.js", globalThis.location.href).href,
    corePath: new URL("../tesseract/tesseract-core-simd-lstm.wasm.js", globalThis.location.href).href,
    langPath: new URL("../tessdata", globalThis.location.href).href,
    gzip: true,
    workerBlobURL: false,
    logger: (message) => {
      progressSink?.(typeof message.progress === "number" ? message.progress : 0, message.status || "");
    },
  });
  cached = { langs, worker };
  return worker;
}

serveWorker({
  async recognize(
    payload: {
      images: { pageNumber: number; blob: Blob }[];
      langs: string;
    },
    ctx,
  ) {
    let worker: TesseractWorker;
    try {
      worker = await getTesseract(payload.langs || "eng");
    } catch (error) {
      const rawDetail = error instanceof Error ? error.message : typeof error === "string" ? error : "";
      const detail = rawDetail && rawDetail !== "undefined" ? `：${rawDetail}` : "";
      throw new AppError(`OCR 引擎初始化失败${detail}。请确认内置资源完整，并重新加载页面或扩展。`, "OCR_INIT");
    }
    const results: OcrPageResult[] = [];
    const total = payload.images.length;
    for (let i = 0; i < total; i++) {
      if (ctx.isCancelled()) throw new CancelledError();
      const image = payload.images[i];
      const base = i / total;
      progressSink = (p, status) => {
        const stage =
          status === "recognizing text"
            ? `OCR 识别第 ${image.pageNumber + 1} 页`
            : `OCR 初始化（第 ${image.pageNumber + 1} 页）`;
        ctx.progress(base + Math.min(1, p) / total, stage);
      };
      let text = "";
      let confidence = 0;
      let lines: OcrLineData[] = [];
      try {
        const result = await worker.recognize(image.blob, {}, { blocks: true });
        text = result.data.text || "";
        confidence = typeof result.data.confidence === "number" ? result.data.confidence : 0;
        lines = (result.data.blocks || []).flatMap((block) =>
          block.paragraphs.flatMap((paragraph) =>
            paragraph.lines
              .filter((line) => line.text.trim() && line.bbox.x1 > line.bbox.x0 && line.bbox.y1 > line.bbox.y0)
              .map((line) => ({
                text: line.text.trim(),
                confidence: line.confidence,
                bbox: { ...line.bbox },
              })),
          ),
        );
      } finally {
        progressSink = null;
      }
      if (ctx.isCancelled()) throw new CancelledError();
      results.push({ pageNumber: image.pageNumber, text, confidence, lines });
      await ctx.tick((i + 1) / total, `已完成第 ${image.pageNumber + 1} 页`);
    }
    return { results };
  },

  async release() {
    if (cached) {
      try {
        await cached.worker.terminate();
      } catch {
        // ignore
      }
      cached = null;
    }
    return { ok: true };
  },
});
