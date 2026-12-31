import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { AppError, CancelledError } from "../lib/rpc";
import type { PageTextData, PageTextItem, TextFontStyle } from "../lib/types";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type Matrix6 = [number, number, number, number, number, number];

function mul(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

export interface ExtractTextOptions {
  pages?: number[];
  password?: string;
  onProgress?: (value: number, stage?: string) => void;
  isCancelled?: () => boolean;
  yieldFn?: () => Promise<void>;
}

export async function extractPdfText(
  bytes: Uint8Array,
  options: ExtractTextOptions = {},
): Promise<PageTextData[]> {
  let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;
  try {
    loadingTask = pdfjsLib.getDocument({
      data: bytes.slice(),
      password: options.password,
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    });
    const doc = await loadingTask.promise;
    const total = doc.numPages;
    const indices = options.pages ?? Array.from({ length: total }, (_, i) => i);
    const pages: PageTextData[] = [];

    for (let k = 0; k < indices.length; k++) {
      if (options.isCancelled?.()) throw new CancelledError();
      const pageNumber = indices[k];
      if (pageNumber < 0 || pageNumber >= total) continue;
      const page = await doc.getPage(pageNumber + 1);
      try {
        const viewport = page.getViewport({ scale: 1 });
        const transform = viewport.transform as Matrix6;
        const content = await page.getTextContent();
        const items: PageTextItem[] = [];
        const seen = new Set<string>();
        for (const raw of content.items as any[]) {
          if (!raw || typeof raw.str !== "string" || raw.str.length === 0) continue;
          const tx = mul(raw.transform as Matrix6, transform);
          const fontSize = Math.abs(raw.height) || Math.hypot(tx[2], tx[3]) || 12;
          const width = typeof raw.width === "number" ? raw.width : 0;
          const item: PageTextItem = {
            str: raw.str,
            x: tx[4],
            y: tx[5],
            width: width > 0 ? width : raw.str.length * fontSize * 0.5,
            height: fontSize,
            fontSize,
            fontName: raw.fontName || "",
            hasEOL: !!raw.hasEOL,
            direction: raw.dir === "rtl" ? "rtl" : "ltr",
          };
          const key = [
            item.str,
            item.x.toFixed(3),
            item.y.toFixed(3),
            item.width.toFixed(3),
            item.height.toFixed(3),
            item.fontName,
          ].join(":");
          if (seen.has(key)) continue;
          seen.add(key);
          items.push(item);
        }
        const styles: Record<string, TextFontStyle> = {};
        for (const [key, value] of Object.entries(content.styles || {})) {
          const style = value as any;
          styles[key] = {
            fontFamily: style.fontFamily,
            ascent: style.ascent,
            descent: style.descent,
            vertical: style.vertical,
          };
        }
        pages.push({
          pageNumber,
          width: viewport.width,
          height: viewport.height,
          rotation: ((viewport.rotation % 360) + 360) % 360,
          items,
          styles,
          viewportTransform: transform,
        });
      } finally {
        page.cleanup();
      }
      options.onProgress?.((k + 1) / indices.length, "提取文本与坐标");
      if (options.yieldFn) await options.yieldFn();
    }
    await loadingTask.destroy();
    loadingTask = null;
    return pages;
  } catch (error: any) {
    if (loadingTask) {
      try {
        await loadingTask.destroy();
      } catch {
        // ignore
      }
    }
    if (error?.name === "PasswordException" || /password/i.test(String(error?.message || ""))) {
      throw new AppError("这份 PDF 已加密，请提供打开密码。", "PASSWORD_REQUIRED");
    }
    if (error?.name === "AbortError") throw error;
    throw new AppError(
      `无法解析 PDF 文本：${error?.message || "文件可能已损坏"}`,
      "TEXT_EXTRACT_FAILED",
    );
  }
}
