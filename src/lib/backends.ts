import { WorkerClient, type CallOptions } from "./rpc";
import type { OcrPageResult, PageTextData } from "./types";

function spawn(name: string, factory: () => Worker): WorkerClient {
  return new WorkerClient(factory, name);
}

export const pdfiumClient = spawn(
  "pdfium",
  () => new Worker(new URL("../workers/pdfium.worker.ts", import.meta.url), { type: "module", name: "pdfium" }),
);

export const convertClient = spawn(
  "convert",
  () => new Worker(new URL("../workers/convert.worker.ts", import.meta.url), { type: "module", name: "convert" }),
);

export const textClient = spawn(
  "text",
  () => new Worker(new URL("../workers/text.worker.ts", import.meta.url), { type: "module", name: "text" }),
);

export const ocrClient = spawn(
  "ocr",
  () => new Worker(new URL("../workers/ocr.worker.ts", import.meta.url), { type: "module", name: "ocr" }),
);

export function convertCall<T = unknown>(op: string, payload: unknown, options?: CallOptions): Promise<T> {
  return convertClient.call<T>(op, payload, options);
}

export interface PdfiumOpenResult {
  docId: string;
  pageCount: number;
  sizes: { width: number; height: number }[];
}

export interface PdfiumRenderResult {
  width: number;
  height: number;
  blob?: Blob;
  buffer?: ArrayBuffer;
}

/** Convenience session around one document held in the PDFium worker. */
export class PdfiumSession {
  private docId: string | null = null;
  private opening: Promise<PdfiumOpenResult> | null = null;
  private closeRequested = false;
  info: PdfiumOpenResult | null = null;

  constructor(private readonly bytes: Uint8Array, private readonly password?: string, private readonly lazySizes = false) {}

  async open(signal?: AbortSignal): Promise<PdfiumOpenResult> {
    if (this.info) return this.info;
    if (!this.opening) {
      const copy = this.bytes.slice();
      this.opening = pdfiumClient
        .call<PdfiumOpenResult>(
          "open",
          { bytes: copy.buffer, password: this.password, lazySizes: this.lazySizes },
          { signal },
        )
        .then((result) => {
          this.docId = result.docId;
          this.info = result;
          return result;
        });
    }
    return this.opening;
  }

  async render(
    pageIndex: number,
    options: {
      scale: number;
      format?: "png" | "jpeg" | "webp" | "raw";
      quality?: number;
      renderFormFields?: boolean;
      signal?: AbortSignal;
      onProgress?: (value: number, stage?: string) => void;
    },
  ): Promise<PdfiumRenderResult> {
    const info = await this.open(options.signal);
    const docId = this.docId;
    if (!docId) throw new Error("文档尚未打开");
    return pdfiumClient.call<PdfiumRenderResult>(
      "render",
      {
        docId,
        pageIndex,
        scale: options.scale,
        format: options.format ?? "jpeg",
        quality: options.quality,
        renderFormFields: options.renderFormFields,
      },
      {
        signal: options.signal,
        onProgress: options.onProgress,
      },
    );
  }

  async close(): Promise<void> {
    if (this.closeRequested) return;
    this.closeRequested = true;
    const docId = this.docId;
    const opening = this.opening;
    this.docId = null;
    this.info = null;
    this.opening = null;
    try {
      if (docId) {
        await pdfiumClient.call("close", { docId });
      } else if (opening) {
        const opened = await opening;
        await pdfiumClient.call("close", { docId: opened.docId }).catch(() => {});
      }
    } catch {
      // ignore
    }
  }
}

export async function extractText(
  bytes: Uint8Array,
  options: {
    signal?: AbortSignal;
    pages?: number[];
    password?: string;
    onProgress?: (value: number, stage?: string) => void;
  } = {},
): Promise<PageTextData[]> {
  const copy = bytes.slice();
  return textClient.call<PageTextData[]>(
    "extractText",
    { bytes: copy.buffer, pages: options.pages, password: options.password },
    { signal: options.signal, onProgress: options.onProgress },
  );
}

export async function recognizeImages(
  images: { pageNumber: number; blob: Blob }[],
  langs: string,
  options: { signal?: AbortSignal; onProgress?: (value: number, stage?: string) => void } = {},
): Promise<{ results: OcrPageResult[] }> {
  return ocrClient.call("recognize", { images, langs }, options);
}

export function cancelAllWorkers(): void {
  pdfiumClient.terminate();
  convertClient.terminate();
  textClient.terminate();
  ocrClient.terminate();
}
