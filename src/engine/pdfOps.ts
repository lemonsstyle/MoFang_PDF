import {
  PDFDocument,
  PDFName,
  EncryptedPDFError,
  degrees,
  type PDFPage,
} from "pdf-lib";
import { AppError } from "../lib/rpc";
import { parsePageRange, parseRangeGroups } from "../lib/range";
export { parsePageRange, parseRangeGroups };

export interface PdfSource {
  name: string;
  bytes: Uint8Array;
}

export interface PageInfo {
  index: number;
  width: number;
  height: number;
  rotation: number;
}

export interface OrganizePlanItem {
  source: number;
  page: number;
  /** Extra clockwise rotation in degrees (multiple of 90). */
  rotation?: number;
}

export function toUint8(bytes: Uint8Array | ArrayBuffer): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, {
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
  } catch (error) {
    if (error instanceof EncryptedPDFError || /encrypt|password/i.test(String(error))) {
      throw new AppError("这份 PDF 已加密，当前工具无法直接修改。请先解除密码保护后再试。", "ENCRYPTED");
    }
    throw new AppError("无法读取这份 PDF：文件可能已损坏或格式不受支持。", "INVALID_PDF");
  }
}

export async function savePdf(doc: PDFDocument): Promise<Uint8Array> {
  return doc.save({ useObjectStreams: true, addDefaultPage: false });
}

export async function getPageInfos(bytes: Uint8Array): Promise<PageInfo[]> {
  const doc = await loadPdf(bytes);
  return doc.getPages().map((page, index) => {
    const { width, height } = page.getSize();
    return { index, width, height, rotation: ((page.getRotation().angle % 360) + 360) % 360 };
  });
}

export async function mergePdfs(
  sources: { name: string; bytes: Uint8Array; pages?: number[] }[],
): Promise<{ bytes: Uint8Array; pages: number; perSource: { name: string; pages: number }[] }> {
  if (sources.length === 0) throw new AppError("请至少添加一份 PDF。", "NO_INPUT");
  const out = await PDFDocument.create();
  out.setCreator("墨方 PDF");
  out.setProducer("墨方 PDF · pdf-lib");
  const perSource: { name: string; pages: number }[] = [];
  for (const source of sources) {
    const doc = await loadPdf(source.bytes);
    const indices = source.pages ?? doc.getPageIndices();
    if (indices.length === 0) continue;
    const copied = await out.copyPages(doc, indices);
    copied.forEach((page) => out.addPage(page));
    perSource.push({ name: source.name, pages: copied.length });
  }
  const bytes = await savePdf(out);
  return { bytes, pages: out.getPageCount(), perSource };
}

export type SplitMode = "every" | "chunks" | "ranges" | "extract";

export interface SplitOptions {
  mode: SplitMode;
  chunkSize?: number;
  rangeSpec?: string;
}

export interface SplitOutput {
  bytes: Uint8Array;
  pageIndices: number[];
  label: string;
}

export async function splitPdf(bytes: Uint8Array, options: SplitOptions): Promise<SplitOutput[]> {
  const doc = await loadPdf(bytes);
  const total = doc.getPageCount();
  if (total === 0) throw new AppError("PDF 中没有页面。", "EMPTY_PDF");

  let groups: number[][];
  if (options.mode === "every") {
    groups = Array.from({ length: total }, (_, i) => [i]);
  } else if (options.mode === "chunks") {
    const size = Math.max(1, Math.floor(options.chunkSize || 1));
    groups = [];
    for (let i = 0; i < total; i += size) {
      groups.push(Array.from({ length: Math.min(size, total - i) }, (_, j) => i + j));
    }
  } else if (options.mode === "ranges") {
    groups = parseRangeGroups(options.rangeSpec || "", total);
  } else {
    groups = [parsePageRange(options.rangeSpec || "", total)];
  }

  const results: SplitOutput[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const indices = groups[gi];
    const out = await PDFDocument.create();
    out.setCreator("墨方 PDF");
    out.setProducer("墨方 PDF · pdf-lib");
    const copied = await out.copyPages(doc, indices);
    copied.forEach((p) => out.addPage(p));
    const label =
      indices.length === 1
        ? `p${indices[0] + 1}`
        : `p${indices[0] + 1}-${indices[indices.length - 1] + 1}`;
    results.push({ bytes: await savePdf(out), pageIndices: indices, label });
  }
  return results;
}

export async function organizePdf(
  sources: { bytes: Uint8Array }[],
  plan: OrganizePlanItem[],
): Promise<Uint8Array> {
  if (plan.length === 0) throw new AppError("输出不能是空文档，请至少保留一页。", "EMPTY_PLAN");
  const out = await PDFDocument.create();
  out.setCreator("墨方 PDF");
  out.setProducer("墨方 PDF · pdf-lib");
  const loaded = await Promise.all(sources.map((s) => loadPdf(s.bytes)));
  const copiedBySlot = new Map<number, PDFPage>();
  for (let si = 0; si < loaded.length; si++) {
    const slots = plan.map((item, idx) => ({ item, idx })).filter(({ item }) => item.source === si);
    if (slots.length === 0) continue;
    const source = loaded[si];
    const pageCount = source.getPageCount();
    for (const { item, idx: slotIndex } of slots) {
      if (item.page < 0 || item.page >= pageCount) {
        throw new AppError(`页面索引超出范围（源 ${si + 1} 共 ${pageCount} 页）。`, "BAD_PAGE");
      }
    }
    const copied = await out.copyPages(
      source,
      slots.map(({ item }) => item.page),
    );
    copied.forEach((page, i) => copiedBySlot.set(slots[i].idx, page));
  }
  for (let i = 0; i < plan.length; i++) {
    const page = copiedBySlot.get(i);
    if (!page) continue;
    const delta = plan[i].rotation ?? 0;
    if (delta % 360 !== 0) {
      const base = page.getRotation().angle;
      page.setRotation(degrees((((base + delta) % 360) + 360) % 360));
    }
    out.addPage(page);
  }
  return savePdf(out);
}

export interface PdfMetadata {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
  creationDate: string;
  modificationDate: string;
  pageCount: number;
  fileSize: number;
}

function infoDictOf(doc: PDFDocument): any {
  try {
    return (doc as any).getInfoDict();
  } catch {
    return doc.context.lookup((doc.context as any).trailerInfo?.Info);
  }
}

export async function readMetadata(bytes: Uint8Array): Promise<PdfMetadata> {
  const doc = await loadPdf(bytes);
  return {
    title: doc.getTitle() ?? "",
    author: doc.getAuthor() ?? "",
    subject: doc.getSubject() ?? "",
    keywords: doc.getKeywords() ?? "",
    creator: doc.getCreator() ?? "",
    producer: doc.getProducer() ?? "",
    creationDate: safeDate(doc.getCreationDate()),
    modificationDate: safeDate(doc.getModificationDate()),
    pageCount: doc.getPageCount(),
    fileSize: bytes.byteLength,
  };
}

function safeDate(d: Date | undefined): string {
  if (!d || Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface MetadataPatch {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string[];
  creator?: string;
  producer?: string;
  stripAll?: boolean;
  stripXmp?: boolean;
}

export async function writeMetadata(bytes: Uint8Array, patch: MetadataPatch): Promise<Uint8Array> {
  const doc = await loadPdf(bytes);
  if (patch.stripAll) {
    const info = infoDictOf(doc);
    if (info && typeof info.delete === "function") {
      for (const key of [
      "Title",
      "Author",
      "Subject",
      "Keywords",
      "Creator",
      "Producer",
      "CreationDate",
      "ModDate",
        "Trapped",
      ]) {
        info.delete(PDFName.of(key));
      }
    }
  } else {
    if (patch.title !== undefined) doc.setTitle(patch.title);
    if (patch.author !== undefined) doc.setAuthor(patch.author);
    if (patch.subject !== undefined) doc.setSubject(patch.subject);
    if (patch.keywords !== undefined) doc.setKeywords(patch.keywords);
    if (patch.creator !== undefined) doc.setCreator(patch.creator);
    if (patch.producer !== undefined) doc.setProducer(patch.producer);
    doc.setModificationDate(new Date());
  }
  if (patch.stripXmp) {
    doc.catalog.delete(PDFName.of("Metadata"));
  }
  return savePdf(doc);
}

export async function rotatePdf(
  bytes: Uint8Array,
  angle: number,
  pages?: number[],
): Promise<Uint8Array> {
  const doc = await loadPdf(bytes);
  const indices = pages ?? doc.getPageIndices();
  const all = doc.getPages();
  for (const index of indices) {
    const page = all[index];
    if (!page) continue;
    const base = page.getRotation().angle;
    page.setRotation(degrees((((base + angle) % 360) + 360) % 360));
  }
  return savePdf(doc);
}

export function pageSizeLabel(width: number, height: number): string {
  const w = Math.round(width);
  const h = Math.round(height);
  const known: [number, number, string][] = [
    [595, 842, "A4"],
    [612, 792, "Letter"],
    [842, 595, "A4 横向"],
    [792, 612, "Letter 横向"],
    [420, 595, "A5"],
    [516, 729, "B5"],
  ];
  for (const [kw, kh, label] of known) {
    if (Math.abs(w - kw) <= 6 && Math.abs(h - kh) <= 6) return label;
  }
  return `${w}×${h} pt`;
}
