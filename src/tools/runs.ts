import { AppError } from "../lib/rpc";
import { applyNameTemplate, baseName, extensionOf, formatBytes, formatRatio } from "../lib/format";
import { makeTextBlob } from "../lib/download";
import { parsePageRange } from "../lib/range";
import { convertCall, extractText, PdfiumSession, recognizeImages } from "../lib/backends";
import type { JobReport, OutputFile, PageTextData, ToolId, ToolRunInput, ToolRunResult } from "../lib/types";
import { pageToText } from "../engine/textLayout";
import { extractTablesFromPages, textRowsFromPages, type ExtractedTable } from "../engine/tableExtract";
import type { ImageEditSpec, TextEditSpec } from "../engine/textEdit";
import type { XlsxSheet } from "../engine/xlsxWriter";
import type { StampItem } from "../engine/forms";
import type { WatermarkOptions } from "../engine/watermark";
import type { PageNumberOptions } from "../engine/pageNumbers";
import type { ImagesToPdfOptions } from "../engine/imagesToPdf";
import type { MetadataPatch } from "../engine/pdfOps";

const MIME = {
  pdf: "application/pdf",
  png: "image/png",
  jpeg: "image/jpeg",
  txt: "text/plain;charset=utf-8",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip",
};

function cfg<T = any>(config: Record<string, unknown>): T {
  return config as T;
}

function textBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function outputFromBlob(name: string, blob: Blob, extra: Partial<OutputFile> = {}): OutputFile {
  return { name, blob, mime: blob.type || "application/octet-stream", size: blob.size, ...extra };
}

function outputFromBytes(name: string, bytes: Uint8Array, mime: string, extra: Partial<OutputFile> = {}): OutputFile {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mime });
  return { name, blob, mime, size: blob.size, ...extra };
}

function blobFromBytes(bytes: Uint8Array, mime: string): Blob {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: mime });
}

function resolveBase(template: string | undefined, inputName: string, fallback: string): string {
  const tpl = (template || "").trim() || fallback;
  return applyNameTemplate(tpl, inputName, { ext: "" });
}

function fileBytes(file: File): Promise<ArrayBuffer> {
  return file.arrayBuffer();
}

function requireFile(input: ToolRunInput): File {
  const file = input.files[0];
  if (!file) throw new AppError("请先选择一个文件。", "NO_INPUT");
  return file;
}

function mimeOf(file: File): string {
  if (file.type) return file.type;
  const ext = extensionOf(file.name);
  const map: Record<string, string> = {
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    bmp: "image/bmp",
  };
  return map[ext] || "application/octet-stream";
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = (hex || "").replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return { r: 0.45, g: 0.45, b: 0.45 };
  return {
    r: parseInt(clean.slice(0, 2), 16) / 255,
    g: parseInt(clean.slice(2, 4), 16) / 255,
    b: parseInt(clean.slice(4, 6), 16) / 255,
  };
}

function scannedPagesOf(pages: PageTextData[]): number[] {
  return pages.filter((p) => p.items.length === 0).map((p) => p.pageNumber + 1);
}

/* ------------------------------- merge ------------------------------- */

async function runMerge({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  if (files.length < 2) throw new AppError("请至少添加两份 PDF 进行合并。", "NO_INPUT");
  ctx.progress(0.1, "读取文件");
  const buffers: ArrayBuffer[] = [];
  for (let i = 0; i < files.length; i++) {
    buffers.push(await fileBytes(files[i]));
    ctx.progress(0.1 + 0.2 * ((i + 1) / files.length), `读取 ${files[i].name}`);
  }
  const result = await convertCall<{
    bytes: Uint8Array;
    pages: number;
    perSource: { name: string; pages: number }[];
  }>(
    "pdf.merge",
    { sources: files.map((f, i) => ({ name: f.name, bytes: buffers[i] })) },
    { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.3 + 0.65 * p, s || "合并文档"), transfer: true },
  );
  const name = applyNameTemplate((config as any).outName || "合并文档", files[0].name, { ext: "pdf" });
  const report: JobReport = {
    summary: `已合并 ${files.length} 份文档，共 ${result.pages} 页`,
    stats: [
      { label: "输入文件", value: `${files.length} 份` },
      { label: "总页数", value: `${result.pages} 页` },
      { label: "输出大小", value: formatBytes(result.bytes.byteLength) },
    ],
    notes: result.perSource.map((s) => ({ kind: "info" as const, text: `${s.name} · ${s.pages} 页` })),
  };
  return { outputs: [outputFromBytes(name, result.bytes, MIME.pdf, { pages: result.pages })], report };
}

/* ------------------------------- split ------------------------------- */

async function runSplit({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const bytes = await fileBytes(file);
  ctx.progress(0.15, "解析页面");
  const result = await convertCall<{
    outputs: { bytes: Uint8Array; pageIndices: number[]; label: string }[];
  }>(
    "pdf.split",
    {
      bytes,
      mode: c.mode || "every",
      chunkSize: Number(c.chunkSize) || 1,
      rangeSpec: c.rangeSpec || "",
    },
    { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.15 + 0.8 * p, s || "拆分文档"), transfer: true },
  );
  const base = resolveBase(c.outName, file.name, "{name}");
  const mode = c.mode || "every";
  const outputs: OutputFile[] = result.outputs.map((item) => {
    const suffix = mode === "extract" ? "提取" : item.label;
    const name = `${base}-${suffix}.pdf`;
    return outputFromBytes(name, item.bytes, MIME.pdf, { pages: item.pageIndices.length });
  });
  const report: JobReport = {
    summary: `已拆分为 ${outputs.length} 个 PDF 文件`,
    stats: [
      { label: "输出文件", value: `${outputs.length} 个` },
      { label: "总页数", value: `${result.outputs.reduce((s, o) => s + o.pageIndices.length, 0)} 页` },
    ],
    notes: outputs.slice(0, 12).map((o) => ({ kind: "info" as const, text: `${o.name}（${o.pages} 页）` })),
  };
  return { outputs, report };
}

/* ----------------------------- organize ------------------------------ */

async function runOrganize({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const sources: { name: string; bytes: Uint8Array }[] = (c.sources || []).map((s: any) => ({
    name: s.name,
    bytes: s.bytes instanceof Uint8Array ? s.bytes : new Uint8Array(s.bytes),
  }));
  if (sources.length === 0) {
    const bytes = new Uint8Array(await fileBytes(file));
    sources.push({ name: file.name, bytes });
  }
  const plan: { source: number; page: number; rotation?: number }[] = c.plan || [];
  if (plan.length === 0) throw new AppError("输出不能是空文档，请至少保留一页。", "EMPTY_PLAN");
  ctx.progress(0.2, "重排页面");
  const arrays = sources.map((s) => {
    const copy = new Uint8Array(s.bytes.length);
    copy.set(s.bytes);
    return copy.buffer;
  });
  const result = await convertCall<{ bytes: Uint8Array }>(
    "pdf.organize",
    { sources: arrays.map((bytes) => ({ bytes })), plan },
    { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.2 + 0.75 * p, s || "生成新文档"), transfer: true },
  );
  const name = applyNameTemplate(c.outName || "{name}-整理", file.name, { ext: "pdf" });
  const report: JobReport = {
    summary: `已重新整理为 ${plan.length} 页`,
    stats: [
      { label: "输出页数", value: `${plan.length} 页` },
      { label: "来源文档", value: `${sources.length} 份` },
      { label: "输出大小", value: formatBytes(result.bytes.byteLength) },
    ],
    notes: plan
      .map((item, i) => ({ item, i }))
      .filter(({ item }) => (item.rotation ?? 0) % 360 !== 0)
      .slice(0, 10)
      .map(({ item, i }) => ({
        kind: "info" as const,
        text: `第 ${i + 1} 页旋转 ${((item.rotation ?? 0) + 360) % 360}°`,
      })),
  };
  return { outputs: [outputFromBytes(name, result.bytes, MIME.pdf, { pages: plan.length })], report };
}

/* --------------------------- pdf-to-images --------------------------- */

async function runPdfToImages({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const bytes = new Uint8Array(await fileBytes(file));
  const dpi = Math.max(36, Math.min(600, Number(c.dpi) || 150));
  const format: "png" | "jpeg" = c.format === "png" ? "png" : "jpeg";
  const quality = Math.max(0.3, Math.min(1, Number(c.quality) || 0.92));
  const scale = dpi / 72;
  const session = new PdfiumSession(bytes);
  try {
    const info = await session.open(ctx.signal);
    const pageIndices = parsePageRange(c.pages || "", info.pageCount);
    const total = pageIndices.length;
    const pad = String(info.pageCount).length;
    const basePattern = (c.outName || "{name}-p{page}").trim();
    const hasPageToken = /\{page\}|\{index\}/.test(basePattern);
    const outputs: OutputFile[] = [];
    let firstSize = "";
    for (let i = 0; i < total; i++) {
      if (ctx.signal.aborted) throw new DOMException("Aborted", "AbortError");
      const pageIndex = pageIndices[i];
      const rendered = await session.render(pageIndex, {
        scale,
        format,
        quality,
        signal: ctx.signal,
      });
      if (!rendered.blob) throw new AppError("页面渲染失败。", "RENDER_FAILED");
      let name = basePattern
        .replaceAll("{name}", baseName(file.name))
        .replaceAll("{page}", String(pageIndex + 1).padStart(pad, "0"))
        .replaceAll("{index}", String(i + 1).padStart(pad, "0"));
      if (!hasPageToken && total > 1) name += `-p${String(pageIndex + 1).padStart(pad, "0")}`;
      name = `${name}.${format === "png" ? "png" : "jpg"}`;
      const blob = new Blob([await rendered.blob.arrayBuffer()], {
        type: format === "png" ? "image/png" : "image/jpeg",
      });
      if (i === 0) firstSize = `${rendered.width}×${rendered.height} px`;
      outputs.push(
        outputFromBlob(name, blob, {
          pages: 1,
          previewUrl: i < 24 ? URL.createObjectURL(blob) : undefined,
          note: `${rendered.width}×${rendered.height}`,
        }),
      );
      ctx.progress(0.04 + 0.94 * ((i + 1) / total), `渲染第 ${i + 1} / ${total} 页`);
    }
    const totalSize = outputs.reduce((s, o) => s + o.size, 0);
    const report: JobReport = {
      summary: `已导出 ${total} 张 ${format.toUpperCase()} 图片`,
      stats: [
        { label: "图片数量", value: `${total} 张` },
        { label: "格式 / DPI", value: `${format.toUpperCase()} · ${dpi} DPI` },
        { label: "输出尺寸", value: firstSize || "—" },
        { label: "总大小", value: formatBytes(totalSize) },
      ],
    };
    return { outputs, report };
  } finally {
    void session.close();
  }
}

/* --------------------------- images-to-pdf --------------------------- */

async function runImagesToPdf({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  if (files.length === 0) throw new AppError("请至少添加一张图片。", "NO_INPUT");
  const c = cfg(config);
  ctx.progress(0.08, "读取图片");
  const images: { name: string; bytes: ArrayBuffer; mime: string }[] = [];
  for (let i = 0; i < files.length; i++) {
    images.push({ name: files[i].name, bytes: await fileBytes(files[i]), mime: mimeOf(files[i]) });
    ctx.progress(0.08 + 0.2 * ((i + 1) / files.length), `读取 ${files[i].name}`);
  }
  const options: ImagesToPdfOptions = {
    pageSize: c.pageSize === "a4" || c.pageSize === "letter" ? c.pageSize : "auto",
    orientation: c.orientation === "portrait" || c.orientation === "landscape" ? c.orientation : "auto",
    margin: Math.max(0, Math.min(144, Number(c.margin) || 0)),
    fit: c.fit === "cover" || c.fit === "stretch" ? c.fit : "contain",
    jpegQuality: 0.92,
  };
  const result = await convertCall<{ bytes: Uint8Array; pages: number; notes: string[] }>(
    "images.toPdf",
    { images, options },
    { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.28 + 0.66 * p, s || "生成 PDF"), transfer: true },
  );
  const name = applyNameTemplate(c.outName || "{name}-图片合并", files[0].name, { ext: "pdf" });
  const report: JobReport = {
    summary: `已将 ${files.length} 张图片合成 ${result.pages} 页 PDF`,
    stats: [
      { label: "图片数量", value: `${files.length} 张` },
      { label: "PDF 页数", value: `${result.pages} 页` },
      { label: "输出大小", value: formatBytes(result.bytes.byteLength) },
      { label: "纸张", value: options.pageSize === "auto" ? "跟随图片" : options.pageSize.toUpperCase() },
    ],
    notes: result.notes.map((text) => ({ kind: "info" as const, text })),
  };
  return { outputs: [outputFromBytes(name, result.bytes, MIME.pdf, { pages: result.pages })], report };
}

/* ------------------------------ pdf-to-txt --------------------------- */

async function runPdfToTxt({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const bytes = new Uint8Array(await fileBytes(file));
  const pages = await extractText(bytes, {
    signal: ctx.signal,
    password: c.password || undefined,
    onProgress: (p, s) => ctx.progress(0.03 + 0.8 * p, s || "提取文本"),
  });
  if (pages.length === 0) throw new AppError("PDF 中没有页面。", "EMPTY_PDF");
  const summaries = pages.map((page) => pageToText(page));
  const scanned = scannedPagesOf(pages);
  const nonEmpty = summaries.filter((s) => s.text.trim().length > 0).length;
  if (nonEmpty === 0) {
    throw new AppError("这份 PDF 没有可提取的文字（可能是扫描件），请先使用「OCR 识别」。", "NO_TEXT");
  }
  const markers = c.pageMarkers !== false;
  let text: string;
  if (markers && pages.length > 1) {
    text = pages
      .map((page, i) => `── 第 ${page.pageNumber + 1} 页 ──\n${summaries[i].text}`)
      .join("\n\n");
  } else {
    text = summaries.map((s) => s.text).join("\n\n");
  }
  text = text.replace(/\n{3,}/g, "\n\n").trim() + "\n";
  const blob = makeTextBlob(text, true);
  const name = applyNameTemplate(c.outName || "{name}", file.name, { ext: "txt" });
  const multiColumnPages = summaries.filter((s) => s.columns > 1).length;
  const report: JobReport = {
    summary: `已提取 ${pages.length} 页文本，共 ${text.length.toLocaleString()} 个字符`,
    stats: [
      { label: "页数", value: `${pages.length} 页` },
      { label: "字符数", value: text.length.toLocaleString() },
      { label: "有文字页", value: `${nonEmpty} / ${pages.length}` },
      ...(multiColumnPages > 0 ? [{ label: "分栏页", value: `${multiColumnPages} 页` }] : []),
    ],
    notes: scanned.length > 0
      ? [{ kind: "warn", text: `第 ${scanned.slice(0, 8).join("、")}${scanned.length > 8 ? " 等" : ""} 页没有文字层，可能是扫描页，建议使用 OCR 识别。` }]
      : [],
  };
  ctx.progress(0.98, "写入文本文件");
  return { outputs: [outputFromBlob(name, blob)], report };
}

/* ------------------------------ pdf-to-docx -------------------------- */

const DOCX_ERROR_CODES = new Set([
  "empty",
  "not-pdf",
  "corrupt",
  "password",
  "wrong-password",
  "encrypted",
  "no-pages",
  "range",
  "no-text",
  "unreadable",
]);

async function runPdfToDocx({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const bytes = new Uint8Array(await fileBytes(file));
  const options = {
    mode: c.mode === "plain" ? ("plain" as const) : ("layout" as const),
    images: c.images !== false,
    headersFooters: (["word", "text", "remove"].includes(c.headersFooters) ? c.headersFooters : "word") as "word" | "text" | "remove",
    pageBreaks: (["auto", "all", "none"].includes(c.pageBreaks) ? c.pageBreaks : "auto") as "auto" | "all" | "none",
    pages: typeof c.pages === "string" && c.pages.trim() ? c.pages.trim() : undefined,
    password: c.password || undefined,
  };
  const convert = async (ocr?: [number, string][], progressBase = 0.04, progressSpan = 0.58, stage = "重建文档结构") => {
    return convertCall<{ docx: Uint8Array; report: Record<string, any>; mime: string }>(
      "docx.convert",
      { bytes: bytes.slice().buffer, options, ocr },
      { signal: ctx.signal, onProgress: (p, s) => ctx.progress(progressBase + progressSpan * p, stage), transfer: true },
    );
  };
  let result: { docx: Uint8Array; report: any; mime: string };
  try {
    result = await convert();
  } catch (error) {
    throw error;
  }
  let reportData = result.report || {};
  let ocrCount = 0;
  const scannedPages: number[] = Array.isArray(reportData.scanned) ? reportData.scanned : [];
  if (c.ocrScanned && scannedPages.length > 0) {
    ctx.progress(0.62, "渲染扫描页");
    const session = new PdfiumSession(bytes);
    try {
      await session.open(ctx.signal);
      const blobs: { pageNumber: number; blob: Blob }[] = [];
      for (let i = 0; i < scannedPages.length; i++) {
        if (ctx.signal.aborted) throw new DOMException("Aborted", "AbortError");
        const pageIndex = scannedPages[i] - 1;
        const rendered = await session.render(pageIndex, {
          scale: 2.78,
          format: "png",
          signal: ctx.signal,
        });
        if (rendered.blob) blobs.push({ pageNumber: pageIndex, blob: rendered.blob });
        ctx.progress(0.62 + 0.06 * ((i + 1) / scannedPages.length), `渲染第 ${pageIndex + 1} 页（${i + 1}/${scannedPages.length}）`);
      }
      const ocr = await recognizeImages(blobs, "chi_sim+eng", {
        signal: ctx.signal,
        onProgress: (p, s) => ctx.progress(0.68 + 0.17 * p, s || "OCR 识别扫描页"),
      });
      const ocrEntries: [number, string][] = ocr.results.map((r) => [r.pageNumber + 1, r.text || ""]);
      ocrCount = ocrEntries.length;
      void reportData;
      const second = await convert(ocrEntries, 0.86, 0.12, "合并 OCR 文本");
      result = second;
      reportData = second.report || {};
    } finally {
      void session.close();
    }
  }
  const name = applyNameTemplate(c.outName || "{name}", file.name, { ext: "docx" });
  const scannedAfter: number[] = Array.isArray(reportData.scanned) ? reportData.scanned : [];
  const recognized: number[] = Array.isArray(reportData.recognized) ? reportData.recognized : [];
  const stats = [
    { label: "页数", value: `${reportData.pages ?? "—"} 页` },
    { label: "文字", value: `${reportData.words ?? "—"} 词` },
    { label: "标题", value: `${reportData.headings ?? 0}` },
    { label: "表格", value: `${reportData.tables ?? 0}` },
    { label: "图片", value: `${reportData.images ?? 0}` },
    ...(reportData.links ? [{ label: "链接", value: `${reportData.links}` }] : []),
    ...(scannedAfter.length > 0 ? [{ label: "扫描页", value: `${scannedAfter.length} 页` }] : []),
    ...(recognized.length > 0 ? [{ label: "OCR 识别", value: `${recognized.length} 页` }] : []),
  ];
  const notes: JobReport["notes"] = [];
  if (scannedAfter.length > 0 && recognized.length === 0) {
    notes.push({
      kind: "warn",
      text: `第 ${scannedAfter.slice(0, 8).join("、")}${scannedAfter.length > 8 ? " 等" : ""} 页没有文字层。勾选「扫描页自动 OCR」可生成可编辑文字。`,
    });
  }
  if (recognized.length > 0) {
    notes.push({ kind: "success", text: `${recognized.length} 页扫描页已通过本机 OCR 转为文字。` });
  }
  if ((reportData.lostGlyphs ?? 0) > 0) {
    notes.push({ kind: "warn", text: `有 ${reportData.lostGlyphs} 个字形缺少字符映射，可能显示为空缺或方框。` });
  }
  if ((reportData.clippedGlyphs ?? 0) > 0) {
    notes.push({ kind: "info", text: `已忽略 ${reportData.clippedGlyphs} 个被裁剪区域遮住的隐藏字符。` });
  }
  if ((reportData.skippedImages ?? 0) > 0) {
    notes.push({ kind: "warn", text: `${reportData.skippedImages} 张图片使用了不支持的压缩格式，未嵌入 Word。` });
  }
  if ((reportData.tables ?? 0) > 0) notes.push({ kind: "info", text: `已重建 ${reportData.tables} 个表格结构。` });
  if ((reportData.columns ?? 0) > 0) notes.push({ kind: "info", text: `检测到分栏版面（${reportData.columns} 栏），已按栏顺序重排。` });
  void ocrCount;
  const report: JobReport = {
    summary: `已重建为 Word 文档：${reportData.pages ?? "—"} 页、${reportData.tables ?? 0} 个表格、${reportData.images ?? 0} 张图片`,
    stats,
    notes,
  };
  ctx.progress(0.99, "写入 Word 文件");
  return {
    outputs: [outputFromBytes(name, result.docx, MIME.docx, { pages: reportData.pages })],
    report,
  };
}

/* ------------------------------ pdf-to-xlsx -------------------------- */

async function runPdfToXlsx({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const bytes = new Uint8Array(await fileBytes(file));
  const pages = await extractText(bytes, {
    signal: ctx.signal,
    onProgress: (p, s) => ctx.progress(0.03 + 0.62 * p, s || "分析版面"),
  });
  ctx.progress(0.68, "识别表格结构");
  const tables = extractTablesFromPages(pages);
  const scanned = scannedPagesOf(pages);
  let sheets: XlsxSheet[] = [];
  let fallbackUsed = false;
  if (tables.length === 0) {
    if (c.textFallback === false) {
      throw new AppError("没有检测到表格结构。可勾选「无表格时导出为文本行」再试，或检查 PDF 是否为扫描件。", "NO_TABLES");
    }
    fallbackUsed = true;
    const rows = textRowsFromPages(pages);
    if (rows.length <= 1) {
      throw new AppError("这份 PDF 没有可提取的文字（可能是扫描件），请先使用 OCR 识别。", "NO_TEXT");
    }
    sheets = [{ name: "文本内容", rows, freezeHeader: false }];
  } else {
    sheets = tables.map((table, i) => ({
      name: `P${table.page + 1} 表${i + 1}`,
      rows: table.rows,
      freezeHeader: table.hasHeader,
    }));
  }
  ctx.progress(0.76, "写入 Excel 工作簿");
  const result = await convertCall<{ bytes: Uint8Array }>(
    "xlsx.build",
    { sheets, autoNumber: true },
    { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.76 + 0.2 * p, s || "写入工作簿"), transfer: false },
  );
  const name = applyNameTemplate(c.outName || "{name}", file.name, { ext: "xlsx" });
  const totalRows = tables.reduce((s, t) => s + t.rows.length, 0);
  const report: JobReport = {
    summary: fallbackUsed
      ? "未检测到明确表格，已按版面文本行导出"
      : `已识别并重建 ${tables.length} 个表格，共 ${totalRows} 行`,
    stats: fallbackUsed
      ? [
          { label: "工作表", value: "1 个（文本行）" },
          { label: "文本行", value: `${sheets[0].rows.length} 行` },
        ]
      : [
          { label: "表格数量", value: `${tables.length} 个` },
          { label: "总行数", value: `${totalRows} 行` },
          { label: "列数", value: `${Math.max(...tables.map((t) => t.columns))} 列` },
        ],
    notes: [
      ...(fallbackUsed
        ? [{ kind: "warn" as const, text: "表格识别依赖文字坐标与列对齐，无边框/复杂合并单元格可能需要手动调整。" }]
        : [{ kind: "info" as const, text: "表格由文字坐标启发式重建，导出后请核对合并单元格与数字格式。" }]),
      ...(scanned.length > 0
        ? [{ kind: "warn" as const, text: `第 ${scanned.slice(0, 8).join("、")}${scanned.length > 8 ? " 等" : ""} 页没有文字层，未参与表格识别。` }]
        : []),
    ],
    data: { tables: tables.slice(0, 3) as ExtractedTable[], tableCount: tables.length, fallbackUsed },
  };
  return { outputs: [outputFromBytes(name, result.bytes, MIME.xlsx)], report };
}

/* --------------------------------- ocr ------------------------------- */

async function runOcr({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const bytes = new Uint8Array(await fileBytes(file));
  const langs: string = ["chi_sim+eng", "eng", "chi_sim"].includes(c.langs) ? c.langs : "chi_sim+eng";
  const dpi = Math.max(120, Math.min(400, Number(c.dpi) || 200));
  const format: "txt" | "docx" = c.outputFormat === "docx" ? "docx" : "txt";
  const session = new PdfiumSession(bytes);
  const entries: [number, string][] = [];
  const confidences: number[] = [];
  try {
    const info = await session.open(ctx.signal);
    const pageIndices = parsePageRange(c.pages || "", info.pageCount);
    const total = pageIndices.length;
    for (let i = 0; i < total; i++) {
      if (ctx.signal.aborted) throw new DOMException("Aborted", "AbortError");
      const pageIndex = pageIndices[i];
      ctx.progress((i + 0.08) / total, `渲染第 ${pageIndex + 1} 页`);
      const rendered = await session.render(pageIndex, { scale: dpi / 72, format: "png", signal: ctx.signal });
      if (!rendered.blob) throw new AppError("页面渲染失败。", "RENDER_FAILED");
      const ocr = await recognizeImages([{ pageNumber: pageIndex, blob: rendered.blob }], langs, {
        signal: ctx.signal,
        onProgress: (p, s) => ctx.progress((i + 0.15 + 0.8 * p) / total, s || `识别第 ${pageIndex + 1} / ${info.pageCount} 页`),
      });
      const first = ocr.results[0];
      entries.push([pageIndex + 1, first?.text || ""]);
      if (typeof first?.confidence === "number") confidences.push(first.confidence);
      ctx.progress((i + 1) / total, `完成第 ${pageIndex + 1} 页`);
    }
  } finally {
    void session.close();
  }
  const avgConfidence = confidences.length
    ? Math.round(confidences.reduce((a, b) => a + b, 0) / confidences.length)
    : 0;
  const totalChars = entries.reduce((s, [, t]) => s + t.length, 0);
  if (totalChars === 0) throw new AppError("没有识别到任何文字。请尝试提高扫描质量或更换语言。", "OCR_EMPTY");

  const markers = c.pageMarkers !== false;
  let txtText: string;
  if (markers && entries.length > 1) {
    txtText = entries.map(([page, text]) => `── 第 ${page} 页 ──\n${text.trim()}`).join("\n\n");
  } else {
    txtText = entries.map(([, text]) => text.trim()).join("\n\n");
  }
  txtText = txtText.replace(/\n{3,}/g, "\n\n").trim() + "\n";

  const outputs: OutputFile[] = [];
  let reportStats = [
    { label: "识别页数", value: `${entries.length} 页` },
    { label: "语言", value: langs === "eng" ? "英文" : langs === "chi_sim" ? "中文" : "中文 + 英文" },
    { label: "字符数", value: totalChars.toLocaleString() },
    { label: "平均置信度", value: `${avgConfidence}%` },
  ];
  const notes: JobReport["notes"] = [];
  if (avgConfidence > 0 && avgConfidence < 75) {
    notes.push({ kind: "warn", text: "平均置信度偏低，扫描件可能倾斜或分辨率不足，建议提高 DPI（250–300）后重试。" });
  }
  if (format === "txt") {
    const name = applyNameTemplate(c.outName || "{name}-OCR", file.name, { ext: "txt" });
    outputs.push(outputFromBlob(name, makeTextBlob(txtText, true)));
  } else {
    ctx.progress(0.94, "重建 Word 文档");
    const docx = await convertCall<{ docx: Uint8Array; report: Record<string, any> }>(
      "docx.convert",
      {
        bytes: bytes.slice().buffer,
        options: { mode: "layout", images: true, headersFooters: "word", pageBreaks: "auto" },
        ocr: entries,
      },
      { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.94 + 0.05 * p, s || "生成 Word"), transfer: true },
    );
    const name = applyNameTemplate(c.outName || "{name}-OCR", file.name, { ext: "docx" });
    outputs.push(outputFromBytes(name, docx.docx, MIME.docx, { pages: entries.length }));
    reportStats = [...reportStats, { label: "Word 页数", value: `${docx.report?.pages ?? entries.length} 页` }];
    notes.push({ kind: "info", text: "OCR 文字已通过版面重建写入 Word，复杂版面请核对后调整。" });
  }
  return {
    outputs,
    report: {
      summary: `本机 OCR 完成：识别 ${entries.length} 页，平均置信度 ${avgConfidence}%`,
      stats: reportStats,
      notes,
    },
  };
}

/* ------------------------------ compress ----------------------------- */

function compressionReport(
  before: number,
  after: number,
  stats: { label: string; value: string }[],
  notes: JobReport["notes"],
): JobReport {
  return {
    summary: `体积 ${formatBytes(before)} → ${formatBytes(after)}（${formatRatio(before, after)}）`,
    stats: [
      { label: "原始大小", value: formatBytes(before) },
      { label: "输出大小", value: formatBytes(after) },
      { label: "变化", value: formatRatio(before, after) },
      ...stats,
    ],
    notes,
  };
}

async function runCompress({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const mode: "smart" | "lossless" | "raster" = ["smart", "lossless", "raster"].includes(c.mode) ? c.mode : "smart";
  const original = new Uint8Array(await fileBytes(file));
  const before = original.byteLength;
  const name = applyNameTemplate(c.outName || "{name}-压缩", file.name, { ext: "pdf" });

  if (mode === "lossless") {
    ctx.progress(0.15, "重新打包对象流");
    const result = await convertCall<{ bytes: Uint8Array; notes: string[] }>(
      "pdf.compress.lossless",
      { bytes: original.slice().buffer, options: { stripMetadata: !!c.stripMetadata } },
      { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.15 + 0.8 * p, s || "无损优化"), transfer: true },
    );
    let out = result.bytes;
    const notes: JobReport["notes"] = result.notes.map((text) => ({ kind: "info" as const, text }));
    if (out.byteLength >= before) {
      out = original;
      notes.push({ kind: "info", text: "无损优化没有带来更小的体积，已保留原文件。" });
    }
    return {
      outputs: [outputFromBytes(name, out, MIME.pdf, { pages: undefined })],
      report: compressionReport(before, out.byteLength, [{ label: "模式", value: "无损优化" }], notes),
    };
  }

  if (mode === "raster") {
    const dpi = Math.max(72, Math.min(300, Number(c.dpi) || 120));
    const quality = Math.max(0.3, Math.min(0.95, Number(c.quality) || 0.72));
    const session = new PdfiumSession(original);
    try {
      const info = await session.open(ctx.signal);
      const pages: { jpegBytes: ArrayBuffer; width: number; height: number; pageWidth: number; pageHeight: number }[] = [];
      for (let i = 0; i < info.pageCount; i++) {
        if (ctx.signal.aborted) throw new DOMException("Aborted", "AbortError");
        const rendered = await session.render(i, { scale: dpi / 72, format: "jpeg", quality, signal: ctx.signal });
        if (!rendered.blob) throw new AppError("页面渲染失败。", "RENDER_FAILED");
        pages.push({
          jpegBytes: await rendered.blob.arrayBuffer(),
          width: rendered.width,
          height: rendered.height,
          pageWidth: info.sizes[i].width,
          pageHeight: info.sizes[i].height,
        });
        ctx.progress(0.05 + 0.75 * ((i + 1) / info.pageCount), `栅格化第 ${i + 1} / ${info.pageCount} 页`);
      }
      const assembled = await convertCall<{ bytes: Uint8Array }>(
        "raster.assemble",
        { pages },
        { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.82 + 0.16 * p, s || "封装 PDF"), transfer: true },
      );
      let out = assembled.bytes;
      const notes: JobReport["notes"] = [
        { kind: "warn", text: "极限压缩将每一页栅格化为图片，文字将不可选择、搜索（OCR 可恢复文字层）。" },
      ];
      if (out.byteLength >= before) {
        out = original;
        notes.push({ kind: "info", text: "栅格化后体积反而更大，已保留原文件；可降低 DPI 或质量再试。" });
      }
      return {
        outputs: [outputFromBytes(name, out, MIME.pdf, { pages: info.pageCount })],
        report: compressionReport(before, out.byteLength, [
          { label: "模式", value: `极限压缩 · ${dpi} DPI` },
          { label: "页数", value: `${info.pageCount} 页` },
        ], notes),
      };
    } finally {
      void session.close();
    }
  }

  // smart: image XObject recompression + object streams
  const quality = Math.max(0.3, Math.min(0.95, Number(c.quality) || 0.72));
  const maxEdge = Math.max(400, Math.min(8000, Number(c.maxEdge) || 2000));
  ctx.progress(0.08, "分析页面图片");
  const result = await convertCall<{
    bytes: Uint8Array;
    totalImages: number;
    recompressed: number;
    skipped: number;
    details: { id: string; before: number; after: number; width: number; height: number; newWidth: number; newHeight: number; kept: boolean; reason?: string }[];
    notes: string[];
  }>(
    "pdf.compress.images",
    { bytes: original.slice().buffer, options: { quality, maxEdge, stripMetadata: !!c.stripMetadata } },
    { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.08 + 0.88 * p, s || "重编码图片"), transfer: true },
  );
  let out = result.bytes;
  const notes: JobReport["notes"] = result.notes.map((text) => ({ kind: "info" as const, text }));
  if (out.byteLength >= before) {
    out = original;
    notes.push({ kind: "info", text: "智能压缩没有带来更小的体积，已保留原文件。可尝试「极限压缩」。" });
  }
  const kept = result.details.filter((d) => d.kept);
  const skippedReasons = new Map<string, number>();
  for (const d of kept) {
    if (d.reason) skippedReasons.set(d.reason, (skippedReasons.get(d.reason) || 0) + 1);
  }
  for (const [reason, count] of [...skippedReasons.entries()].slice(0, 4)) {
    notes.push({ kind: "info", text: `跳过 ${count} 张图片：${reason}` });
  }
  return {
    outputs: [outputFromBytes(name, out, MIME.pdf)],
    report: compressionReport(before, out.byteLength, [
      { label: "模式", value: "智能压缩" },
      { label: "图片总数", value: `${result.totalImages} 张` },
      { label: "重新编码", value: `${result.recompressed} 张` },
      { label: "保留原图", value: `${result.skipped} 张` },
    ], notes),
  };
}

/* ------------------------------ watermark ---------------------------- */

async function runWatermark({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const type: "text" | "image" = c.watermarkType === "image" ? "image" : "text";
  const bytes = await fileBytes(file);
  const options: WatermarkOptions = {
    type,
    text: type === "text" ? String(c.text || "") : undefined,
    imageBytes: type === "image" && c.imageBytes ? new Uint8Array(c.imageBytes) : undefined,
    imageMime: type === "image" ? c.imageMime : undefined,
    fontSize: Math.max(8, Math.min(300, Number(c.fontSize) || 46)),
    color: hexToRgb(c.color || "#6b6b6b"),
    opacity: Math.max(0.02, Math.min(1, Number(c.opacity) || 0.16)),
    rotation: Number.isFinite(Number(c.rotation)) ? Number(c.rotation) : 30,
    layout: c.layout === "tile" ? "tile" : "center",
    tileGapX: Number(c.tileGapX) || 220,
    tileGapY: Number(c.tileGapY) || 160,
    scale: Math.max(0.05, Math.min(1.5, Number(c.scale) || 0.35)),
  };
  if (type === "text" && !String(options.text || "").trim()) {
    throw new AppError("请输入水印文字。", "EMPTY_TEXT");
  }
  ctx.progress(0.15, "添加水印");
  const result = await convertCall<{ bytes: Uint8Array; pages: number; elements: number }>(
    "pdf.watermark",
    { bytes, options },
    { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.15 + 0.78 * p, s || "添加水印"), transfer: true },
  );
  const name = applyNameTemplate(c.outName || "{name}-水印", file.name, { ext: "pdf" });
  return {
    outputs: [outputFromBytes(name, result.bytes, MIME.pdf)],
    report: {
      summary: `已为 ${result.pages} 页添加水印（${result.elements} 处）`,
      stats: [
        { label: "类型", value: type === "text" ? `文字「${options.text}」` : "图片水印" },
        { label: "版面", value: options.layout === "tile" ? "平铺" : "居中" },
        { label: "页数", value: `${result.pages} 页` },
        { label: "透明度", value: `${Math.round((options.opacity || 0) * 100)}%` },
        { label: "输出大小", value: formatBytes(result.bytes.byteLength) },
      ],
    },
  };
}

/* ----------------------------- page numbers -------------------------- */

async function runPageNumbers({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const bytes = await fileBytes(file);
  const options: PageNumberOptions = {
    format: String(c.format || "{n} / {total}"),
    position: c.position || "bottom-center",
    fontSize: Math.max(6, Math.min(48, Number(c.fontSize) || 10)),
    margin: Math.max(6, Math.min(100, Number(c.margin) || 28)),
    startNumber: Math.max(1, Math.floor(Number(c.startNumber) || 1)),
    skipFirst: !!c.skipFirst,
    color: hexToRgb(c.color || "#404040"),
    opacity: 1,
  };
  ctx.progress(0.15, "写入页码");
  const result = await convertCall<{ bytes: Uint8Array; pages: number }>(
    "pdf.pageNumbers",
    { bytes, options },
    { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.15 + 0.78 * p, s || "写入页码"), transfer: true },
  );
  const name = applyNameTemplate(c.outName || "{name}-页码", file.name, { ext: "pdf" });
  return {
    outputs: [outputFromBytes(name, result.bytes, MIME.pdf)],
    report: {
      summary: `已为 ${result.pages} 页添加页码`,
      stats: [
        { label: "编号页数", value: `${result.pages} 页` },
        { label: "格式", value: options.format || "" },
        { label: "位置", value: positionLabel(options.position || "bottom-center") },
        { label: "输出大小", value: formatBytes(result.bytes.byteLength) },
      ],
    },
  };
}

function positionLabel(p: string): string {
  const map: Record<string, string> = {
    "bottom-center": "底部居中",
    "bottom-left": "底部左侧",
    "bottom-right": "底部右侧",
    "top-center": "顶部居中",
    "top-left": "顶部左侧",
    "top-right": "顶部右侧",
  };
  return map[p] || p;
}

/* ------------------------------ metadata ----------------------------- */

async function runMetadata({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const bytes = await fileBytes(file);
  const patch: MetadataPatch = {
    title: c.title,
    author: c.author,
    subject: c.subject,
    keywords: typeof c.keywords === "string"
      ? c.keywords.split(/[,，;；]/).map((k: string) => k.trim()).filter(Boolean)
      : c.keywords,
    creator: c.creator,
    producer: c.producer,
    stripAll: !!c.stripAll,
    stripXmp: c.stripXmp !== false,
  };
  ctx.progress(0.2, "写入元数据");
  const result = await convertCall<{ bytes: Uint8Array }>(
    "pdf.metadata.write",
    { bytes, patch },
    { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.2 + 0.7 * p, s || "写入元数据"), transfer: true },
  );
  const name = applyNameTemplate(c.outName || "{name}-元数据", file.name, { ext: "pdf" });
  const stats = patch.stripAll
    ? [{ label: "操作", value: "清除全部元数据" }]
    : [
        { label: "标题", value: patch.title || "—" },
        { label: "作者", value: patch.author || "—" },
        { label: "主题", value: patch.subject || "—" },
        { label: "关键词", value: (patch.keywords || []).join("、") || "—" },
      ];
  return {
    outputs: [outputFromBytes(name, result.bytes, MIME.pdf)],
    report: {
      summary: patch.stripAll ? "已清除文档元数据" : "已更新文档元数据",
      stats,
      notes: patch.stripXmp ? [{ kind: "info", text: "已同时移除 XMP 元数据流（如存在）。" }] : [],
    },
  };
}

/* ------------------------------ edit-text ---------------------------- */

async function runEditText({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const edits: TextEditSpec[] = c.edits || [];
  const images: ImageEditSpec[] = c.images || [];
  if (edits.length === 0 && images.length === 0) throw new AppError("还没有任何修改。", "NO_EDITS");
  const bytes = await fileBytes(file);
  const fontKeys = [...new Set(edits.map((e) => e.fontKey))];
  ctx.progress(0.12, "重写文字对象");
  const result = await convertCall<{
    bytes: Uint8Array;
    results: { index: number; page: number; mode: "insert" | "object" | "cover" | "failed"; message?: string; lines: string[]; fontSize: number; fontName?: string; fontSource?: "embedded" | "standard" | "fallback" | "mixed"; uncoveredChars?: string[] }[];
    removedOps: number;
    imageCount: number;
  }>(
    "textEdit.apply",
    { bytes, edits, images, fontKeys, originalFonts: c.originalFonts || {} },
    { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.12 + 0.84 * p, s || "写入修改"), transfer: true },
  );
  const name = applyNameTemplate(c.outName || "{name}-已编辑", file.name, { ext: "pdf" });
  const insertCount = result.results.filter((r) => r.mode === "insert").length;
  const objectCount = result.results.filter((r) => r.mode === "object").length;
  const coverCount = result.results.filter((r) => r.mode === "cover" && !edits[r.index]?.forceCover).length;
  const failedCount = result.results.filter((r) => r.mode === "failed").length;
  const totalCount = edits.length + result.imageCount;
  const scanCount = edits.filter((edit) => edit.forceCover).length;
  const notes: JobReport["notes"] = [];
  for (const r of result.results) {
    if (r.mode === "cover" && r.message && !edits[r.index]?.forceCover) {
      notes.push({ kind: "warn", text: `第 ${r.page + 1} 页「${edits[r.index]?.originalText?.slice(0, 20) || ""}」：${r.message}` });
    }
    if (r.mode === "failed") {
      notes.push({ kind: "error", text: `第 ${r.page + 1} 页第 ${r.index + 1} 项修改失败：${r.message || "未知错误"}` });
    }
  }
  const mixedCount = result.results.filter((r) => r.fontSource === "mixed").length;
  if (notes.length === 0) {
    notes.push({
      kind: "success",
      text: scanCount > 0
        ? "扫描页已在原 PDF 上完成背景覆盖与文字重写，未修改的扫描内容保持不变。"
        : result.imageCount > 0
          ? "文字与图片已写入，插入内容未移除或遮盖下方原内容。"
          : "已在原位置原位改写文字对象：保留原字体、字号、颜色、基线与周边矢量背景，未叠加白块。",
    });
    if (mixedCount > 0) {
      notes.push({
        kind: "info",
        text: `${mixedCount} 处修改包含原字体子集之外的新字符：其余字符仍为原字体，仅对缺字的词/字用相近字体补全。`,
      });
    }
  }
  return {
    outputs: [outputFromBytes(name, result.bytes, MIME.pdf)],
    report: {
      summary: scanCount > 0
        ? `已在原 PDF 上重写 ${scanCount} 行扫描文字${failedCount ? `，${failedCount} 项失败` : ""}`
        : result.imageCount > 0
          ? `已应用 ${totalCount} 项修改（${objectCount} 项对象级重写，${insertCount} 项新增文字，${result.imageCount} 项图片，${coverCount} 项背景覆盖${failedCount ? `，${failedCount} 项失败` : ""}）`
          : `已应用 ${edits.length} 项文字修改（${objectCount} 项对象级重写，${insertCount} 项新增文字，${coverCount} 项背景覆盖${failedCount ? `，${failedCount} 项失败` : ""}）`,
      stats: [
        { label: "修改项", value: `${totalCount} 项` },
        { label: "对象级重写", value: `${objectCount} 项` },
        ...(scanCount > 0 ? [{ label: "扫描文字重写", value: `${scanCount} 项` }] : []),
        ...(result.imageCount > 0 ? [{ label: "插入图片", value: `${result.imageCount} 项` }] : []),
        { label: "新增文字", value: `${insertCount} 项` },
        { label: "覆盖回退", value: `${coverCount} 项` },
        { label: "移除原子算子", value: `${result.removedOps} 个` },
        { label: "输出大小", value: formatBytes(result.bytes.byteLength) },
      ],
      notes,
      data: { results: result.results },
    },
  };
}

/* ------------------------------ fill-sign ---------------------------- */

async function runFillSign({ files, config, ctx }: ToolRunInput): Promise<ToolRunResult> {
  const file = requireFile({ files, config, ctx });
  const c = cfg(config);
  const fieldValues = c.fieldValues || {};
  const stamps: any[] = (c.stamps || []).map((s: any) => ({
    id: s.id,
    pageIndex: s.pageIndex,
    type: s.type,
    rect: s.rect,
    text: s.text,
    fontKey: s.fontKey,
    fontSize: s.fontSize,
    color: s.color,
    imageBytes: s.imageBytes ? (s.imageBytes as ArrayBuffer).slice(0) : undefined,
    imageMime: s.imageMime,
  }));
  const hasFields = Object.keys(fieldValues).length > 0;
  if (!hasFields && stamps.length === 0) {
    throw new AppError("请至少填写一个字段，或放置签名/文字。", "EMPTY_FORM");
  }
  const bytes = await fileBytes(file);
  ctx.progress(0.15, "填写表单并压平");
  const result = await convertCall<{ bytes: Uint8Array; filled: number; stamped: number }>(
    "forms.apply",
    { bytes, fieldValues, flatten: c.flatten !== false, stamps },
    { signal: ctx.signal, onProgress: (p, s) => ctx.progress(0.15 + 0.78 * p, s || "写入内容"), transfer: true },
  );
  const name = applyNameTemplate(c.outName || "{name}-已填写", file.name, { ext: "pdf" });
  return {
    outputs: [outputFromBytes(name, result.bytes, MIME.pdf)],
    report: {
      summary: `已填写 ${result.filled} 个字段并放置 ${result.stamped} 项签名/文字`,
      stats: [
        { label: "填写字段", value: `${result.filled} 个` },
        { label: "签名 / 文字", value: `${result.stamped} 项` },
        { label: "压平表单", value: c.flatten !== false ? "是" : "否（字段仍可编辑）" },
        { label: "输出大小", value: formatBytes(result.bytes.byteLength) },
      ],
    },
  };
}

/* ------------------------------- image helper ------------------------ */

export const RUNNERS: Record<ToolId, (input: ToolRunInput) => Promise<ToolRunResult>> = {
  merge: runMerge,
  split: runSplit,
  organize: runOrganize,
  "pdf-to-images": runPdfToImages,
  "images-to-pdf": runImagesToPdf,
  "pdf-to-txt": runPdfToTxt,
  "pdf-to-docx": runPdfToDocx,
  "pdf-to-xlsx": runPdfToXlsx,
  ocr: runOcr,
  compress: runCompress,
  watermark: runWatermark,
  "page-numbers": runPageNumbers,
  metadata: runMetadata,
  "edit-text": runEditText,
  "fill-sign": runFillSign,
};

export { outputFromBytes, outputFromBlob, blobFromBytes, MIME, hexToRgb };
