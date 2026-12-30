import { serveWorker } from "../lib/rpc";
import { extractPdfText } from "../engine/pdfText";

serveWorker({
  async extractText(
    payload: { bytes: ArrayBuffer; pages?: number[]; password?: string },
    ctx,
  ) {
    return await extractPdfText(new Uint8Array(payload.bytes), {
      pages: payload.pages,
      password: payload.password,
      onProgress: (value, stage) => ctx.progress(value, stage),
      isCancelled: () => ctx.isCancelled(),
      yieldFn: async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      },
    });
  },
});
