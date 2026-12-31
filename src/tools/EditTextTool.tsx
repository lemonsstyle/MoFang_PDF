import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useLocation } from "react-router-dom";
import {
  ArrowRight,
  Bold,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Info,
  ImagePlus,
  LoaderCircle,
  Lock,
  Maximize2,
  MousePointer2,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  TriangleAlert,
  Type,
  Upload,
  Undo2,
  X,
  Download,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Dropzone } from "../components/Dropzone";
import { FontPicker } from "../components/FontPicker";
import { PageThumb, SessionPageImage, usePdfSession } from "../components/PdfPreview";
import { ToolLayout } from "../components/ToolLayout";
import { ColorField, Field, Segmented, Toggle, cn } from "../components/ui";
import { convertCall, extractText, recognizeImages, PdfiumSession } from "../lib/backends";
import { matchScanFontTemplate } from "../lib/scanFontMatch";
import { baseName, formatUnicodeChars } from "../lib/format";
import { analyzeScanLinePatch, encodeScanPatchPng } from "../lib/scanPatch";
import { matchLocalFont } from "../lib/localFonts";
import { hexToRgb, rgbUnit, sampleSegmentColors, type RawBitmap } from "../lib/colorSample";
import { isImageFile, isPdfFile } from "../lib/fileKinds";
import { isAbortError } from "../lib/rpc";
import { downloadOutput } from "../lib/download";
import type { EmbeddedFontData, PageTextData, StandardFontName, TextBounds, TextRunStyleInfo, TextStyleInfo } from "../lib/types";
import { buildLineSegments, splitSegmentByRunStyles, type TextLineSegment } from "../engine/textLayout";
import { ocrLinesToPageItems } from "../engine/ocrLayout";
import type { ImageEditSpec, TextEditFontKey, TextEditSpec, TextStyleRange } from "../engine/textEdit";
import { FONT_LABELS } from "../engine/fonts";
import { submitTool, useJobsStore } from "../store/jobs";
import { usePendingStore } from "../store/pending";
import { useUiStore } from "../store/ui";
import { toast } from "../store/toasts";
import { TOOL_BY_ID, type ToolDef } from "./registry";

interface EditState {
  id: string;
  mode: "replace" | "insert";
  pageNumber: number;
  segmentIndex: number;
  bounds: TextBounds;
  sourceBounds?: TextBounds;
  offsetX?: number;
  offsetY?: number;
  anchorX: number;
  baselineY: number;
  originalText: string;
  fontSize: number;
  newText: string;
  styleRanges?: TextStyleRange[];
  unboldFontKey?: TextEditFontKey;
  unboldUseOriginalFont?: boolean;
  unboldCustomFontId?: string;
  fontKey: TextEditFontKey;
  standardFont?: StandardFontName;
  embeddedFontId?: string;
  runIds?: string[];
  useOriginalFont: boolean;
  forceCover: boolean;
  originalFontGuess: TextEditFontKey;
  originalFontLabel: string;
  lowContrast: boolean;
  customSize: string;
  colorHex: string;
  coverColorHex: string;
  originalColorHex?: string;
  originalBaseFont?: string;
  originalBold?: boolean;
  originalItalic?: boolean;
  angle?: number;
  origWidthPt?: number;
  customFontId?: string;
  missingFontId?: string;
  coverImage?: { bounds: TextBounds; imageBytes: Uint8Array; imageMime: "image/png" | "image/jpeg" };
  autoShrink: boolean;
  wrap: boolean;
  align: "left" | "center" | "right";
}

type InteractionMode = "replace" | "insert" | "image";

interface ImageEditState extends ImageEditSpec {
  id: string;
  dataUrl: string;
  naturalWidth: number;
  naturalHeight: number;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function readImageForPdf(file: File): Promise<Omit<ImageEditState, "id" | "pageNumber" | "bounds">> {
  if (!isImageFile(file)) throw new Error("请选择 JPG、PNG、WebP、GIF 或 BMP 图片");
  const bitmap = await createImageBitmap(file);
  try {
    const jpeg = file.type === "image/jpeg" || /\.jpe?g$/i.test(file.name);
    const png = file.type === "image/png" || /\.png$/i.test(file.name);
    const imageMime = jpeg ? "image/jpeg" as const : "image/png" as const;
    let imageBytes: Uint8Array;
    if (jpeg || png) {
      imageBytes = new Uint8Array(await file.arrayBuffer());
    } else {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("浏览器无法读取这张图片");
      context.drawImage(bitmap, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("图片转换为 PNG 失败");
      imageBytes = new Uint8Array(await blob.arrayBuffer());
    }
    return {
      name: file.name,
      dataUrl: await blobToDataUrl(file),
      imageBytes,
      imageMime,
      naturalWidth: bitmap.width,
      naturalHeight: bitmap.height,
    };
  } finally {
    bitmap.close();
  }
}

const FONT_KEYS = (Object.keys(FONT_LABELS) as TextEditFontKey[]).filter((key) => !key.endsWith("bold"));

function boldVariant(key: TextEditFontKey, bold: boolean, restore?: TextEditFontKey): TextEditFontKey {
  if (!bold) {
    if (restore) return restore;
    if (key === "sans-bold") return "sans";
    if (key === "serif-bold") return "serif";
    return key;
  }
  if (key.startsWith("sans")) return "sans-bold";
  if (key.startsWith("serif")) return "serif-bold";
  return "serif-bold";
}

function applyRangeStyle(
  ranges: TextStyleRange[] | undefined,
  start: number,
  end: number,
  style: Omit<TextStyleRange, "start" | "end">,
): TextStyleRange[] {
  const old = ranges || [];
  const output: TextStyleRange[] = [];
  const boundaries = new Set<number>([start, end]);
  for (const range of old) {
    if (range.end <= start || range.start >= end) {
      output.push(range);
      continue;
    }
    if (range.start < start) output.push({ ...range, end: start });
    if (range.end > end) output.push({ ...range, start: end });
    if (range.start > start && range.start < end) boundaries.add(range.start);
    if (range.end > start && range.end < end) boundaries.add(range.end);
  }
  const points = [...boundaries].sort((a, b) => a - b);
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    const inherited = old.find((range) => range.start <= a && range.end >= b);
    output.push({ ...inherited, ...style, start: a, end: b });
  }
  return output.sort((a, b) => a.start - b.start);
}

function embeddedFontFamily(id: string): string {
  return `Mofang Embedded ${id}`;
}

function cssFontFamily(key: TextEditFontKey, standardFont?: StandardFontName, embeddedFontId?: string): string {
  if (embeddedFontId) return `"${embeddedFontFamily(embeddedFontId)}", ${cssFontFamily(key, standardFont)}`;
  if (standardFont?.startsWith("Times")) return '"Times New Roman", Times, serif';
  if (standardFont?.startsWith("Courier")) return '"Courier New", Courier, monospace';
  if (standardFont?.startsWith("Helvetica")) return 'Helvetica, Arial, sans-serif';
  if (key === "kai") return '"Mofang Kai", "Kaiti SC", "KaiTi", "STKaiti", serif';
  if (key === "fangsong") return '"Mofang Fangsong", "FangSong", "STFangsong", "仿宋", serif';
  return key.startsWith("serif")
    ? '"Mofang Serif", "Noto Serif CJK SC", "Songti SC", "SimSun", serif'
    : '"Mofang Sans", "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
}

function describeOriginalFont(style: TextStyleInfo): string {
  const clean = (style.baseFont || "").replace(/^[A-Z]{6}\+/, "").trim();
  const lower = clean.toLowerCase();
  let cn = "";
  if (/fangsong/.test(lower)) cn = "仿宋";
  else if (/kai|楷/.test(lower)) cn = "楷体";
  else if (/simsun|nsimsun|song|stsong|ming|serif|宋/.test(lower) && !/sans/.test(lower)) cn = "宋体";
  else if (/simhei|yahei|heiti|hei|sans|gothic|pingfang|sourcehan|等线|黑/.test(lower)) cn = "黑体";
  else if (/times|georgia/.test(lower)) cn = "衬线体";
  else if (/helvetica|arial|calibri/.test(lower)) cn = "无衬线体";
  if (cn) return cn;
  if (clean) return clean;
  return style.serif ? "宋体类" : "黑体类";
}

function resolveFontGuess(
  pageData: PageTextData,
  seg: TextLineSegment,
  originalStyle: TextStyleInfo | null,
): { originalFontGuess: TextEditFontKey; originalFontLabel: string } {
  const family = `${originalStyle?.baseFont || ""} ${pageData.styles[seg.fontName]?.fontFamily || ""} ${seg.fontName}`.toLowerCase();
  const isSansFamily = /sans|hei|heihei|yahei|gothic|helvetica|arial|inter|roboto|pingfang|等线/.test(family);
  const isSerifFamily = !isSansFamily && /serif|song|ming|simsun|times|georgia|book|fangsong|kai|宋|楷|仿宋/.test(family);
  if (/fangsong|仿宋/.test(family)) {
    return { originalFontGuess: "fangsong", originalFontLabel: "仿宋" };
  }
  if (/kai|楷/.test(family)) {
    return { originalFontGuess: "kai", originalFontLabel: "楷体" };
  }
  const isSerif = originalStyle ? originalStyle.serif || isSerifFamily : isSerifFamily;
  const isBold = originalStyle ? originalStyle.bold : seg.bold;
  const originalFontLabel = originalStyle
    ? describeOriginalFont(originalStyle)
    : isSerif ? "宋体类" : "黑体类";
  const originalFontGuess: TextEditFontKey = isSerif
    ? isBold ? "serif-bold" : "serif"
    : isBold ? "sans-bold" : "sans";
  return { originalFontGuess, originalFontLabel };
}

function rgbUnitHex(c: { r: number; g: number; b: number }): string {
  const to = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
  return `#${to(c.r)}${to(c.g)}${to(c.b)}`;
}

function buildTextEditSpec(edit: EditState, page: PageTextData): TextEditSpec {
  const custom = edit.customSize.trim() ? Number(edit.customSize) : undefined;
  return {
    pageNumber: edit.pageNumber,
    mode: edit.mode,
    forceCover: edit.forceCover,
    runIds: edit.runIds,
    bounds: edit.bounds,
    sourceBounds: edit.sourceBounds,
    offsetX: edit.offsetX,
    offsetY: edit.offsetY,
    anchorX: edit.anchorX,
    baselineY: edit.baselineY,
    originalText: edit.originalText,
    newText: edit.newText,
    styleRanges: edit.styleRanges,
    fontKey: edit.fontKey,
    useOriginalFont: edit.useOriginalFont && !edit.customFontId,
    customFontId: edit.customFontId,
    missingFontId: edit.missingFontId,
    angle: edit.angle,
    targetWidth: edit.forceCover ? edit.origWidthPt : undefined,
    coverImage: edit.coverImage,
    standardFont: edit.useOriginalFont ? edit.standardFont : undefined,
    embeddedFontId: edit.useOriginalFont ? edit.embeddedFontId : undefined,
    fontSize: edit.fontSize,
    customFontSize: custom && Number.isFinite(custom) && custom > 0 ? custom : undefined,
    color: rgbUnit(edit.colorHex, { r: 0.1, g: 0.1, b: 0.1 }),
    coverColor: rgbUnit(edit.coverColorHex, { r: 1, g: 1, b: 1 }),
    autoShrink: edit.autoShrink,
    wrap: edit.wrap,
    align: edit.align,
    viewportTransform: page.viewportTransform,
    pageViewWidth: page.width,
    pageViewHeight: page.height,
    pageRotation: page.rotation,
  };
}

let measureCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;

function measureTextWidth(text: string, fontCss: string): number {
  if (!measureCtx && typeof document !== "undefined") {
    measureCtx = document.createElement("canvas").getContext("2d");
  }
  if (!measureCtx) return text.length * 10;
  measureCtx.font = fontCss;
  return measureCtx.measureText(text).width;
}

function useStablePreviewSession(bytes: Uint8Array | null) {
  const [session, setSession] = useState<PdfiumSession | null>(null);
  const activeRef = useRef<PdfiumSession | null>(null);

  useEffect(() => {
    if (!bytes) {
      const prev = activeRef.current;
      activeRef.current = null;
      setSession(null);
      if (prev) void prev.close();
      return;
    }
    let cancelled = false;
    const next = new PdfiumSession(bytes, undefined, true);
    next.open().then(() => {
      if (cancelled) {
        void next.close();
        return;
      }
      const old = activeRef.current;
      activeRef.current = next;
      setSession(next);
      if (old && old !== next) void old.close();
    }).catch(() => {});
    return () => {
      cancelled = true;
      if (activeRef.current !== next) void next.close();
    };
  }, [bytes]);

  useEffect(() => () => {
    if (activeRef.current) void activeRef.current.close();
  }, []);

  return session;
}

export default function EditTextTool() {
  const tool = TOOL_BY_ID["edit-text"];
  return (
    <ToolLayout tool={tool} wide hideHeader>
      <EditTextStudio tool={tool} />
    </ToolLayout>
  );
}

function EditTextStudio({ tool }: { tool: ToolDef }) {
  const location = useLocation();
  const autoOcrRef = useRef((location.state as { autoOcr?: boolean } | null)?.autoOcr === true);
  const [originalFile, setOriginalFile] = useState<File | null>(null);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [textPages, setTextPages] = useState<PageTextData[] | null>(null);
  const [refinedLinePages, setRefinedLinePages] = useState<TextLineSegment[][] | null>(null);
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(0);
  const [edits, setEdits] = useState<EditState[]>([]);
  const [images, setImages] = useState<ImageEditState[]>([]);
  const [draft, setDraft] = useState<EditState | null>(null);
  const [textSelection, setTextSelection] = useState<{ editId: string; start: number; end: number } | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [interactionMode, setInteractionMode] = useState<InteractionMode>("replace");
  const [imageLoading, setImageLoading] = useState(false);
  const [ocrRunning, setOcrRunning] = useState(false);
  const [ocrProgress, setOcrProgress] = useState({ value: 0, stage: "" });
  const [ocrPages, setOcrPages] = useState<number[]>([]);
  const [samplingKey, setSamplingKey] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [viewerSize, setViewerSize] = useState({ width: 760, height: 560 });
  const [outName, setOutName] = useState("{name}-已编辑");
  const [exportOpen, setExportOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [, setFontsTick] = useState(0);

  const viewerRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const ocrControllerRef = useRef<AbortController | null>(null);
  const rawCacheRef = useRef<Map<number, RawBitmap>>(new Map());
  const sampleRequestRef = useRef(0);
  const insertCounterRef = useRef(0);
  const suppressClickRef = useRef(false);
  const dragRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    bounds: TextBounds;
    sourceBounds: TextBounds;
    offsetX: number;
    offsetY: number;
    anchorX: number;
    baselineY: number;
  } | null>(null);
  const imageDragRef = useRef<{
    id: string;
    mode: "move" | "resize";
    startX: number;
    startY: number;
    bounds: TextBounds;
  } | null>(null);
  const styleMapRef = useRef<Map<string, TextStyleInfo> | null>(null);
  const stylePromiseRef = useRef<Promise<Map<string, TextStyleInfo>> | null>(null);
  const originalFontsRef = useRef<Record<string, EmbeddedFontData>>({});
  const originalFontFacesRef = useRef<FontFace[]>([]);
  const { session, error: sessionError } = usePdfSession(bytes, true);
  const [previewBytes, setPreviewBytes] = useState<Uint8Array | null>(null);
  const [previewAppliedKey, setPreviewAppliedKey] = useState("");
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewNotes, setPreviewNotes] = useState<string[]>([]);
  const [userFonts, setUserFonts] = useState<Record<string, { bytes: Uint8Array; label: string }>>({});
  const [fontBusy, setFontBusy] = useState(false);
  const fontFileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewSeqRef = useRef(0);
  const previewPdfSession = useStablePreviewSession(previewBytes);

  const linesByPage = useMemo(
    () => (textPages ? textPages.map((page, index) => refinedLinePages?.[index] ?? buildLineSegments(page)) : []),
    [textPages, refinedLinePages],
  );
  const pageData = textPages?.[currentPage];
  const segments = linesByPage[currentPage] || [];
  const editMap = useMemo(() => new Map(edits.map((e) => [e.id, e])), [edits]);
  const selectedEdit = selectedKey
    ? editMap.get(selectedKey) || (draft && draft.id === selectedKey ? draft : null)
    : null;
  const isDraft = !!selectedEdit && !editMap.has(selectedEdit.id);
  const selectedImage = selectedKey ? images.find((image) => image.id === selectedKey) || null : null;
  const actionableEditCount = edits.filter((edit) => edit.mode !== "insert" || edit.newText.trim()).length + images.length;
  const totalEditCount = edits.length + images.length;

  const replacePreviewSpecs = useMemo(() => {
    if (!textPages) return [];
    return edits
      .filter((e) => e.mode === "replace" && (
        e.newText !== e.originalText ||
        e.customSize.trim().length > 0 ||
        e.wrap ||
        e.align !== "left" ||
        !!e.customFontId ||
        !!e.styleRanges?.length ||
        Math.abs(e.offsetX ?? 0) > 0.01 ||
        Math.abs(e.offsetY ?? 0) > 0.01 ||
        (e.originalColorHex ? e.colorHex.toLowerCase() !== e.originalColorHex.toLowerCase() : false)
      ))
      .sort((a, b) => a.pageNumber - b.pageNumber || a.segmentIndex - b.segmentIndex)
      .map((e) => buildTextEditSpec(e, textPages[e.pageNumber]));
  }, [edits, textPages]);
  const userFontsKey = useMemo(() => Object.keys(userFonts).sort().join("|"), [userFonts]);
  const previewKey = useMemo(() => JSON.stringify(replacePreviewSpecs) + "#" + userFontsKey, [replacePreviewSpecs, userFontsKey]);
  const previewReady = previewBytes !== null && previewAppliedKey === previewKey;

  useEffect(() => {
    const seq = ++previewSeqRef.current;
    if (!bytes || replacePreviewSpecs.length === 0) {
      setPreviewBytes(null);
      setPreviewAppliedKey("");
      setPreviewError(null);
      setPreviewNotes([]);
      return;
    }
    const usedFontIds = new Set<string>();
    for (const spec of replacePreviewSpecs) {
      if (spec.customFontId) usedFontIds.add(spec.customFontId);
      if (spec.missingFontId) usedFontIds.add(spec.missingFontId);
      for (const range of spec.styleRanges || []) {
        if (range.customFontId) usedFontIds.add(range.customFontId);
        if (range.missingFontId) usedFontIds.add(range.missingFontId);
      }
    }
    const payloadUserFonts: Record<string, Uint8Array> = {};
    const payloadOriginalFonts: Record<string, EmbeddedFontData> = {};
    for (const spec of replacePreviewSpecs) {
      if (spec.embeddedFontId) usedFontIds.add(spec.embeddedFontId);
      for (const range of spec.styleRanges || []) {
        if (range.embeddedFontId) usedFontIds.add(range.embeddedFontId);
      }
    }
    for (const id of usedFontIds) {
      const f = userFonts[id];
      if (f) payloadUserFonts[id] = f.bytes;
      const original = originalFontsRef.current[id];
      if (original) payloadOriginalFonts[id] = original;
    }
    const timer = window.setTimeout(() => {
      convertCall<{
        bytes: Uint8Array;
        results?: { mode: string; message?: string; uncoveredChars?: string[] }[];
      }>("textEdit.apply", {
        bytes: bytes.slice(),
        edits: replacePreviewSpecs,
        images: [],
        fontKeys: [],
        originalFonts: payloadOriginalFonts,
        userFonts: payloadUserFonts,
      }).then((res) => {
        if (seq !== previewSeqRef.current) return;
        setPreviewBytes(res.bytes);
        setPreviewAppliedKey(previewKey);
        setPreviewError(null);
        const notes: string[] = [];
        for (const r of res.results || []) {
          if (r.mode === "failed") notes.push(`有修改未能写入：${r.message || "失败"}`);
          else if (r.uncoveredChars?.length) notes.push(`未写入 ${formatUnicodeChars(r.uncoveredChars)}：当前可用字体没有这些字形，可匹配本机字体或导入字体后重试`);
        }
        setPreviewNotes([...new Set(notes)]);
      }).catch((err) => {
        if (seq !== previewSeqRef.current) return;
        const msg = err instanceof Error ? err.message : "预览生成失败";
        setPreviewError(msg);
      });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [bytes, replacePreviewSpecs, previewKey, userFonts]);

  const selectedEditFocusKey = selectedEdit ? selectedEdit.id : null;
  useEffect(() => {
    if (!selectedEditFocusKey) return;
    const el = textareaRef.current;
    if (!el) return;
    if (document.activeElement !== el) {
      el.focus({ preventScroll: true });
      const len = el.value.length;
      el.setSelectionRange(len, len);
    }
    // Only refocus when switching to a different edit target.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEditFocusKey]);

  useEffect(() => {
    rawCacheRef.current.clear();
  }, [session]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      document.fonts.load('400 16px "Mofang Sans"'),
      document.fonts.load('700 16px "Mofang Sans"'),
      document.fonts.load('400 16px "Mofang Serif"'),
      document.fonts.load('700 16px "Mofang Serif"'),
      document.fonts.load('400 16px "Mofang Kai"'),
      document.fonts.load('400 16px "Mofang Fangsong"'),
    ])
      .then(() => document.fonts.ready)
      .then(() => {
        if (!cancelled) setFontsTick((t) => t + 1);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const clearOriginalFontFaces = () => {
    for (const face of originalFontFacesRef.current) document.fonts.delete(face);
    originalFontFacesRef.current = [];
  };

  useEffect(() => () => {
    ocrControllerRef.current?.abort();
    for (const face of originalFontFacesRef.current) document.fonts.delete(face);
  }, []);

  const loadFile = async (file: File) => {
    if (!isPdfFile(file)) {
      toast({ kind: "info", title: "需要 PDF 文件" });
      return;
    }
    setLoadingFile(true);
    setError(null);
    setTextError(null);
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      setOriginalFile(file);
      setBytes(data);
      setCurrentPage(0);
      setZoom(1);
      setEdits([]);
      setImages([]);
      setDraft(null);
      setSelectedKey(null);
      setInteractionMode("replace");
      setImageLoading(false);
      ocrControllerRef.current?.abort();
      setOcrRunning(false);
      setOcrPages([]);
      setOcrProgress({ value: 0, stage: "" });
      setSamplingKey(null);
      insertCounterRef.current = 0;
      sampleRequestRef.current += 1;
      setOutName("{name}-已编辑");
      setUserFonts({});
      setPreviewError(null);
      setPreviewNotes([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取文件");
    } finally {
      setLoadingFile(false);
    }
  };

  useEffect(() => {
    const pending = usePendingStore.getState().files;
    if (pending.length > 0) {
      usePendingStore.getState().clear();
      const pdf = pending.find(isPdfFile);
      if (pdf) void loadFile(pdf);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!bytes) {
      setTextPages(null);
      setRefinedLinePages(null);
      return;
    }
    let cancelled = false;
    setTextLoading(true);
    setTextError(null);
    setTextPages(null);
    setRefinedLinePages(null);
    styleMapRef.current = null;
    stylePromiseRef.current = null;
    originalFontsRef.current = {};
    clearOriginalFontFaces();
    extractText(bytes)
      .then((pages) => {
        if (cancelled) return;
        setTextPages(pages);
        setCurrentPage(0);
        const lineGroups = pages.map((page) => buildLineSegments(page));
        const targets: {
          pageNumber: number;
          bounds: TextBounds;
          viewportTransform: [number, number, number, number, number, number];
        }[] = [];
        lineGroups.forEach((segments, pageIndex) => {
          const page = pages[pageIndex];
          segments.forEach((seg) => {
            targets.push({
              pageNumber: pageIndex,
              bounds: { x0: seg.x0, y0: seg.yTop, x1: seg.x1, y1: seg.yBottom },
              viewportTransform: page.viewportTransform,
            });
          });
        });
        if (targets.length > 0) {
          const copy = bytes.slice();
          stylePromiseRef.current = convertCall<{
            styles: (TextStyleInfo | null)[];
            runDetails?: TextRunStyleInfo[][];
            embeddedFonts?: Record<string, EmbeddedFontData>;
          }>(
            "textEdit.inspectStyles",
            { bytes: copy.buffer, targets },
          )
            .then((result) => {
              originalFontsRef.current = result.embeddedFonts || {};
              const map = new Map<string, TextStyleInfo>();
              const refined: TextLineSegment[][] = [];
              let cursor = 0;
              lineGroups.forEach((segments, pageIndex) => {
                const pageSegments: TextLineSegment[] = [];
                for (const segment of segments) {
                  const initialStyle = result.styles?.[cursor] ?? null;
                  const details = result.runDetails?.[cursor] ?? [];
                  cursor++;
                  for (const part of splitSegmentByRunStyles(segment, details)) {
                    const style = part.style ?? initialStyle;
                    const segIndex = pageSegments.length;
                    pageSegments.push(part.segment);
                    if (style) map.set(`${pageIndex}:${segIndex}`, style);
                  }
                }
                refined.push(pageSegments);
              });
              if (!cancelled) setRefinedLinePages(refined);
              styleMapRef.current = map;
              return map;
            })
            .catch(() => new Map<string, TextStyleInfo>());
        } else {
          styleMapRef.current = new Map();
          stylePromiseRef.current = Promise.resolve(styleMapRef.current);
        }
      })
      .catch((err) => {
        if (!cancelled) setTextError(err instanceof Error ? err.message : "无法提取文字坐标");
      })
      .finally(() => {
        if (!cancelled) setTextLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bytes]);

  useEffect(() => {
    const el = viewerRef.current;
    if (!el) return;
    const update = () =>
      setViewerSize({ width: el.clientWidth || 760, height: el.clientHeight || 560 });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [textPages, originalFile]);

  const fitScale = pageData
    ? Math.min(
        Math.max(0.1, (viewerSize.width - 24) / pageData.width),
        Math.max(0.1, (viewerSize.height - 24) / pageData.height),
      )
    : 1;
  const baseWidth = pageData ? Math.max(160, pageData.width * fitScale) : 320;
  const displayWidth = Math.round(baseWidth * zoom);
  const scaleX = pageData ? displayWidth / pageData.width : 1;
  const pageHeightPx = pageData ? Math.round(pageData.height * scaleX) : 0;

  const getRawPage = async (pageIndex: number): Promise<RawBitmap | null> => {
    if (!session) return null;
    const cached = rawCacheRef.current.get(pageIndex);
    if (cached) return cached;
    const rendered = await session.render(pageIndex, { scale: 2, format: "raw" });
    if (!rendered.buffer) return null;
    const raw: RawBitmap = {
      width: rendered.width,
      height: rendered.height,
      data: new Uint8Array(rendered.buffer),
    };
    if (rawCacheRef.current.size >= 3) {
      const firstKey = rawCacheRef.current.keys().next().value;
      if (firstKey !== undefined) rawCacheRef.current.delete(firstKey);
    }
    rawCacheRef.current.set(pageIndex, raw);
    return raw;
  };

  const deselect = () => {
    sampleRequestRef.current += 1;
    setSamplingKey(null);
    setSelectedKey(null);
    setDraft(null);
    setTextSelection(null);
  };

  const handleSelectSegment = async (segIndex: number) => {
    if (!pageData || !session) return;
    const key = `${currentPage}:${segIndex}`;
    const requestId = ++sampleRequestRef.current;
    setSamplingKey(null);
    if (editMap.has(key)) {
      setDraft(null);
      setSelectedKey(key);
      return;
    }
    if (draft && draft.id === key) {
      setSelectedKey(key);
      return;
    }
    const seg = segments[segIndex];
    if (!seg) return;
    setSamplingKey(key);
    try {
      const raw = await getRawPage(currentPage);
      if (requestId !== sampleRequestRef.current) return;
      let styleMap = styleMapRef.current;
      if (!styleMap && stylePromiseRef.current) {
        styleMap = await stylePromiseRef.current;
        if (requestId !== sampleRequestRef.current) return;
      }
      const originalStyle = styleMap?.get(key) ?? null;
      const colors = raw
        ? sampleSegmentColors(raw, pageData, seg)
        : { textHex: "#1a1815", backgroundHex: "#ffffff" };
      const textRgb = hexToRgb(colors.textHex);
      const bgRgb = hexToRgb(colors.backgroundHex);
      const lowContrast =
        Math.abs(textRgb.r - bgRgb.r) + Math.abs(textRgb.g - bgRgb.g) + Math.abs(textRgb.b - bgRgb.b) < 60;
      const { originalFontGuess, originalFontLabel } = resolveFontGuess(pageData, seg, originalStyle);
      const forceCover = ocrPages.includes(currentPage) || !!originalStyle?.invisible;
      let scanPatch: EditState["coverImage"] | undefined;
      let scanSize = originalStyle?.fontSize && originalStyle.fontSize > 1 ? originalStyle.fontSize : seg.fontSize || 12;
      let scanAnchorX = seg.x0;
      let scanBaseline = seg.baseline;
      let scanAngle: number | undefined = originalStyle?.angle || undefined;
      let scanWidthPt: number | undefined;
      let scanColorHex = originalStyle?.color ? rgbUnitHex(originalStyle.color) : colors.textHex;
      let scanFontKey = originalFontGuess;
      let scanFontLabel = "";
      let scanCoverColor = colors.backgroundHex;
      if (forceCover && raw) {
        const analysis = analyzeScanLinePatch(
          raw,
          { width: pageData.width, height: pageData.height },
          { x0: seg.x0, x1: seg.x1, yTop: seg.yTop, yBottom: seg.yBottom },
          { text: seg.text, hintFontSize: seg.fontSize },
        );
        if (analysis.metrics.foundInk) {
          try {
            const pngBytes = await encodeScanPatchPng(analysis);
            if (requestId !== sampleRequestRef.current) return;
            scanPatch = { bounds: analysis.boundsViewport, imageBytes: pngBytes, imageMime: "image/png" };
            scanSize = analysis.metrics.fontSize;
            scanAnchorX = analysis.metrics.anchorX;
            scanBaseline = analysis.metrics.baselineY;
            scanAngle = analysis.metrics.angle || undefined;
            scanWidthPt = analysis.metrics.inkWidthPt;
            scanColorHex = analysis.metrics.colorHex;
            scanCoverColor = analysis.metrics.backgroundHex;
            const serifBase = originalFontGuess.startsWith("serif");
            scanFontKey = serifBase
              ? (analysis.metrics.bold ? "serif-bold" : "serif")
              : (analysis.metrics.bold ? "sans-bold" : "sans");
            try {
              const tpl = await matchScanFontTemplate(
                raw,
                { width: pageData.width, height: pageData.height },
                { x0: seg.x0, x1: seg.x1, yTop: seg.yTop, yBottom: seg.yBottom },
                seg.text,
              );
              if (requestId !== sampleRequestRef.current) return;
              if (tpl.fontKey) {
                const fam = tpl.fontKey;
                if (fam === "sans" || fam === "sans-bold") scanFontKey = analysis.metrics.bold ? "sans-bold" : "sans";
                else if (fam === "serif" || fam === "serif-bold") scanFontKey = analysis.metrics.bold ? "serif-bold" : "serif";
                else scanFontKey = fam;
                scanFontLabel = FONT_LABELS[scanFontKey];
              }
            } catch {
              // Keep measured heuristic font guess if template matching fails.
            }
          } catch {
            // fall back to flat coverColor if PNG encoding unavailable
          }
        }
      }
      if (!forceCover && originalStyle && raw) {
        try {
          const tpl = await matchScanFontTemplate(
            raw,
            { width: pageData.width, height: pageData.height },
            { x0: seg.x0, x1: seg.x1, yTop: seg.yTop, yBottom: seg.yBottom },
            seg.text,
          );
          if (requestId !== sampleRequestRef.current) return;
          if (tpl.fontKey) {
            const fam = tpl.fontKey;
            const wantBold = originalStyle.bold || seg.bold;
            if (fam === "sans" || fam === "sans-bold") scanFontKey = wantBold ? "sans-bold" : "sans";
            else if (fam === "serif" || fam === "serif-bold") scanFontKey = wantBold ? "serif-bold" : "serif";
            else scanFontKey = fam;
          }
        } catch {
          // Keep heuristic fontKey for missing-glyph fallback.
        }
      }
      const nextDraft: EditState = {
        id: key,
        mode: "replace",
        pageNumber: currentPage,
        segmentIndex: segIndex,
        bounds: { x0: seg.x0, y0: seg.yTop, x1: seg.x1, y1: seg.yBottom },
        anchorX: seg.x0,
        baselineY: seg.baseline,
        originalText: seg.text,
        fontSize: scanSize,
        newText: seg.text,
        fontKey: scanFontKey,
        standardFont: originalStyle?.standardFont,
        embeddedFontId: originalStyle?.embeddedFontId,
        runIds: originalStyle?.runIds,
        useOriginalFont: forceCover ? false : !!originalStyle,
        forceCover,
        originalFontGuess,
        originalFontLabel: forceCover ? (scanFontLabel ? `${scanFontLabel}（字形匹配）` : (scanFontKey.includes("serif") || scanFontKey === "fangsong" ? "宋体/仿宋（估算）" : "黑体（估算）")) : originalFontLabel,
        lowContrast: forceCover ? false : lowContrast,
        customSize: "",
        colorHex: scanColorHex,
        coverColorHex: scanCoverColor,
        originalColorHex: scanColorHex,
        originalBaseFont: originalStyle?.baseFont || "",
        originalBold: !!originalStyle?.bold,
        originalItalic: !!originalStyle?.italic,
        angle: scanAngle,
        origWidthPt: scanWidthPt,
        coverImage: scanPatch,
        autoShrink: false,
        wrap: false,
        align: "left",
      };
      setDraft(nextDraft);
      setSelectedKey(key);
    } catch (err) {
      if (requestId === sampleRequestRef.current) {
        toast({ kind: "error", title: "取色失败", message: err instanceof Error ? err.message : "无法分析该区域颜色" });
      }
    } finally {
      if (requestId === sampleRequestRef.current) setSamplingKey(null);
    }
  };

  const handleInsertAt = async (x: number, y: number) => {
    if (!pageData || !session) return;
    const requestId = ++sampleRequestRef.current;
    const samplingId = `insert-sample:${currentPage}`;
    setSamplingKey(samplingId);
    try {
      let nearest: { seg: TextLineSegment; index: number; distance: number } | null = null;
      for (let index = 0; index < segments.length; index++) {
        const seg = segments[index];
        const dx = Math.max(seg.x0 - x, 0, x - seg.x1);
        const dy = Math.max(seg.yTop - y, 0, y - seg.yBottom);
        const distance = dx * dx + dy * dy;
        if (!nearest || distance < nearest.distance) nearest = { seg, index, distance };
      }
      const raw = await getRawPage(currentPage);
      if (requestId !== sampleRequestRef.current) return;
      let originalStyle: TextStyleInfo | null = null;
      if (nearest) {
        let styleMap = styleMapRef.current;
        if (!styleMap && stylePromiseRef.current) styleMap = await stylePromiseRef.current;
        if (requestId !== sampleRequestRef.current) return;
        originalStyle = styleMap?.get(`${currentPage}:${nearest.index}`) ?? null;
      }
      const fontSize = nearest?.seg.fontSize || 12;
      const guess = nearest
        ? resolveFontGuess(pageData, nearest.seg, originalStyle)
        : { originalFontGuess: "sans" as const, originalFontLabel: "黑体类" };
      const colors = raw && nearest
        ? sampleSegmentColors(raw, pageData, nearest.seg)
        : { textHex: "#1a1815", backgroundHex: "#ffffff" };
      const anchorX = Math.max(0, Math.min(x, Math.max(0, pageData.width - 48)));
      const baselineY = Math.max(fontSize, Math.min(y, pageData.height - fontSize * 0.3));
      const id = `insert:${currentPage}:${++insertCounterRef.current}`;
      const nextDraft: EditState = {
        id,
        mode: "insert",
        pageNumber: currentPage,
        segmentIndex: -1,
        bounds: {
          x0: anchorX,
          y0: baselineY - fontSize * 0.85,
          x1: Math.min(pageData.width, anchorX + 220),
          y1: baselineY + fontSize * 0.3,
        },
        anchorX,
        baselineY,
        originalText: "",
        fontSize,
        newText: "",
        fontKey: guess.originalFontGuess,
        standardFont: originalStyle?.standardFont,
        embeddedFontId: originalStyle?.embeddedFontId,
        useOriginalFont: !!(originalStyle?.embeddedFontId || originalStyle?.standardFont),
        forceCover: false,
        originalFontGuess: guess.originalFontGuess,
        originalFontLabel: guess.originalFontLabel,
        lowContrast: false,
        customSize: "",
        colorHex: colors.textHex,
        coverColorHex: colors.backgroundHex,
        originalColorHex: colors.textHex,
        originalBaseFont: originalStyle?.baseFont || "",
        originalBold: !!originalStyle?.bold,
        originalItalic: !!originalStyle?.italic,
        autoShrink: false,
        wrap: true,
        align: "left",
      };
      setDraft(nextDraft);
      setSelectedKey(id);
    } catch (err) {
      if (requestId === sampleRequestRef.current) {
        toast({ kind: "error", title: "无法创建文字框", message: err instanceof Error ? err.message : "请重试" });
      }
    } finally {
      if (requestId === sampleRequestRef.current) setSamplingKey(null);
    }
  };

  const recognizeScannedPages = async () => {
    if (!session || !textPages || ocrRunning) return;
    const targets = textPages.filter((page) => page.items.length === 0).map((page) => page.pageNumber);
    if (targets.length === 0) {
      toast({ kind: "info", title: "当前文档已有可编辑文字层" });
      return;
    }
    const controller = new AbortController();
    ocrControllerRef.current = controller;
    setOcrRunning(true);
    setOcrProgress({ value: 0, stage: "准备识别扫描页" });
    setInteractionMode("replace");
    deselect();
    const nextPages = textPages.map((page) => ({
      ...page,
      items: [...page.items],
      styles: { ...page.styles, OCR: { fontFamily: "sans-serif" } },
    }));
    let recognizedLines = 0;
    try {
      for (let i = 0; i < targets.length; i++) {
        const pageIndex = targets[i];
        const page = nextPages[pageIndex];
        setOcrProgress({ value: i / targets.length, stage: `渲染第 ${pageIndex + 1} 页` });
        const rendered = await session.render(pageIndex, {
          scale: 200 / 72,
          format: "png",
          signal: controller.signal,
        });
        if (!rendered.blob) throw new Error(`第 ${pageIndex + 1} 页渲染失败`);
        const ocr = await recognizeImages([{ pageNumber: pageIndex, blob: rendered.blob }], "chi_sim+eng", {
          signal: controller.signal,
          onProgress: (progress, stage) => setOcrProgress({
            value: (i + 0.15 + 0.8 * progress) / targets.length,
            stage: stage || `识别第 ${pageIndex + 1} 页`,
          }),
        });
        const items = ocrLinesToPageItems(
          ocr.results[0]?.lines || [],
          rendered.width,
          rendered.height,
          page.width,
          page.height,
        );
        nextPages[pageIndex] = { ...nextPages[pageIndex], items };
        recognizedLines += items.length;
        if (items.length > 0) setOcrPages((prev) => prev.includes(pageIndex) ? prev : [...prev, pageIndex]);
        setTextPages([...nextPages]);
        setOcrProgress({ value: (i + 1) / targets.length, stage: `完成第 ${pageIndex + 1} 页` });
      }
      if (recognizedLines === 0) throw new Error("没有识别到可编辑文字，请检查扫描清晰度");
      toast({ kind: "success", title: `OCR 完成，已生成 ${recognizedLines} 行可编辑文字`, message: "点击扫描页面上的文字行即可修改，导出仍为 PDF。" });
    } catch (err) {
      if (isAbortError(err)) {
        toast({ kind: "info", title: "已取消 OCR，已完成的识别结果仍保留" });
      } else {
        toast({ kind: "error", title: "OCR 识别失败", message: err instanceof Error ? err.message : "请重试" });
      }
    } finally {
      ocrControllerRef.current = null;
      setOcrRunning(false);
    }
  };

  useEffect(() => {
    if (!autoOcrRef.current || !session || !textPages || textLoading) return;
    autoOcrRef.current = false;
    if (textPages.some((page) => page.items.length === 0)) void recognizeScannedPages();
    else toast({ kind: "info", title: "这份 PDF 已有可编辑文字层，可直接点选修改" });
  }, [session, textPages, textLoading]);

  const handleInsertPointer = (e: ReactMouseEvent<HTMLElement>) => {
    const pageElement = e.currentTarget.closest("[data-edit-page]");
    if (!pageElement) return;
    const rect = pageElement.getBoundingClientRect();
    void handleInsertAt((e.clientX - rect.left) / scaleX, (e.clientY - rect.top) / scaleX);
  };

  const changeInteractionMode = (mode: InteractionMode) => {
    sampleRequestRef.current += 1;
    setSamplingKey(null);
    setSelectedKey(null);
    setDraft(null);
    setInteractionMode(mode);
  };

  const handleImageFile = async (file: File) => {
    if (!pageData) return;
    setImageLoading(true);
    try {
      const prepared = await readImageForPdf(file);
      const scale = Math.min(
        (pageData.width * 0.4) / prepared.naturalWidth,
        (pageData.height * 0.35) / prepared.naturalHeight,
      );
      const width = Math.max(12, prepared.naturalWidth * scale);
      const height = Math.max(12, prepared.naturalHeight * scale);
      const x0 = (pageData.width - width) / 2;
      const y0 = (pageData.height - height) / 2;
      const image: ImageEditState = {
        ...prepared,
        id: `image:${currentPage}:${++insertCounterRef.current}`,
        pageNumber: currentPage,
        bounds: { x0, y0, x1: x0 + width, y1: y0 + height },
      };
      setImages((prev) => [...prev, image]);
      setSelectedKey(image.id);
      setDraft(null);
      setInteractionMode("image");
    } catch (err) {
      toast({ kind: "error", title: "无法插入图片", message: err instanceof Error ? err.message : "请换一张图片重试" });
    } finally {
      setImageLoading(false);
    }
  };

  const removeImage = (id: string) => {
    setImages((prev) => prev.filter((image) => image.id !== id));
    if (selectedKey === id) deselect();
  };

  const patchImageById = (id: string, bounds: TextBounds) => {
    setImages((prev) => prev.map((image) => image.id === id ? { ...image, bounds } : image));
  };

  const handleImagePointerDown = (e: ReactPointerEvent<HTMLDivElement>, image: ImageEditState) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    imageDragRef.current = {
      id: image.id,
      mode: (e.target as HTMLElement).closest("[data-image-resize]") ? "resize" : "move",
      startX: e.clientX,
      startY: e.clientY,
      bounds: { ...image.bounds },
    };
    suppressClickRef.current = false;
    setSelectedKey(image.id);
  };

  const handleImagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = imageDragRef.current;
    if (!drag || !pageData) return;
    const dx = (e.clientX - drag.startX) / scaleX;
    const dy = (e.clientY - drag.startY) / scaleX;
    if (Math.abs(dx) + Math.abs(dy) > 1) suppressClickRef.current = true;
    const start = drag.bounds;
    const startWidth = start.x1 - start.x0;
    const startHeight = start.y1 - start.y0;
    if (drag.mode === "move") {
      const x0 = Math.max(0, Math.min(pageData.width - startWidth, start.x0 + dx));
      const y0 = Math.max(0, Math.min(pageData.height - startHeight, start.y0 + dy));
      patchImageById(drag.id, { x0, y0, x1: x0 + startWidth, y1: y0 + startHeight });
      return;
    }
    const aspect = startWidth / startHeight;
    let width = Math.max(12, Math.min(pageData.width - start.x0, startWidth + dx));
    let height = width / aspect;
    if (start.y0 + height > pageData.height) {
      height = pageData.height - start.y0;
      width = height * aspect;
    }
    patchImageById(drag.id, { ...start, x1: start.x0 + width, y1: start.y0 + height });
  };

  const handleImagePointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    imageDragRef.current = null;
  };

  const patchSelected = (patch: Partial<EditState>) => {
    if (!selectedKey) return;
    if (!editMap.has(selectedKey)) {
      if (draft && draft.id === selectedKey) {
        const materialized = { ...draft, ...patch };
        setEdits((prev) => [...prev, materialized]);
        setDraft(null);
      }
      return;
    }
    setEdits((prev) => prev.map((e) => (e.id === selectedKey ? { ...e, ...patch } : e)));
  };

  const applySelectedStyle = (patch: Partial<EditState>, rangeStyle: Omit<TextStyleRange, "start" | "end">) => {
    if (!selectedEdit) return;
    const selection = textSelection?.editId === selectedEdit.id ? textSelection : null;
    if (selection && selection.end > selection.start) {
      const prefix = selectedEdit.newText.slice(0, selection.start);
      const selected = selectedEdit.newText.slice(selection.start, selection.end);
      const start = Array.from(prefix).length;
      const end = start + Array.from(selected).length;
      if (end > start) {
        patchSelected({ styleRanges: applyRangeStyle(selectedEdit.styleRanges, start, end, rangeStyle) });
        return;
      }
    }
    patchSelected({ ...patch, styleRanges: undefined });
  };

  const selectedStyleState = () => {
    if (!selectedEdit) return null;
    const selection = textSelection?.editId === selectedEdit.id ? textSelection : null;
    let range: TextStyleRange | undefined;
    if (selection && selection.end > selection.start) {
      const start = Array.from(selectedEdit.newText.slice(0, selection.start)).length;
      const end = start + Array.from(selectedEdit.newText.slice(selection.start, selection.end)).length;
      range = selectedEdit.styleRanges?.find((item) => item.start <= start && item.end >= end);
    }
    const fontKey = range?.fontKey ?? selectedEdit.fontKey;
    return {
      bold: fontKey.endsWith("bold"),
      fontKey,
      useOriginalFont: range?.useOriginalFont ?? selectedEdit.useOriginalFont,
      customFontId: range && "customFontId" in range ? range.customFontId : selectedEdit.customFontId,
      unboldFontKey: range?.unboldFontKey ?? selectedEdit.unboldFontKey,
      unboldUseOriginalFont: range?.unboldUseOriginalFont ?? selectedEdit.unboldUseOriginalFont,
      unboldCustomFontId: range?.unboldCustomFontId ?? selectedEdit.unboldCustomFontId,
    };
  };

  const toggleBold = () => {
    const state = selectedStyleState();
    if (!state) return;
    const bold = !state.bold;
    const fontKey = boldVariant(state.fontKey, bold, bold ? undefined : state.unboldFontKey);
    const useOriginalFont = bold ? false : state.unboldUseOriginalFont ?? false;
    const customFontId = bold ? undefined : state.unboldCustomFontId;
    applySelectedStyle(
      {
        fontKey,
        useOriginalFont,
        customFontId,
        unboldFontKey: bold ? state.fontKey : undefined,
        unboldUseOriginalFont: bold ? state.useOriginalFont : undefined,
        unboldCustomFontId: bold ? state.customFontId : undefined,
      },
      {
        fontKey,
        useOriginalFont,
        customFontId,
        unboldFontKey: bold ? state.fontKey : undefined,
        unboldUseOriginalFont: bold ? state.useOriginalFont : undefined,
        unboldCustomFontId: bold ? state.customFontId : undefined,
      },
    );
  };

  const removeEdit = (id: string) => {
    setEdits((prev) => prev.filter((e) => e.id !== id));
    if (selectedKey === id) deselect();
  };

  const goToPage = (index: number) => {
    if (!textPages) return;
    const next = Math.max(0, Math.min(textPages.length - 1, index));
    if (next !== currentPage) {
      sampleRequestRef.current += 1;
      setSamplingKey(null);
      setDraft(null);
    }
    setCurrentPage(next);
    if (selectedKey && !selectedKey.startsWith(`${next}:`)) {
      setSelectedKey(null);
      setDraft(null);
    }
  };

  const patchEditById = (id: string, patch: Partial<EditState>) => {
    if (editMap.has(id)) setEdits((prev) => prev.map((edit) => edit.id === id ? { ...edit, ...patch } : edit));
    else if (draft?.id === id) setDraft({ ...draft, ...patch });
  };

  const handleDragStart = (e: ReactPointerEvent<HTMLButtonElement>, edit: EditState) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      id: edit.id,
      startX: e.clientX,
      startY: e.clientY,
      bounds: { ...edit.bounds },
      sourceBounds: { ...(edit.sourceBounds ?? edit.bounds) },
      offsetX: edit.offsetX ?? 0,
      offsetY: edit.offsetY ?? 0,
      anchorX: edit.anchorX,
      baselineY: edit.baselineY,
    };
    suppressClickRef.current = false;
    setSelectedKey(edit.id);
  };

  const handleDragMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || !pageData) return;
    const dx = (e.clientX - drag.startX) / scaleX;
    const dy = (e.clientY - drag.startY) / scaleX;
    if (Math.abs(dx) + Math.abs(dy) > 1) suppressClickRef.current = true;
    const width = drag.bounds.x1 - drag.bounds.x0;
    const topOffset = drag.baselineY - drag.bounds.y0;
    const bottomOffset = drag.bounds.y1 - drag.baselineY;
    const anchorX = Math.max(0, Math.min(pageData.width - 12, drag.anchorX + dx));
    const baselineY = Math.max(topOffset, Math.min(pageData.height - bottomOffset, drag.baselineY + dy));
    patchEditById(drag.id, {
      anchorX,
      baselineY,
      sourceBounds: drag.sourceBounds,
      offsetX: drag.offsetX + (anchorX - drag.anchorX),
      offsetY: drag.offsetY + (baselineY - drag.baselineY),
      bounds: {
        x0: anchorX,
        y0: baselineY - topOffset,
        x1: Math.min(pageData.width, anchorX + width),
        y1: baselineY + bottomOffset,
      },
    });
  };

  const handleDragEnd = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    dragRef.current = null;
  };

  const handleMatchLocalFont = async () => {
    if (!selectedEdit || fontBusy) return;
    if (typeof window.queryLocalFonts !== "function") {
      toast({ kind: "info", title: "当前浏览器不支持本机字体匹配", message: "请使用 Chrome / Edge，或点击旁边的「导入字体」选择 .ttf / .otf 字体文件。" });
      return;
    }
    setFontBusy(true);
    try {
      const matched = await matchLocalFont({
        baseFont: selectedEdit.originalBaseFont || "",
        bold: selectedEdit.originalBold ?? selectedEdit.fontKey.endsWith("bold"),
        italic: selectedEdit.originalItalic ?? false,
      });
      if (!matched) {
        toast({
          kind: "info",
          title: "未找到同名本机字体",
          message: `本机未安装与「${selectedEdit.originalBaseFont || selectedEdit.originalFontLabel}」匹配的字体重量版本。如果手里有字体文件，可点「导入字体」。`,
        });
        return;
      }
      setUserFonts((prev) => ({ ...prev, [matched.id]: { bytes: matched.bytes, label: matched.label } }));
      if (selectedEdit.forceCover || selectedEdit.mode === "insert" || !selectedEdit.useOriginalFont) {
        applySelectedStyle(
          { customFontId: matched.id, useOriginalFont: false },
          { customFontId: matched.id, useOriginalFont: false },
        );
        toast({ kind: "success", title: `已应用本机字体：${matched.label}` });
      } else {
        applySelectedStyle(
          { missingFontId: matched.id, useOriginalFont: true },
          { missingFontId: matched.id, useOriginalFont: true },
        );
        toast({
          kind: "success",
          title: `已匹配本机字体：${matched.label}`,
          message: "原嵌入字体的字保持原样，原字体子集缺少的新字将用这款完整的本机同名字体补全。",
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const denied = /notallowed|permission|denied/i.test(`${(err as DOMException)?.name} ${msg}`);
      toast({
        kind: "info",
        title: denied ? "未授予本机字体访问权限" : "本机字体匹配失败",
        message: denied ? "浏览器需要读取本机已安装字体才能匹配；你也可以改用「导入字体」手动选择字体文件。" : msg,
      });
    } finally {
      setFontBusy(false);
    }
  };

  const handleImportFontFile = async (file: File) => {
    if (!selectedEdit) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
      if (tag === "ttcf") {
        throw new Error("该文件是字体合集 .ttc，请导入单个 .ttf / .otf 字体文件");
      }
      const isTtfTag = bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0;
      if (tag !== "OTTO" && tag !== "true" && !isTtfTag) {
        throw new Error("不是有效的 OpenType / TrueType 字体文件");
      }
      const id = `file:${file.name}:${file.size}:${Date.now()}`;
      setUserFonts((prev) => ({ ...prev, [id]: { bytes, label: file.name } }));
      applySelectedStyle(
        { customFontId: id, useOriginalFont: false },
        { customFontId: id, useOriginalFont: false },
      );
      toast({ kind: "success", title: `已导入字体：${file.name}`, message: "选中的文字范围将使用这款字体的字形与度量。" });
    } catch (err) {
      toast({ kind: "error", title: "无法导入字体", message: err instanceof Error ? err.message : "字体文件无效" });
    }
  };

  const handleExport = () => {
    if (!originalFile || !textPages || actionableEditCount === 0 || saving) return;
    setSaving(true);
    const sorted = edits
      .filter((edit) => edit.mode !== "insert" || edit.newText.trim().length > 0)
      .sort((a, b) => a.pageNumber - b.pageNumber || a.segmentIndex - b.segmentIndex);
    const payload: TextEditSpec[] = sorted.map((edit) => buildTextEditSpec(edit, textPages[edit.pageNumber]));
    const [jobId] = submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files: [originalFile],
      config: {
        edits: payload,
        images: images.map((image) => ({
          pageNumber: image.pageNumber,
          bounds: image.bounds,
          imageBytes: image.imageBytes.slice(),
          imageMime: image.imageMime,
          name: image.name,
        })),
        originalFonts: originalFontsRef.current,
        userFonts: Object.fromEntries(Object.entries(userFonts).map(([id, v]) => [id, v.bytes])),
        outName: outName.trim() || "{name}-已编辑",
      },
      run: tool.run,
    });
    if (!jobId) {
      setSaving(false);
      return;
    }
    const finish = (jobs: ReturnType<typeof useJobsStore.getState>) => {
      const job = jobs.jobs.find((item) => item.id === jobId);
      if (!job) return;
      if (job.status === "done") {
        unsubscribe();
        setSaving(false);
        if (job.outputs[0]) downloadOutput(job.outputs[0]);
      } else if (job.status === "error" || job.status === "cancelled") {
        unsubscribe();
        setSaving(false);
      }
    };
    const unsubscribe = useJobsStore.subscribe(finish);
    finish(useJobsStore.getState());
    useUiStore.getState().setJobsOpen(true);
  };

  const resetProject = () => {
    sampleRequestRef.current += 1;
    setOriginalFile(null);
    setBytes(null);
    setTextPages(null);
    setEdits([]);
    setImages([]);
    setDraft(null);
    setSelectedKey(null);
    setInteractionMode("replace");
    setImageLoading(false);
    ocrControllerRef.current?.abort();
    ocrControllerRef.current = null;
    setOcrRunning(false);
    setOcrPages([]);
    setOcrProgress({ value: 0, stage: "" });
    setSamplingKey(null);
    insertCounterRef.current = 0;
    styleMapRef.current = null;
    stylePromiseRef.current = null;
    originalFontsRef.current = {};
    clearOriginalFontFaces();
    setUserFonts({});
    setPreviewError(null);
    setPreviewNotes([]);
    setConfirmReset(false);
    setError(null);
    setTextError(null);
  };

  const requestReset = () => {
    if (totalEditCount > 0) setConfirmReset(true);
    else resetProject();
  };

  if (!originalFile) {
    return (
      <div className="space-y-5">
        <Dropzone
          kind="pdf"
          onFiles={(files) => {
            if (files[0]) void loadFile(files[0]);
          }}
          title="拖入 PDF，开始改字"
          hint="点击页面文字行直接修改"
        />
        {loadingFile ? (
          <div className="flex items-center justify-center gap-2 text-[0.82rem] text-muted">
            <LoaderCircle className="h-4 w-4 animate-spin-slow" /> 正在读取文档…
          </div>
        ) : null}
        {error ? (
          <div className="rounded-xl border border-danger/25 bg-dangersoft px-4 py-3 text-[0.82rem] text-danger">{error}</div>
        ) : null}
      </div>
    );
  }

  const fatalError = error || sessionError || textError;
  const noTextLayer = textPages && textPages.every((p) => p.items.length === 0);

  if (textLoading || !textPages) {
    return (
      <div className="panel flex flex-col items-center justify-center gap-3 py-20">
        {fatalError ? (
          <>
            <div className="text-[0.86rem] font-medium text-danger">{fatalError}</div>
            <button type="button" className="btn btn-sm btn-quiet" onClick={resetProject}>重新选择文件</button>
          </>
        ) : (
          <>
            <LoaderCircle className="h-5 w-5 animate-spin-slow text-accent" />
            <div className="text-[0.84rem] text-ink2">正在分析「{originalFile.name}」的文字坐标与字体…</div>
            <div className="text-[0.7rem] text-muted">PDF.js 解析完成后即可在页面上点选文字</div>
          </>
        )}
      </div>
    );
  }

  if (noTextLayer && interactionMode === "replace") {
    return (
      <div className="space-y-4">
        <div className="panel grid gap-5 p-6 md:grid-cols-[minmax(0,1fr)_240px]">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-warn/30 bg-warnsoft text-warn">
              <Info className="h-4 w-4" />
            </span>
            <div>
              <h3 className="font-display text-xl text-ink">扫描 PDF 可以识别后直接编辑</h3>
              <p className="mt-1.5 max-w-2xl text-[0.82rem] leading-relaxed text-muted">
                「{originalFile.name}」没有可定位的文字层。使用本机 OCR 生成可点选的文字行，随后直接修改并导出 PDF，无需离开此页或重新导入。
              </p>
              {ocrRunning ? (
                <div className="mt-4 max-w-xl">
                  <div className="flex items-center justify-between gap-3 text-[0.72rem] text-muted">
                    <span>{ocrProgress.stage}</span>
                    <span className="font-mono">{Math.round(ocrProgress.value * 100)}%</span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-paper2" role="progressbar" aria-label="OCR 识别进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ocrProgress.value * 100)}>
                    <div className="h-full bg-accent transition-[width]" style={{ width: `${ocrProgress.value * 100}%` }} />
                  </div>
                </div>
              ) : null}
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void recognizeScannedPages()} disabled={ocrRunning}>
                  {ocrRunning ? <LoaderCircle className="h-3.5 w-3.5 animate-spin-slow" /> : <Sparkles className="h-3.5 w-3.5" />}
                  {ocrRunning ? "正在识别并生成可编辑文字" : "OCR 识别并编辑"}
                </button>
                {ocrRunning ? (
                  <button type="button" className="btn btn-sm btn-quiet" onClick={() => ocrControllerRef.current?.abort()}>取消 OCR</button>
                ) : null}
                <button type="button" className="btn btn-sm btn-quiet" onClick={() => setInteractionMode("insert")} disabled={ocrRunning}>
                  <Plus className="h-3.5 w-3.5" /> 直接插入文字
                </button>
                <button type="button" className="btn btn-sm btn-quiet" onClick={() => setInteractionMode("image")} disabled={ocrRunning}>
                  <ImagePlus className="h-3.5 w-3.5" /> 插入图片
                </button>
                <button type="button" className="btn btn-sm btn-quiet" onClick={resetProject} disabled={ocrRunning}>
                  重新选择文件
                </button>
              </div>
            </div>
          </div>
          {pageData ? (
            <div data-edit-page className="mx-auto w-fit overflow-hidden rounded-lg border border-line bg-paper2 shadow-sm">
              <SessionPageImage
                session={session}
                pageIndex={currentPage}
                pageWidth={pageData.width}
                pageHeight={pageData.height}
                width={240}
                format="jpeg"
                quality={0.9}
                alt={`${originalFile.name} 首页预览`}
              />
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  const renderEditPreview = (edit: EditState) => {
    const key = edit.id;
    const left = edit.bounds.x0 * scaleX;
    const top = edit.bounds.y0 * scaleX;
    const width = Math.max(6, (edit.bounds.x1 - edit.bounds.x0) * scaleX);
    const height = Math.max(8, (edit.bounds.y1 - edit.bounds.y0) * scaleX);
    const selected = selectedKey === key;
    const baseFontSize = (edit.customSize.trim() ? Number(edit.customSize) || edit.fontSize : edit.fontSize) * scaleX;
    const activeStandard = edit.useOriginalFont ? edit.standardFont : undefined;
    const activeEmbedded = edit.useOriginalFont ? edit.embeddedFontId : undefined;
    const weight = activeStandard
      ? /Bold/.test(activeStandard) ? 700 : 400
      : edit.fontKey.endsWith("bold") ? 700 : 400;
    const italic = !!activeStandard && /Italic|Oblique/.test(activeStandard);
    const family = cssFontFamily(edit.fontKey, activeStandard, activeEmbedded);
    let previewFontSize = Math.max(5, baseFontSize);
    if (!edit.wrap && edit.autoShrink && edit.newText) {
      const natural = measureTextWidth(edit.newText, `${italic ? "italic " : ""}${weight} ${Math.max(5, baseFontSize)}px ${family}`);
      if (natural > width && natural > 0) previewFontSize = Math.max(4, (Math.max(5, baseFontSize) * width) / natural);
    }
    const title = edit.mode === "insert" ? `新增文字：${edit.newText || "空白"}` : `正在编辑：${edit.originalText}`;
    return (
      <button
        key={key}
        type="button"
        data-testid={edit.mode === "insert" ? "inserted-text" : undefined}
        onClick={(e) => {
          e.stopPropagation();
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          if (interactionMode === "insert") {
            handleInsertPointer(e);
            return;
          }
          sampleRequestRef.current += 1;
          setSamplingKey(null);
          setDraft(null);
          setSelectedKey(key);
        }}
        onPointerDown={(e) => handleDragStart(e, edit)}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragEnd}
        onKeyDown={(e) => {
          if (edit.mode !== "insert" || !pageData || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
          const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
          const topOffset = edit.baselineY - edit.bounds.y0;
          const bottomOffset = edit.bounds.y1 - edit.baselineY;
          const anchorX = Math.max(0, Math.min(pageData.width - 12, edit.anchorX + dx));
          const baselineY = Math.max(topOffset, Math.min(pageData.height - bottomOffset, edit.baselineY + dy));
          patchEditById(edit.id, {
            anchorX,
            baselineY,
            bounds: {
              x0: anchorX,
              y0: baselineY - topOffset,
              x1: Math.min(pageData.width, anchorX + (edit.bounds.x1 - edit.bounds.x0)),
              y1: baselineY + bottomOffset,
            },
          });
        }}
        className={cn(
          "absolute block text-left",
          edit.mode === "insert" ? "cursor-move" : "cursor-text",
          selected ? "z-20 shadow-[0_0_0_1.5px_var(--c-accent)]" : "z-10 hover:shadow-[0_0_0_1px_rgba(46,107,87,0.55)]",
        )}
        style={{
          left,
          top,
          width: edit.wrap ? width : "max-content",
          minWidth: width,
          minHeight: height,
          backgroundColor: edit.mode === "insert" ? "transparent" : edit.coverColorHex,
        }}
        title={title}
        aria-label={title}
      >
        {edit.newText ? (
          <span
            className="block"
            style={{
              color: edit.colorHex,
              fontFamily: family,
              fontWeight: weight,
              fontStyle: italic ? "italic" : "normal",
              fontSize: `${previewFontSize}px`,
              lineHeight: 1.28,
              whiteSpace: edit.wrap ? "pre-wrap" : "nowrap",
              wordBreak: edit.wrap ? "break-word" : "normal",
              textAlign: edit.align,
              width: "100%",
              overflow: "visible",
            }}
          >
            {edit.newText}
          </span>
        ) : (
          <span className={cn("flex h-full items-center justify-center text-[0.55rem]", edit.mode === "insert" ? "text-accent" : "text-danger/80")}>
            {edit.mode === "insert" ? "（输入文字）" : "（将删除原文）"}
          </span>
        )}
        {selected ? (
          <span className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-accent text-accentink shadow" aria-hidden>
            <Pencil className="h-2.5 w-2.5" />
          </span>
        ) : null}
      </button>
    );
  };

  const renderCommittedHitbox = (edit: EditState) => {
    const key = edit.id;
    const left = edit.bounds.x0 * scaleX;
    const top = edit.bounds.y0 * scaleX;
    const width = Math.max(6, (edit.bounds.x1 - edit.bounds.x0) * scaleX);
    const height = Math.max(8, (edit.bounds.y1 - edit.bounds.y0) * scaleX);
    const selected = selectedKey === key;
    const title = `正在编辑：${edit.originalText}`;
    return (
      <button
        key={key}
        type="button"
        data-testid="committed-edit-hitbox"
        onPointerDown={(e) => handleDragStart(e, edit)}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragEnd}
        onClick={(e) => {
          e.stopPropagation();
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          if (interactionMode === "insert") {
            handleInsertPointer(e);
            return;
          }
          sampleRequestRef.current += 1;
          setSamplingKey(null);
          setDraft(null);
          setSelectedKey(key);
        }}
        className={cn(
          "absolute block cursor-move bg-transparent text-left",
          selected ? "z-20 shadow-[0_0_0_1.5px_var(--c-accent)]" : "z-10 hover:shadow-[0_0_0_1px_rgba(46,107,87,0.55)]",
        )}
        style={{
          left,
          top,
          width: edit.wrap ? width : "max-content",
          minWidth: width,
          minHeight: height,
          backgroundColor: "transparent",
        }}
        title={title}
        aria-label={title}
      >
        <span
          aria-hidden
          className="block"
          style={{
            visibility: "hidden",
            fontSize: `${Math.max(5, edit.fontSize * scaleX)}px`,
            lineHeight: 1.28,
            whiteSpace: edit.wrap ? "pre-wrap" : "nowrap",
          }}
        >
          {edit.newText || " "}
        </span>
        {selected ? (
          <span className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-accent text-accentink shadow" aria-hidden>
            <Pencil className="h-2.5 w-2.5" />
          </span>
        ) : null}
      </button>
    );
  };

  const renderImagePreview = (image: ImageEditState) => {
    const selected = selectedKey === image.id;
    return (
      <div
        key={image.id}
        role="button"
        tabIndex={0}
        data-testid="inserted-image"
        aria-label={`插入图片 ${image.name}`}
        title={image.name}
        className={cn(
          "absolute cursor-move touch-none select-none",
          selected ? "z-30 shadow-[0_0_0_1.5px_var(--c-accent)]" : "z-20 hover:shadow-[0_0_0_1px_var(--c-accent)]",
        )}
        style={{
          left: image.bounds.x0 * scaleX,
          top: image.bounds.y0 * scaleX,
          width: (image.bounds.x1 - image.bounds.x0) * scaleX,
          height: (image.bounds.y1 - image.bounds.y0) * scaleX,
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          setSelectedKey(image.id);
          setDraft(null);
        }}
        onPointerDown={(e) => handleImagePointerDown(e, image)}
        onPointerMove={handleImagePointerMove}
        onPointerUp={handleImagePointerEnd}
        onPointerCancel={handleImagePointerEnd}
        onKeyDown={(e) => {
          if (!pageData || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
          const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
          const width = image.bounds.x1 - image.bounds.x0;
          const height = image.bounds.y1 - image.bounds.y0;
          const x0 = Math.max(0, Math.min(pageData.width - width, image.bounds.x0 + dx));
          const y0 = Math.max(0, Math.min(pageData.height - height, image.bounds.y0 + dy));
          patchImageById(image.id, { x0, y0, x1: x0 + width, y1: y0 + height });
        }}
      >
        <img src={image.dataUrl} alt="" draggable={false} className="pointer-events-none h-full w-full object-contain" />
        {selected ? (
          <span data-image-resize aria-hidden className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-[3px] border border-accent bg-panel shadow" />
        ) : null}
      </div>
    );
  };

  return (
    <div className="text-edit-studio flex min-h-0 flex-1 flex-col lg:h-full">
      <div className="grid gap-3 lg:min-h-0 lg:flex-1 lg:grid-cols-[332px_minmax(0,1fr)_210px]">
        {/* Editor panel */}
        <div className="editor-panel panel order-2 min-h-0 overflow-y-auto overflow-x-hidden p-3.5 lg:order-1">
            <div className="mb-3">
              <Segmented
                block
                value={interactionMode}
                onChange={changeInteractionMode}
                options={[
                  { value: "replace", label: "修改文字" },
                  { value: "insert", label: "插入文字" },
                  { value: "image", label: "插入图片" },
                ]}
              />
            </div>
            <input
              ref={imageInputRef}
              type="file"
              className="hidden"
              accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,.png,.jpg,.jpeg,.webp,.gif,.bmp"
              tabIndex={-1}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImageFile(file);
                e.target.value = "";
              }}
            />
            {selectedImage ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/10 text-accent">
                      <ImagePlus className="h-3.5 w-3.5" />
                    </span>
                    <div className="text-[0.84rem] font-semibold text-ink">第 {selectedImage.pageNumber + 1} 页图片</div>
                  </div>
                  <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={deselect} aria-label="关闭图片面板">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="checker flex h-28 items-center justify-center overflow-hidden rounded-lg border border-line p-2">
                  <img src={selectedImage.dataUrl} alt={selectedImage.name} className="max-h-full max-w-full object-contain" draggable={false} />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[0.78rem] font-medium text-ink" title={selectedImage.name}>{selectedImage.name}</div>
                  <div className="mt-0.5 font-mono text-[0.66rem] text-muted">原始尺寸 {selectedImage.naturalWidth} × {selectedImage.naturalHeight}</div>
                </div>
                <p className="text-[0.72rem] leading-relaxed text-muted">拖动图片移动位置，拖动右下角缩放手柄调整大小；方向键可微调位置。</p>
                <div className="flex items-center gap-2 border-t border-line pt-2.5">
                  <button type="button" className="btn btn-sm btn-primary flex-1" onClick={deselect}>
                    <Check className="h-3.5 w-3.5" /> 完成
                  </button>
                  <button type="button" className="btn btn-sm btn-quiet" onClick={() => removeImage(selectedImage.id)}>
                    <Trash2 className="h-3.5 w-3.5" /> 删除图片
                  </button>
                </div>
              </div>
            ) : selectedEdit ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/10 text-accent">
                      <Type className="h-3.5 w-3.5" />
                    </span>
                    <div className="text-[0.84rem] font-semibold text-ink">
                      {selectedEdit.mode === "insert" ? "插入到第" : "编辑第"} {selectedEdit.pageNumber + 1} 页文字
                    </div>
                  </div>
                  <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={deselect} aria-label="关闭编辑面板">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {selectedEdit.mode === "replace" ? (
                  <div className="original-text-row truncate text-[0.72rem] text-muted" title={selectedEdit.originalText}>
                    原文：{selectedEdit.originalText}
                  </div>
                ) : null}

                <Field label={selectedEdit.mode === "insert" ? "文字内容" : "替换为"}>
                  <textarea
                    ref={textareaRef}
                    className="textarea !min-h-[52px] !text-[0.78rem]"
                    rows={2}
                    autoFocus
                    value={selectedEdit.newText}
                    onSelect={(e) => setTextSelection({
                      editId: selectedEdit.id,
                      start: e.currentTarget.selectionStart,
                      end: e.currentTarget.selectionEnd,
                    })}
                    onChange={(e) => {
                      setTextSelection(null);
                      patchSelected({ newText: e.target.value, styleRanges: undefined });
                    }}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
                        e.preventDefault();
                        toggleBold();
                        return;
                      }
                      if (selectedEdit.mode !== "insert") return;
                      if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key === "Enter")) {
                        e.preventDefault();
                        deselect();
                        setInteractionMode("replace");
                      }
                    }}
                    placeholder={selectedEdit.mode === "insert" ? "输入要插入的文字" : "输入新文字，留空则删除"}
                  />
                </Field>
                <p className="-mt-1 text-[0.68rem] leading-relaxed text-muted">
                  {textSelection?.editId === selectedEdit.id && textSelection.end > textSelection.start
                    ? `已选中 ${Array.from(selectedEdit.newText.slice(textSelection.start, textSelection.end)).length} 个字符，字体、加粗和文字颜色只调整选区。`
                    : "要只改部分文字，请先在输入框中选中字符；未选中时调整整段。"}
                </p>

                <Field label="字体" hint={`${selectedEdit.mode === "insert" ? "附近文字" : "原字体"}：${selectedEdit.originalFontLabel || FONT_LABELS[selectedEdit.originalFontGuess]}`}>
                  <div className="flex items-center gap-2">
                    <FontPicker
                      value={
                        selectedEdit.customFontId
                          ? `user:${selectedEdit.customFontId}`
                          : selectedEdit.useOriginalFont && (selectedEdit.standardFont || selectedEdit.embeddedFontId || selectedEdit.runIds?.length)
                            ? "original"
                            : boldVariant(selectedEdit.fontKey, false, selectedEdit.unboldFontKey)
                      }
                      options={[
                        ...((selectedEdit.standardFont || selectedEdit.embeddedFontId || selectedEdit.runIds?.length) && !selectedEdit.forceCover
                          ? [{ value: "original", label: `原字体 · ${selectedEdit.originalFontLabel || selectedEdit.standardFont}`, fontFamily: cssFontFamily(selectedEdit.fontKey, selectedEdit.standardFont, selectedEdit.embeddedFontId) }]
                          : []),
                        ...FONT_KEYS.map((key) => ({
                          value: key as string,
                          label: FONT_LABELS[key],
                          fontFamily: cssFontFamily(key),
                          fontWeight: 400,
                        })),
                        ...Object.entries(userFonts).map(([id, f]) => ({ value: `user:${id}`, label: `本机/导入字体 · ${f.label}` })),
                      ]}
                      onChange={(v) => {
                        if (v === "original") {
                          applySelectedStyle(
                            { useOriginalFont: true, customFontId: undefined },
                            {
                              useOriginalFont: true,
                              customFontId: undefined,
                              standardFont: selectedEdit.standardFont,
                              embeddedFontId: selectedEdit.embeddedFontId,
                              missingFontId: selectedEdit.missingFontId,
                            },
                          );
                        } else if (v.startsWith("user:")) {
                          const customFontId = v.slice(5);
                          applySelectedStyle(
                            { customFontId, useOriginalFont: false },
                            { customFontId, useOriginalFont: false },
                          );
                        } else {
                          const fontKey = v as TextEditFontKey;
                          applySelectedStyle(
                            { fontKey, useOriginalFont: false, customFontId: undefined },
                            { fontKey, useOriginalFont: false, customFontId: undefined },
                          );
                        }
                      }}
                    />
                    <button
                      type="button"
                      className={cn("btn btn-sm h-9 w-9 shrink-0 p-0", selectedStyleState()?.bold ? "btn-primary" : "btn-quiet")}
                      onClick={toggleBold}
                      aria-label="加粗"
                      aria-pressed={selectedStyleState()?.bold ?? false}
                      title="加粗（Ctrl/⌘+B）；有选区时只加粗选区"
                    >
                      <Bold className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet flex-1"
                      onClick={() => void handleMatchLocalFont()}
                      disabled={fontBusy}
                      title="读取本机已安装字体，按原字体的 PostScript 名称与字重精确匹配完整字体"
                    >
                      {fontBusy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin-slow" /> : <Sparkles className="h-3.5 w-3.5" />}
                      {fontBusy ? "匹配中…" : "本机匹配原字体"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      onClick={() => fontFileInputRef.current?.click()}
                      title="导入 .ttf 或 .otf 字体文件，让新文字使用同一款完整字体"
                    >
                      <Upload className="h-3.5 w-3.5" /> 导入字体
                    </button>
                    <input
                      ref={fontFileInputRef}
                      type="file"
                      accept=".ttf,.otf"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void handleImportFontFile(file);
                        e.target.value = "";
                      }}
                    />
                  </div>
                  {selectedEdit.customFontId ? (
                    <p className="mt-1.5 text-[0.68rem] leading-relaxed text-accent">
                      新文字整段使用：{userFonts[selectedEdit.customFontId]?.label || "自定义字体"}
                    </p>
                  ) : selectedEdit.missingFontId ? (
                    <div className="mt-1.5 flex items-center justify-between text-[0.68rem] text-accent">
                      <span>缺字将用完整本机/导入字体补全</span>
                      <button type="button" className="text-muted hover:text-ink" onClick={() => patchSelected({ missingFontId: undefined })}>取消</button>
                    </div>
                  ) : null}
                </Field>

                {selectedEdit.forceCover ? (
                  <div className="rounded-lg border border-accent/20 bg-accent/5 px-3 py-2 text-[0.7rem] leading-relaxed text-ink2">
                    这是扫描/OCR 文字行。已按原纸纹与墨迹颗粒生成背景修复底图，并按原墨迹基线、字宽和墨色写入新文字，其他区域保持不变。
                  </div>
                ) : null}

                {selectedEdit.lowContrast ? (
                  <div className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warnsoft px-3 py-2 text-[0.7rem] leading-relaxed text-warn">
                    <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    这段文字与背景对比很低，可能是扫描件隐藏文字层，修改后会叠加在原图上。
                  </div>
                ) : null}

                <div className="editor-options space-y-2.5 border-t border-line pt-2.5">
                  <div className="grid grid-cols-[104px_minmax(0,1fr)] items-end gap-2.5">
                    <Field label="字号覆盖">
                      <input
                        type="number"
                        min={4}
                        max={200}
                        step={0.5}
                        className="input font-mono"
                        value={selectedEdit.customSize}
                        onChange={(e) => patchSelected({ customSize: e.target.value })}
                        placeholder={`自动 ${selectedEdit.fontSize.toFixed(1)}`}
                      />
                    </Field>
                    <Field label="对齐方式">
                      <Segmented
                        block
                        value={selectedEdit.align}
                        onChange={(align) => patchSelected({ align })}
                        options={[
                          { value: "left", label: "左" },
                          { value: "center", label: "中" },
                          { value: "right", label: "右" },
                        ]}
                      />
                    </Field>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <Toggle
                      checked={selectedEdit.autoShrink}
                      onChange={(autoShrink) => patchSelected({ autoShrink })}
                      label="缩小适应"
                      ariaLabel="超出时缩小字号"
                    />
                    <Toggle
                      checked={selectedEdit.wrap}
                      onChange={(wrap) => patchSelected({ wrap })}
                      label="自动换行"
                    />
                  </div>

                  <div className={cn("color-grid gap-2", selectedEdit.mode === "replace" && !selectedEdit.coverImage && "grid grid-cols-2")}>
                    <ColorField
                      label="文字颜色"
                      value={selectedEdit.colorHex}
                      onChange={(colorHex) => applySelectedStyle(
                        { colorHex },
                        { color: rgbUnit(colorHex, { r: 0.1, g: 0.1, b: 0.1 }) },
                      )}
                    />
                    {selectedEdit.mode === "replace" && !selectedEdit.coverImage ? (
                      <ColorField
                        label="遮盖色"
                        value={selectedEdit.coverColorHex}
                        onChange={(coverColorHex) => patchSelected({ coverColorHex })}
                      />
                    ) : null}
                  </div>
                </div>

                {isDraft ? (
                  <div className="border-t border-line pt-2.5">
                    <button type="button" className="btn btn-sm btn-quiet btn-block" onClick={() => { deselect(); setInteractionMode("replace"); }}>
                      取消
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 border-t border-line pt-2.5">
                    <button type="button" className="btn btn-sm btn-primary flex-1" onClick={() => { deselect(); setInteractionMode("replace"); }}>
                      <Check className="h-3.5 w-3.5" /> 完成
                    </button>
                    <button type="button" className="btn btn-sm btn-quiet" onClick={() => removeEdit(selectedEdit.id)}>
                      {selectedEdit.mode === "insert" ? <Trash2 className="h-3.5 w-3.5" /> : <Undo2 className="h-3.5 w-3.5" />}
                      {selectedEdit.mode === "insert" ? "删除" : "还原原文"}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-line bg-paper2 text-accent">
                    {interactionMode === "insert" ? <Plus className="h-3.5 w-3.5" /> : interactionMode === "image" ? <ImagePlus className="h-3.5 w-3.5" /> : <MousePointer2 className="h-3.5 w-3.5" />}
                  </span>
                  <div className="text-[0.82rem] font-semibold text-ink">
                    {interactionMode === "insert" ? "点击页面插入文字" : interactionMode === "image" ? "把图片放到当前页" : "选择要修改的文字"}
                  </div>
                </div>
                <p className="text-[0.74rem] leading-relaxed text-muted">
                  {interactionMode === "insert"
                    ? "自动继承附近文字样式；插入后可拖动，方向键微调。"
                    : interactionMode === "image"
                      ? "支持 JPG、PNG、WebP、GIF、BMP；图片会先放在页面中央。"
                      : "点击页面中的任意一行文字开始修改。"}
                </p>
                {interactionMode === "image" ? (
                  <button type="button" className="btn btn-sm btn-primary btn-block" onClick={() => imageInputRef.current?.click()} disabled={imageLoading}>
                    {imageLoading ? <LoaderCircle className="h-3.5 w-3.5 animate-spin-slow" /> : <ImagePlus className="h-3.5 w-3.5" />}
                    {imageLoading ? "正在读取图片…" : "选择图片"}
                  </button>
                ) : null}
                {ocrRunning ? (
                  <div className="rounded-lg border border-line bg-paper2/60 p-2.5">
                    <div className="flex items-center gap-2 text-[0.7rem] text-muted">
                      <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin-slow text-accent" />
                      <span className="min-w-0 flex-1 truncate">{ocrProgress.stage}</span>
                      <span className="font-mono">{Math.round(ocrProgress.value * 100)}%</span>
                    </div>
                    <div className="mt-2 h-1 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="OCR 识别进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ocrProgress.value * 100)}>
                      <div className="h-full bg-accent" style={{ width: `${ocrProgress.value * 100}%` }} />
                    </div>
                    <button type="button" className="mt-2 text-[0.68rem] text-muted hover:text-danger" onClick={() => ocrControllerRef.current?.abort()}>取消 OCR</button>
                  </div>
                ) : null}
                {samplingKey ? (
                  <div className="flex items-center gap-2 text-[0.72rem] text-muted">
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin-slow" /> 正在采样文字与背景颜色…
                  </div>
                ) : null}
              </div>
            )}
        </div>

        {/* Viewer */}
        <div className="panel order-1 flex min-w-0 flex-col overflow-hidden lg:order-2">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2">
            <span className="truncate text-[0.8rem] font-semibold text-ink max-w-[200px]" title={originalFile.name}>
              {originalFile.name}
            </span>
            <div className="ml-auto flex items-center gap-1">
              <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => goToPage(currentPage - 1)} disabled={currentPage <= 0} aria-label="上一页">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-[64px] text-center font-mono text-[0.72rem] tabular-nums text-ink2">
                {currentPage + 1} / {textPages.length}
              </span>
              <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => goToPage(currentPage + 1)} disabled={currentPage >= textPages.length - 1} aria-label="下一页">
                <ChevronRight className="h-4 w-4" />
              </button>
              <span className="mx-1 h-4 w-px bg-line" />
              <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.15).toFixed(2)))} aria-label="缩小">
                <ZoomOut className="h-4 w-4" />
              </button>
              <span className="w-10 text-center font-mono text-[0.68rem] tabular-nums text-muted">{Math.round(zoom * 100)}%</span>
              <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => setZoom((z) => Math.min(2.2, +(z + 0.15).toFixed(2)))} aria-label="放大">
                <ZoomIn className="h-4 w-4" />
              </button>
              <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => setZoom(1)} title="适应宽度" aria-label="适应宽度">
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
              <button type="button" className="btn btn-sm btn-ghost ml-1" onClick={requestReset}>
                重新选择
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm ml-1"
                onClick={handleExport}
                disabled={actionableEditCount === 0 || samplingKey !== null || imageLoading || ocrRunning || saving}
                title={actionableEditCount === 0 ? "请先修改文字或插入内容" : "保存修改后的 PDF 并自动下载"}
              >
                <Download className="h-3.5 w-3.5" />
                {saving ? "保存中…" : "保存 PDF"}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  if (!originalFile) return;
                  setOutName(`${baseName(originalFile.name)}-已编辑`);
                  setExportOpen(true);
                }}
                disabled={actionableEditCount === 0 || saving}
                title="修改输出文件名"
              >
                重命名
              </button>
            </div>
          </div>

          {pageData && pageData.items.length === 0 ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-warnsoft px-4 py-2 text-[0.72rem] text-warn">
              <span>第 {currentPage + 1} 页是扫描页，可识别后修改，也可直接插入文字和图片。</span>
              <button type="button" className="btn btn-sm btn-quiet" onClick={() => void recognizeScannedPages()} disabled={ocrRunning}>
                <Sparkles className="h-3.5 w-3.5" /> OCR 识别扫描页并编辑
              </button>
            </div>
          ) : null}

          <div ref={viewerRef} className="min-h-[240px] flex-1 overflow-auto p-3 lg:min-h-0" style={{ background: "var(--c-surface-2)" }}>
            {pageData ? (
              <div className="mx-auto" style={{ width: displayWidth }}>
                <div
                  data-edit-page
                  className={cn(
                    "relative overflow-hidden rounded-md border border-line bg-panel shadow-[0_18px_50px_-30px_rgba(0,0,0,0.45)]",
                    interactionMode === "insert" && "cursor-crosshair",
                  )}
                  style={{ width: displayWidth, height: pageHeightPx }}
                >
                  <SessionPageImage
                    session={(replacePreviewSpecs.length > 0 && previewPdfSession) ? previewPdfSession : session}
                    pageIndex={currentPage}
                    pageWidth={pageData.width}
                    pageHeight={pageData.height}
                    width={displayWidth}
                    format="png"
                    sharp
                    className="!bg-panel"
                  />
                  <div
                    className="absolute inset-0"
                    onClick={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (interactionMode === "insert") handleInsertPointer(e);
                      else deselect();
                    }}
                  >
                    {replacePreviewSpecs.length > 0 && !previewReady && !previewError ? (
                      <div className="pointer-events-none absolute right-3 top-3 z-30 rounded bg-panel/90 px-2 py-0.5 text-[0.65rem] text-muted shadow">
                        正在更新真实字体预览…
                      </div>
                    ) : null}
                    {previewError ? (
                      <div className="absolute left-3 right-3 top-3 z-40 rounded-lg border border-danger/30 bg-panel/95 px-3 py-2 text-[0.72rem] text-danger shadow">
                        预览生成失败：{previewError}（可继续编辑，导出结果请以任务报告为准）
                      </div>
                    ) : previewNotes.length > 0 ? (
                      <div className="pointer-events-none absolute left-3 top-3 z-30 max-w-[72%] rounded-lg border border-warn/30 bg-panel/95 px-2.5 py-1.5 text-[0.68rem] leading-relaxed text-warn shadow">
                        {previewNotes.join("；")}
                      </div>
                    ) : null}
                    {segments.map((seg, segIndex) => {
                      const key = `${currentPage}:${segIndex}`;
                      const edit = editMap.get(key);
                      const left = seg.x0 * scaleX;
                      const top = seg.yTop * scaleX;
                      const width = Math.max(6, (seg.x1 - seg.x0) * scaleX);
                      const height = Math.max(8, (seg.yBottom - seg.yTop) * scaleX);
                      const selected = selectedKey === key;
                      const isSampling = samplingKey === key;
                      if (edit && edit.mode === "replace") return renderCommittedHitbox(edit);
                      if (edit) return renderEditPreview(edit);
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={(e) => {
                            if (interactionMode === "insert") handleInsertPointer(e);
                            else if (interactionMode === "replace") void handleSelectSegment(segIndex);
                            else deselect();
                          }}
                          className={cn(
                            "absolute rounded-[2px] transition-colors",
                            selected
                              ? "bg-accent/5 shadow-[inset_0_0_0_1.5px_var(--c-accent)]"
                              : "hover:bg-accent/10 hover:shadow-[inset_0_0_0_1px_rgba(195,74,44,0.55)]",
                          )}
                          style={{ left, top, width, height }}
                          title={`点击编辑：${seg.text.slice(0, 40)}`}
                          aria-label={`编辑文字 ${seg.text.slice(0, 20)}`}
                        >
                          {isSampling ? (
                            <span className="flex h-full w-full items-center justify-center bg-accent/10">
                              <LoaderCircle className="h-3 w-3 animate-spin-slow text-accent" />
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                    {edits
                      .filter((edit) => edit.mode === "insert" && edit.pageNumber === currentPage)
                      .map(renderEditPreview)}
                    {draft?.mode === "insert" && draft.pageNumber === currentPage && !editMap.has(draft.id)
                      ? renderEditPreview(draft)
                      : null}
                    {images.filter((image) => image.pageNumber === currentPage).map(renderImagePreview)}
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* thumbnails */}
          {textPages.length > 1 ? (
          <div className="flex shrink-0 gap-2 overflow-x-auto border-t border-line bg-panel p-2">
            {textPages.map((page, index) => {
              const count = edits.filter((e) => e.pageNumber === index).length + images.filter((image) => image.pageNumber === index).length;
              return (
                <PageThumb
                  key={index}
                  session={session}
                  pageIndex={index}
                  pageWidth={page.width}
                  pageHeight={page.height}
                  width={58}
                  active={index === currentPage}
                  onClick={() => goToPage(index)}
                  badge={
                    count > 0 ? (
                      <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 font-mono text-[0.55rem] font-bold text-accentink">
                        {count}
                      </span>
                    ) : undefined
                  }
                />
              );
            })}
          </div>
          ) : null}
        </div>


        {/* Edit list */}
        <div className="panel order-3 min-h-0 overflow-y-auto overflow-x-hidden p-2.5 lg:order-3">
          <div className="mb-2 flex items-center justify-between">
            <div className="text-[0.8rem] font-semibold text-ink">修改列表</div>
            <span className="font-mono text-[0.64rem] text-muted">{totalEditCount} 项</span>
          </div>
          {totalEditCount === 0 ? (
            <div className="rounded-lg border border-dashed border-line px-3 py-5 text-center text-[0.72rem] text-muted">
              还没有修改。点击页面文字即可添加第一项。
            </div>
          ) : (
            <div className="space-y-1.5">
              {images.map((image) => (
                <div
                  key={image.id}
                  className={cn(
                    "group flex items-center gap-2 rounded-lg border px-2.5 py-2 transition",
                    selectedKey === image.id ? "border-accent/55 bg-accent/5" : "border-line bg-panel hover:border-linestrong",
                  )}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    onClick={() => {
                      setDraft(null);
                      setCurrentPage(image.pageNumber);
                      setSelectedKey(image.id);
                    }}
                  >
                    <img src={image.dataUrl} alt="" className="h-8 w-8 shrink-0 rounded border border-line object-cover" draggable={false} />
                    <span className="min-w-0">
                      <span className="block text-[0.62rem] text-muted">第 {image.pageNumber + 1} 页 · 图片</span>
                      <span className="block truncate text-[0.72rem] text-ink">{image.name}</span>
                    </span>
                  </button>
                  <button type="button" className="btn btn-icon btn-sm btn-ghost opacity-60 hover:!text-danger group-hover:opacity-100" onClick={() => removeImage(image.id)} aria-label={`移除图片 ${image.name}`}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              {edits.map((edit) => (
                <div
                  key={edit.id}
                  className={cn(
                    "group flex items-center gap-2 rounded-lg border px-2.5 py-2 transition",
                    selectedKey === edit.id ? "border-accent/55 bg-accent/5" : "border-line bg-panel hover:border-linestrong",
                  )}
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() => {
                      sampleRequestRef.current += 1;
                      setSamplingKey(null);
                      setDraft(null);
                      setCurrentPage(edit.pageNumber);
                      setSelectedKey(edit.id);
                    }}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-paper2 px-1.5 py-0.5 font-mono text-[0.58rem] text-muted">P{edit.pageNumber + 1}</span>
                      <span className={cn("truncate text-[0.72rem] text-ink2", edit.mode === "replace" && "line-through decoration-faint/70")}>
                        {edit.mode === "insert" ? "新增文字" : edit.originalText}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1 text-[0.72rem] text-ink">
                      <ArrowRight className="h-3 w-3 shrink-0 text-faint" />
                      <span className="truncate">{edit.newText || (edit.mode === "insert" ? "（空白文字框）" : "（删除原文）")}</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon btn-sm btn-ghost opacity-60 hover:!text-danger group-hover:opacity-100"
                    onClick={() => removeEdit(edit.id)}
                    aria-label="移除此项修改"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {totalEditCount > 0 ? (
            <button
              type="button"
              className="mt-2.5 text-[0.68rem] text-muted hover:text-danger"
              onClick={() => {
                const snapshot = [...edits];
                const imageSnapshot = [...images];
                setEdits([]);
                setImages([]);
                deselect();
                toast({
                  kind: "info",
                  title: `已清空 ${totalEditCount} 项修改`,
                  action: { label: "撤销", onClick: () => { setEdits(snapshot); setImages(imageSnapshot); } },
                });
              }}
            >
              清空全部修改
            </button>
          ) : null}
        </div>
      </div>

      {exportOpen ? (
        <div className="fixed inset-0 z-[75] flex items-center justify-center px-4">
          <div className="absolute inset-0 bg-[var(--c-overlay)] backdrop-blur-sm animate-fade-in" onClick={() => setExportOpen(false)} />
          <div
            className="animate-scale-in relative w-full max-w-[360px] rounded-2xl border border-line bg-panel p-5 shadow-[0_30px_90px_-30px_rgba(0,0,0,0.65)]"
            role="dialog"
            aria-modal="true"
            aria-label="重命名并保存 PDF"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[0.98rem] font-semibold text-ink">重命名并保存</h2>
              <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => setExportOpen(false)} aria-label="关闭导出窗口">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-[0.74rem] text-muted">
              共 {actionableEditCount} 项修改 · 文件在本机生成
            </p>
            <form
              className="mt-4 space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (actionableEditCount === 0) return;
                setExportOpen(false);
                handleExport();
              }}
            >
              <label className="block">
                <span className="mb-1.5 block text-[0.76rem] text-muted">文件名</span>
                <input
                  className="input w-full"
                  value={outName}
                  autoFocus
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setOutName(e.target.value)}
                  placeholder={`${originalFile ? baseName(originalFile.name) : "输出"}-已编辑`}
                />
              </label>
              <div className="flex items-center justify-end gap-2">
                <button type="button" className="btn btn-sm btn-quiet" onClick={() => setExportOpen(false)}>取消</button>
                <button type="submit" className="btn btn-sm btn-primary" disabled={actionableEditCount === 0 || saving}>
                  <Download className="h-3.5 w-3.5" /> 保存 PDF
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmReset}
        title="放弃当前修改？"
        description={`已添加的 ${totalEditCount} 项修改将丢失，原文件不受影响。`}
        confirmLabel="放弃并重新选择"
        onCancel={() => setConfirmReset(false)}
        onConfirm={resetProject}
      />
    </div>
  );
}
