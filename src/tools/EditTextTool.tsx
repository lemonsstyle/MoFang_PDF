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
  Undo2,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Dropzone } from "../components/Dropzone";
import { PageThumb, SessionPageImage, usePdfSession } from "../components/PdfPreview";
import { ToolLayout } from "../components/ToolLayout";
import { ColorField, Field, Segmented, Toggle, cn } from "../components/ui";
import { convertCall, extractText, recognizeImages } from "../lib/backends";
import { hexToRgb, rgbUnit, sampleSegmentColors, type RawBitmap } from "../lib/colorSample";
import { isImageFile, isPdfFile } from "../lib/fileKinds";
import { isAbortError } from "../lib/rpc";
import type { EmbeddedFontData, PageTextData, StandardFontName, TextBounds, TextStyleInfo } from "../lib/types";
import { buildLineSegments, type TextLineSegment } from "../engine/textLayout";
import { ocrLinesToPageItems } from "../engine/ocrLayout";
import type { ImageEditSpec, TextEditFontKey, TextEditSpec } from "../engine/textEdit";
import { FONT_LABELS } from "../engine/fonts";
import { submitTool } from "../store/jobs";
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
  anchorX: number;
  baselineY: number;
  originalText: string;
  fontSize: number;
  newText: string;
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

const FONT_KEYS = Object.keys(FONT_LABELS) as TextEditFontKey[];

function embeddedFontFamily(id: string): string {
  return `Mofang Embedded ${id}`;
}

function cssFontFamily(key: TextEditFontKey, standardFont?: StandardFontName, embeddedFontId?: string): string {
  if (embeddedFontId) return `"${embeddedFontFamily(embeddedFontId)}", ${cssFontFamily(key, standardFont)}`;
  if (standardFont?.startsWith("Times")) return '"Times New Roman", Times, serif';
  if (standardFont?.startsWith("Courier")) return '"Courier New", Courier, monospace';
  if (standardFont?.startsWith("Helvetica")) return 'Helvetica, Arial, sans-serif';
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
  const family = `${pageData.styles[seg.fontName]?.fontFamily || ""} ${seg.fontName}`.toLowerCase();
  const isSansFamily = /sans|helvetica|arial|inter|roboto|pingfang|yahei|gothic/.test(family);
  const fallbackSerif = !isSansFamily && /serif|times|song|ming|simsun|georgia|book|kai/.test(family);
  const isSerif = originalStyle ? originalStyle.serif : fallbackSerif;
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
    anchorX: edit.anchorX,
    baselineY: edit.baselineY,
    originalText: edit.originalText,
    newText: edit.newText,
    fontKey: edit.fontKey,
    useOriginalFont: edit.useOriginalFont,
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

export default function EditTextTool() {
  const tool = TOOL_BY_ID["edit-text"];
  return (
    <ToolLayout tool={tool} wide>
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
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(0);
  const [edits, setEdits] = useState<EditState[]>([]);
  const [images, setImages] = useState<ImageEditState[]>([]);
  const [draft, setDraft] = useState<EditState | null>(null);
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
  const { session, error: sessionError } = usePdfSession(bytes);
  const [previewBytes, setPreviewBytes] = useState<Uint8Array | null>(null);
  const [previewAppliedKey, setPreviewAppliedKey] = useState("");
  const previewSeqRef = useRef(0);
  const { session: previewPdfSession } = usePdfSession(previewBytes);

  const linesByPage = useMemo(
    () => (textPages ? textPages.map((page) => buildLineSegments(page)) : []),
    [textPages],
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
      .filter((e) => e.mode === "replace" && (e.newText !== e.originalText || e.customSize.trim().length > 0 || e.wrap))
      .sort((a, b) => a.pageNumber - b.pageNumber || a.segmentIndex - b.segmentIndex)
      .map((e) => buildTextEditSpec(e, textPages[e.pageNumber]));
  }, [edits, textPages]);
  const previewKey = useMemo(() => JSON.stringify(replacePreviewSpecs), [replacePreviewSpecs]);
  const previewReady = previewBytes !== null && previewAppliedKey === previewKey;

  useEffect(() => {
    if (!bytes || replacePreviewSpecs.length === 0) {
      previewSeqRef.current += 1;
      setPreviewBytes(null);
      setPreviewAppliedKey("");
      return;
    }
    const timer = window.setTimeout(() => {
      const seq = ++previewSeqRef.current;
      convertCall<{ bytes: Uint8Array }>("textEdit.apply", {
        bytes: bytes.slice(),
        edits: replacePreviewSpecs,
        images: [],
        fontKeys: [],
        originalFonts: {},
      }).then((res) => {
        if (seq !== previewSeqRef.current) return;
        setPreviewBytes(res.bytes);
        setPreviewAppliedKey(previewKey);
      }).catch(() => {});
    }, 300);
    return () => window.clearTimeout(timer);
  }, [bytes, replacePreviewSpecs, previewKey]);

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
      return;
    }
    let cancelled = false;
    setTextLoading(true);
    setTextError(null);
    setTextPages(null);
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
            embeddedFonts?: Record<string, EmbeddedFontData>;
          }>(
            "textEdit.inspectStyles",
            { bytes: copy.buffer, targets },
          )
            .then((result) => {
              originalFontsRef.current = {};
              const map = new Map<string, TextStyleInfo>();
              let cursor = 0;
              lineGroups.forEach((segments, pageIndex) => {
                segments.forEach((_, segIndex) => {
                  const style = result.styles?.[cursor++] ?? null;
                  if (style) map.set(`${pageIndex}:${segIndex}`, style);
                });
              });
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
      const nextDraft: EditState = {
        id: key,
        mode: "replace",
        pageNumber: currentPage,
        segmentIndex: segIndex,
        bounds: { x0: seg.x0, y0: seg.yTop, x1: seg.x1, y1: seg.yBottom },
        anchorX: seg.x0,
        baselineY: seg.baseline,
        originalText: seg.text,
        fontSize: originalStyle?.fontSize && originalStyle.fontSize > 1 ? originalStyle.fontSize : seg.fontSize || 12,
        newText: seg.text,
        fontKey: originalFontGuess,
        standardFont: originalStyle?.standardFont,
        embeddedFontId: originalStyle?.embeddedFontId,
        runIds: originalStyle?.runIds,
        useOriginalFont: !!originalStyle,
        forceCover: ocrPages.includes(currentPage),
        originalFontGuess,
        originalFontLabel,
        lowContrast,
        customSize: "",
        colorHex: originalStyle?.color ? rgbUnitHex(originalStyle.color) : colors.textHex,
        coverColorHex: colors.backgroundHex,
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
    if (edit.mode !== "insert" || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      id: edit.id,
      startX: e.clientX,
      startY: e.clientY,
      bounds: { ...edit.bounds },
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

  const handleExport = () => {
    if (!originalFile || !textPages || actionableEditCount === 0) return;
    const sorted = edits
      .filter((edit) => edit.mode !== "insert" || edit.newText.trim().length > 0)
      .sort((a, b) => a.pageNumber - b.pageNumber || a.segmentIndex - b.segmentIndex);
    const payload: TextEditSpec[] = sorted.map((edit) => buildTextEditSpec(edit, textPages[edit.pageNumber]));
    submitTool({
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
        outName: outName.trim() || "{name}-已编辑",
      },
      run: tool.run,
    });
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
        <div className="panel p-6">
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
          "absolute block cursor-text bg-transparent text-left",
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
    <div className="text-edit-studio flex min-h-0 flex-col gap-3 lg:h-full">
      <div className="grid gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[290px_minmax(0,1fr)_290px]">
        {/* Editor panel */}
        <div className="editor-panel panel order-2 min-h-0 overflow-y-auto p-4 lg:order-1">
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
                    className="textarea !min-h-[52px] !text-[0.78rem]"
                    rows={2}
                    autoFocus={selectedEdit.mode === "insert"}
                    value={selectedEdit.newText}
                    onChange={(e) => patchSelected({ newText: e.target.value })}
                    onKeyDown={(e) => {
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

                <Field label="字体" hint={`${selectedEdit.mode === "insert" ? "附近文字" : "原字体"}：${selectedEdit.originalFontLabel || FONT_LABELS[selectedEdit.originalFontGuess]}`}>
                  <select
                    className="select"
                    value={selectedEdit.useOriginalFont && (selectedEdit.standardFont || selectedEdit.embeddedFontId || selectedEdit.runIds?.length) ? "original" : selectedEdit.fontKey}
                    onChange={(e) => {
                      if (e.target.value === "original") patchSelected({ useOriginalFont: true });
                      else patchSelected({ fontKey: e.target.value as TextEditFontKey, useOriginalFont: false });
                    }}
                  >
                    {selectedEdit.standardFont || selectedEdit.embeddedFontId || selectedEdit.runIds?.length ? (
                      <option value="original">原字体 · {selectedEdit.originalFontLabel || selectedEdit.standardFont}</option>
                    ) : null}
                    {FONT_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {FONT_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </Field>

                {selectedEdit.forceCover ? (
                  <div className="rounded-lg border border-accent/20 bg-accent/5 px-3 py-2 text-[0.7rem] leading-relaxed text-ink2">
                    这是 OCR 识别行。导出时会覆盖扫描图上的旧文字并写入新内容，其他区域保持不变。
                  </div>
                ) : null}

                {selectedEdit.lowContrast ? (
                  <div className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warnsoft px-3 py-2 text-[0.7rem] leading-relaxed text-warn">
                    <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    这段文字与背景对比很低，可能是扫描件隐藏文字层，修改后会叠加在原图上。
                  </div>
                ) : null}

                <div className="editor-options space-y-2.5 rounded-lg border border-line bg-paper2/60 p-2.5">
                  <div className="grid grid-cols-2 gap-3">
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

                  <div className="toggle-grid space-y-2">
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

                  <div className={cn("color-grid gap-2", selectedEdit.mode === "replace" && "grid grid-cols-2")}>
                    <ColorField
                      label="文字颜色"
                      value={selectedEdit.colorHex}
                      onChange={(colorHex) => patchSelected({ colorHex })}
                    />
                    {selectedEdit.mode === "replace" ? (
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
                    session={previewReady && previewPdfSession ? previewPdfSession : session}
                    pageIndex={currentPage}
                    pageWidth={pageData.width}
                    pageHeight={pageData.height}
                    width={displayWidth}
                    format="jpeg"
                    quality={0.95}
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
                    {replacePreviewSpecs.length > 0 && !previewReady ? (
                      <div className="pointer-events-none absolute right-3 top-3 z-30 rounded bg-panel/90 px-2 py-0.5 text-[0.65rem] text-muted shadow">
                        正在渲染原字体真实效果…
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
                      if (edit && edit.mode === "replace" && previewReady) return renderCommittedHitbox(edit);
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
        <div className="panel order-3 min-h-0 overflow-y-auto p-3.5 lg:order-3">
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

      {/* Export bar */}
      <div className="panel flex shrink-0 flex-wrap items-center gap-3 px-3 py-2">
        <label className="flex min-w-[180px] flex-1 items-center gap-2">
          <span className="shrink-0 text-[0.72rem] text-muted">输出文件名</span>
          <input
            className="input !py-1.5"
            value={outName}
            onChange={(e) => setOutName(e.target.value)}
            placeholder="{name}-已编辑"
          />
        </label>
        <button
          type="button"
          className="btn btn-primary"
          onClick={handleExport}
          disabled={actionableEditCount === 0 || samplingKey !== null || imageLoading || ocrRunning}
          title={actionableEditCount === 0 ? "请先修改文字或插入内容" : "应用所有修改并导出"}
        >
          <Zap className="h-4 w-4" />
          {actionableEditCount === 0 ? "先修改或插入内容" : `生成修改后的 PDF（${actionableEditCount} 项）`}
        </button>
      </div>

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
