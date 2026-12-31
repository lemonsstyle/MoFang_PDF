export type ToolCategory = "organize" | "convert" | "enhance" | "edit";

export type ToolId =
  | "merge"
  | "split"
  | "organize"
  | "pdf-to-images"
  | "images-to-pdf"
  | "pdf-to-txt"
  | "pdf-to-docx"
  | "pdf-to-xlsx"
  | "ocr"
  | "compress"
  | "watermark"
  | "page-numbers"
  | "metadata"
  | "edit-text"
  | "fill-sign";

export type JobStatus = "queued" | "running" | "done" | "error" | "cancelled";

export interface OutputFile {
  name: string;
  blob: Blob;
  mime: string;
  size: number;
  pages?: number;
  previewUrl?: string;
  note?: string;
}

export interface ReportStat {
  label: string;
  value: string;
}

export interface ReportNote {
  kind: "info" | "warn" | "success" | "error";
  text: string;
}

export interface JobReport {
  summary?: string;
  stats?: ReportStat[];
  notes?: ReportNote[];
  data?: Record<string, unknown>;
}

export interface Job {
  id: string;
  toolId: ToolId;
  title: string;
  inputNames: string[];
  inputSize: number;
  status: JobStatus;
  progress: number;
  stage: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  outputs: OutputFile[];
  report?: JobReport;
  error?: string;
  errorDetail?: string;
  fromHistory?: boolean;
}

export interface JobContext {
  signal: AbortSignal;
  /** Report progress in [0, 1] with an optional human-readable stage. */
  progress: (value: number, stage?: string) => void;
}

export interface ToolRunInput {
  files: File[];
  config: Record<string, unknown>;
  ctx: JobContext;
}

export interface ToolRunResult {
  outputs: OutputFile[];
  report?: JobReport;
  title?: string;
}

export interface TextFontStyle {
  fontFamily?: string;
  ascent?: number;
  descent?: number;
  vertical?: boolean;
}

export interface PageTextItem {
  str: string;
  /** Left edge in viewport coordinates (origin top-left, scale 1, y down). */
  x: number;
  /** Baseline y in viewport coordinates (origin top-left, y down). */
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName: string;
  hasEOL?: boolean;
  direction?: "ltr" | "rtl";
}

export interface PageTextData {
  pageNumber: number;
  /** Visible width/height in points after page rotation. */
  width: number;
  height: number;
  /** Clockwise page rotation: 0 | 90 | 180 | 270 */
  rotation: number;
  items: PageTextItem[];
  styles: Record<string, TextFontStyle>;
  /** PDF.js viewport transform at scale 1. */
  viewportTransform: [number, number, number, number, number, number];
}

export interface TextBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrLineData {
  text: string;
  confidence: number;
  bbox: TextBounds;
}

export interface OcrPageResult {
  pageNumber: number;
  text: string;
  confidence: number;
  lines: OcrLineData[];
}

export type StandardFontName =
  | "Helvetica"
  | "Helvetica-Bold"
  | "Helvetica-Oblique"
  | "Helvetica-BoldOblique"
  | "Times-Roman"
  | "Times-Bold"
  | "Times-Italic"
  | "Times-BoldItalic"
  | "Courier"
  | "Courier-Bold"
  | "Courier-Oblique"
  | "Courier-BoldOblique"
  | "Symbol"
  | "ZapfDingbats";

export interface EmbeddedFontData {
  bytes: Uint8Array;
  baseFont: string;
}

export interface TextRunStyleInfo extends TextStyleInfo {
  id: string;
  text: string;
  bounds: TextBounds;
  baseline: { x: number; y: number };
}

export interface TextStyleInfo {
  baseFont: string;
  flags: number;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  standardFont?: StandardFontName;
  embeddedFontId?: string;
  /** Exact nonstroking fill colour read from the content stream, if known. */
  color?: { r: number; g: number; b: number };
  /** Visual font size in points including text/CTM scaling. */
  fontSize?: number;
  /** Baseline angle in degrees (CCW in user space). */
  angle?: number;
  /** IDs of the stream text runs that make up this segment. */
  runIds?: string[];
  /** True when the matched text uses invisible text rendering mode (e.g. Tr 3 OCR text layer). */
  invisible?: boolean;
  monospace?: boolean;
  italicAngle?: number;
}
