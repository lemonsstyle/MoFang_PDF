import { createWorker, type Worker as TesseractWorker } from "tesseract.js";
import { CancelledError, serveWorker } from "../lib/rpc";
import { installWorkerNetMonitor } from "../lib/workerNet";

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
    workerPath: "/tesseract/worker.min.js",
    corePath: "/tesseract/tesseract-core-simd-lstm.wasm.js",
    langPath: "/tessdata",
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
    const worker = await getTesseract(payload.langs || "eng");
    const results: { pageNumber: number; text: string; confidence: number }[] = [];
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
      try {
        const result = await worker.recognize(image.blob);
        text = result.data.text || "";
        confidence = typeof result.data.confidence === "number" ? result.data.confidence : 0;
      } finally {
        progressSink = null;
      }
      if (ctx.isCancelled()) throw new CancelledError();
      results.push({ pageNumber: image.pageNumber, text, confidence });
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
