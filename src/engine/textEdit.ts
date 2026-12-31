import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { AppError } from "../lib/rpc";
import type { StandardFontName, TextBounds } from "../lib/types";
import { loadPdf, savePdf } from "./pdfOps";
import { removeTextInRegions, viewportRectToUserBounds } from "./contentStream";
import { drawViewText, getPageGeometry, viewToUser } from "./pageGeometry";

export type TextEditFontKey = "sans" | "sans-bold" | "serif" | "serif-bold";

export interface TextEditSpec {
  /** 0-based page index. */
  pageNumber: number;
  mode?: "replace" | "insert";
  /** Original text run bounds in PDF.js viewport coordinates (scale 1, y down). */
  bounds: TextBounds;
  /** Baseline anchor x in viewport coordinates. */
  anchorX: number;
  /** Baseline y in viewport coordinates. */
  baselineY: number;
  originalText: string;
  newText: string;
  fontKey: TextEditFontKey;
  /** Original standard PDF font to reuse when its encoding covers the replacement. */
  standardFont?: StandardFontName;
  embeddedFontId?: string;
  /** Visual font size in points. */
  fontSize: number;
  /** Optional explicit size (otherwise uses fontSize and auto-fit). */
  customFontSize?: number;
  color: { r: number; g: number; b: number };
  /** Colour used for fallback cover rectangle when object-level removal fails. */
  coverColor: { r: number; g: number; b: number };
  autoShrink: boolean;
  wrap: boolean;
  align: "left" | "center" | "right";
  /** PDF.js viewport transform and visible page size at scale 1. */
  viewportTransform: [number, number, number, number, number, number];
  pageViewWidth: number;
  pageViewHeight: number;
  pageRotation: number;
}

export interface TextEditResult {
  index: number;
  page: number;
  mode: "insert" | "object" | "cover" | "failed";
  message?: string;
  lines: string[];
  fontSize: number;
  fontName?: string;
  fontSource?: "embedded" | "standard" | "fallback";
}

export interface ApplyTextEditsResult {
  bytes: Uint8Array;
  results: TextEditResult[];
  removedOps: number;
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    if (paragraph === "") {
      lines.push("");
      continue;
    }
    if (font.widthOfTextAtSize(paragraph, size) <= maxWidth) {
      lines.push(paragraph);
      continue;
    }
    let current = "";
    let lastBreak = -1;
    for (let i = 0; i < paragraph.length; i++) {
      const ch = paragraph[i];
      const candidate = current + ch;
      if (font.widthOfTextAtSize(candidate, size) > maxWidth && current.length > 0) {
        // Prefer breaking at the last space for Latin sentences.
        if (lastBreak > 0 && /[A-Za-z0-9]/.test(ch) && /[A-Za-z0-9]/.test(paragraph[lastBreak - 1] || "")) {
          lines.push(current.slice(0, lastBreak).trimEnd());
          current = current.slice(lastBreak) + ch;
        } else {
          lines.push(current);
          current = ch;
        }
        lastBreak = -1;
      } else {
        current = candidate;
      }
      if (ch === " ") lastBreak = current.length;
    }
    if (current) lines.push(current);
  }
  return lines.length > 0 ? lines : [""];
}

function applyOpacity() {
  return 1;
}

export async function applyTextEdits(
  pdfBytes: Uint8Array,
  edits: TextEditSpec[],
  fontBytes: Partial<Record<TextEditFontKey, Uint8Array>>,
  originalFonts: Record<string, Uint8Array> = {},
): Promise<ApplyTextEditsResult> {
  if (edits.length === 0) throw new AppError("还没有任何文字修改。", "NO_EDITS");
  const doc = await loadPdf(pdfBytes);
  doc.registerFontkit(fontkit);
  const pages = doc.getPages();
  const results: TextEditResult[] = new Array(edits.length);
  let removedOpsTotal = 0;

  // Group edits by page
  const byPage = new Map<number, number[]>();
  edits.forEach((edit, index) => {
    const list = byPage.get(edit.pageNumber) ?? [];
    list.push(index);
    byPage.set(edit.pageNumber, list);
  });

  const embedded = new Map<string, PDFFont>();
  const getFont = async (
    edit: TextEditSpec,
  ): Promise<{ font: PDFFont; source: "embedded" | "standard" | "fallback" }> => {
    const original = edit.embeddedFontId ? originalFonts[edit.embeddedFontId] : undefined;
    if (original) {
      const cacheKey = `embedded:${edit.embeddedFontId}`;
      try {
        const metrics = fontkit.create(original) as any;
        for (const char of edit.newText) {
          const codePoint = char.codePointAt(0)!;
          if (codePoint > 0x1f && !metrics.hasGlyphForCodePoint(codePoint)) {
            throw new Error("原字体不包含新文字中的全部字符");
          }
        }
        let font = embedded.get(cacheKey);
        if (!font) {
          font = await doc.embedFont(original, { subset: true });
          embedded.set(cacheKey, font);
        }
        font.encodeText(edit.newText);
        return { font, source: "embedded" };
      } catch {
        // Stripped subsets and newly uncovered glyphs require a fallback font.
      }
    }
    if (edit.standardFont) {
      const standard = edit.standardFont as StandardFonts;
      const cacheKey = `standard:${standard}`;
      let font = embedded.get(cacheKey);
      if (!font) {
        font = await doc.embedFont(standard);
        embedded.set(cacheKey, font);
      }
      try {
        font.encodeText(edit.newText);
        return { font, source: "standard" };
      } catch {
        // The original font may not cover CJK or other newly inserted glyphs.
      }
    }
    if (embedded.has(edit.fontKey)) return { font: embedded.get(edit.fontKey)!, source: "fallback" };
    const bytes = fontBytes[edit.fontKey];
    if (!bytes) throw new AppError("缺少可嵌入的中文字体资源。", "FONT_MISSING");
    const font = await doc.embedFont(bytes, { subset: true });
    embedded.set(edit.fontKey, font);
    return { font, source: "fallback" };
  };

  const removalByPage = new Map<number, {
    indices: number[];
    removed: Map<number, boolean>;
    supported: boolean;
    reason?: string;
  }>();
  for (const [pageNumber, indices] of byPage.entries()) {
    const page = pages[pageNumber];
    if (!page) continue;
    const replaceIndices = indices.filter((i) => edits[i].mode !== "insert");
    const targets = replaceIndices.map((i) => {
      const edit = edits[i];
      return viewportRectToUserBounds(edit.viewportTransform, edit.bounds);
    });
    const report = replaceIndices.length > 0
      ? removeTextInRegions(doc, page, targets)
      : { supported: true, removedOps: 0, removed: [], reason: undefined };
    removedOpsTotal += report.removedOps;
    removalByPage.set(pageNumber, {
      indices,
      removed: new Map(replaceIndices.map((index, k) => [index, report.removed[k]])),
      supported: report.supported,
      reason: report.reason,
    });
  }

  for (const [pageNumber, removal] of removalByPage.entries()) {
    const { indices } = removal;
    const page = pages[pageNumber];
    if (!page) {
      for (const i of indices) {
        results[i] = {
          index: i,
          page: pageNumber,
          mode: "failed",
          message: "页面不存在",
          lines: [],
          fontSize: edits[i].fontSize,
        };
      }
      continue;
    }
    const g = getPageGeometry(page);
    const viewH = edits[indices[0]].pageViewHeight;

    for (let k = 0; k < indices.length; k++) {
      const editIndex = indices[k];
      const edit = edits[editIndex];
      const inserting = edit.mode === "insert";
      const objectRemoved = !inserting && removal.supported && removal.removed.get(editIndex);
      let mode: TextEditResult["mode"] = inserting ? "insert" : objectRemoved ? "object" : "cover";
      const messages: string[] = [];
      if (!inserting && !objectRemoved) {
        if (!removal.supported && removal.reason) messages.push(`对象级移除不可用（${removal.reason}），已回退为背景覆盖`);
        else messages.push("未能完整移除原文字算子，已回退为背景覆盖");
        // Draw cover rectangle in visible coords mapped to user-space axis-aligned rect
        const vx0 = edit.bounds.x0;
        const vx1 = edit.bounds.x1;
        const vy0 = viewH - edit.bounds.y1; // bottom in y-up visible coords
        const vy1 = viewH - edit.bounds.y0; // top
        const corners = [
          viewToUser(g, vx0, vy0),
          viewToUser(g, vx1, vy0),
          viewToUser(g, vx1, vy1),
          viewToUser(g, vx0, vy1),
        ];
        const minX = Math.min(...corners.map((p) => p.x));
        const maxX = Math.max(...corners.map((p) => p.x));
        const minY = Math.min(...corners.map((p) => p.y));
        const maxY = Math.max(...corners.map((p) => p.y));
        page.drawRectangle({
          x: minX,
          y: minY,
          width: Math.max(0.5, maxX - minX),
          height: Math.max(0.5, maxY - minY),
          color: rgb(edit.coverColor.r, edit.coverColor.g, edit.coverColor.b),
          opacity: 1,
        });
      }

      const text = edit.newText ?? "";
      if (text.trim().length === 0) {
        results[editIndex] = {
          index: editIndex,
          page: pageNumber,
          mode,
          message: messages.join(" "),
          lines: [],
          fontSize: edit.fontSize,
        };
        continue;
      }

      try {
        const { font, source: fontSource } = await getFont(edit);
        let size = edit.customFontSize && edit.customFontSize > 0 ? edit.customFontSize : edit.fontSize;
        const availWidth = Math.max(4, edit.bounds.x1 - edit.bounds.x0);
        let lines: string[];

        if (edit.wrap) {
          lines = wrapText(text, font, size, availWidth);
          if (edit.autoShrink) {
            let guard = 0;
            while (
              guard++ < 8 &&
              lines.some((line) => font.widthOfTextAtSize(line, size) > availWidth + 0.5) &&
              size > 4
            ) {
              size = Math.max(4, size * 0.92);
              lines = wrapText(text, font, size, availWidth);
            }
          }
        } else {
          lines = text.split(/\r?\n/).filter((l, i, arr) => !(l === "" && arr.length > 1 && i === arr.length - 1));
          if (lines.length === 0) lines = [""];
          if (edit.autoShrink) {
            const widest = Math.max(...lines.map((l) => font.widthOfTextAtSize(l, size)));
            if (widest > availWidth && widest > 0) {
              size = Math.max(4, (size * availWidth) / widest);
            }
          }
        }

        const lineHeight = size * 1.28;
        const drawLines = lines.length > 0 ? lines : [""];
        for (let li = 0; li < drawLines.length; li++) {
          const line = drawLines[li];
          if (!line) continue;
          const lineWidth = font.widthOfTextAtSize(line, size);
          let x = edit.anchorX;
          if (edit.align === "center") x = edit.bounds.x0 + (availWidth - lineWidth) / 2;
          else if (edit.align === "right") x = edit.bounds.x1 - lineWidth;
          const baselineViewY = edit.baselineY + li * lineHeight;
          // viewport (y down) -> visible (y up bottom-left)
          const vx = x;
          const vy = viewH - baselineViewY;
          drawViewText(page, g, {
            text: line,
            font,
            size,
            color: edit.color,
            opacity: applyOpacity(),
            x: vx,
            y: vy,
          });
        }
        const overflow = drawLines.some((line) => font.widthOfTextAtSize(line, size) > availWidth + 0.5);
        if (overflow) messages.push("新文字仍超出原行宽，可能与其他内容重叠");
        results[editIndex] = {
          index: editIndex,
          page: pageNumber,
          mode,
          message: messages.join(" · ") || undefined,
          lines: drawLines,
          fontSize: Math.round(size * 100) / 100,
          fontName: font.name,
          fontSource,
        };
      } catch (error) {
        if (error instanceof AppError) throw error;
        results[editIndex] = {
          index: editIndex,
          page: pageNumber,
          mode: "failed",
          message: error instanceof Error ? error.message : "写入新文字失败",
          lines: [],
          fontSize: edit.fontSize,
        };
      }
    }
  }

  return { bytes: await savePdf(doc), results, removedOps: removedOpsTotal };
}
