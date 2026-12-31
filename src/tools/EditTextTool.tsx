import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Info,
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
import { convertCall, extractText } from "../lib/backends";
import { hexToRgb, rgbUnit, sampleSegmentColors, type RawBitmap } from "../lib/colorSample";
import { isPdfFile } from "../lib/fileKinds";
import type { EmbeddedFontData, PageTextData, StandardFontName, TextBounds, TextStyleInfo } from "../lib/types";
import { buildLineSegments, type TextLineSegment } from "../engine/textLayout";
import type { TextEditFontKey, TextEditSpec } from "../engine/textEdit";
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
  useOriginalFont: boolean;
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
  const [originalFile, setOriginalFile] = useState<File | null>(null);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [textPages, setTextPages] = useState<PageTextData[] | null>(null);
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(0);
  const [edits, setEdits] = useState<EditState[]>([]);
  const [draft, setDraft] = useState<EditState | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [interactionMode, setInteractionMode] = useState<"replace" | "insert">("replace");
  const [samplingKey, setSamplingKey] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [viewerSize, setViewerSize] = useState({ width: 760, height: 560 });
  const [outName, setOutName] = useState("{name}-已编辑");
  const [, setFontsTick] = useState(0);

  const viewerRef = useRef<HTMLDivElement>(null);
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
  const styleMapRef = useRef<Map<string, TextStyleInfo> | null>(null);
  const stylePromiseRef = useRef<Promise<Map<string, TextStyleInfo>> | null>(null);
  const originalFontsRef = useRef<Record<string, EmbeddedFontData>>({});
  const originalFontFacesRef = useRef<FontFace[]>([]);
  const { session, error: sessionError } = usePdfSession(bytes);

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
  const actionableEditCount = edits.filter((edit) => edit.mode !== "insert" || edit.newText.trim()).length;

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
      setDraft(null);
      setSelectedKey(null);
      setInteractionMode("replace");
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
              originalFontsRef.current = result.embeddedFonts || {};
              for (const [id, data] of Object.entries(originalFontsRef.current)) {
                const face = new FontFace(embeddedFontFamily(id), data.bytes.slice().buffer);
                void face.load().then(() => {
                  if (cancelled) return;
                  document.fonts.add(face);
                  originalFontFacesRef.current.push(face);
                  setFontsTick((tick) => tick + 1);
                }).catch(() => {});
              }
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
        fontSize: seg.fontSize || 12,
        newText: seg.text,
        fontKey: originalFontGuess,
        standardFont: originalStyle?.standardFont,
        embeddedFontId: originalStyle?.embeddedFontId,
        useOriginalFont: !!(originalStyle?.embeddedFontId || originalStyle?.standardFont),
        originalFontGuess,
        originalFontLabel,
        lowContrast,
        customSize: "",
        colorHex: colors.textHex,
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

  const handleInsertPointer = (e: ReactMouseEvent<HTMLElement>) => {
    const pageElement = e.currentTarget.closest("[data-edit-page]");
    if (!pageElement) return;
    const rect = pageElement.getBoundingClientRect();
    void handleInsertAt((e.clientX - rect.left) / scaleX, (e.clientY - rect.top) / scaleX);
  };

  const changeInteractionMode = (mode: "replace" | "insert") => {
    sampleRequestRef.current += 1;
    setSamplingKey(null);
    setSelectedKey(null);
    setDraft(null);
    setInteractionMode(mode);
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
    if (!originalFile || !textPages || !edits.some((edit) => edit.mode !== "insert" || edit.newText.trim())) return;
    const sorted = edits
      .filter((edit) => edit.mode !== "insert" || edit.newText.trim().length > 0)
      .sort((a, b) => a.pageNumber - b.pageNumber || a.segmentIndex - b.segmentIndex);
    const payload: TextEditSpec[] = sorted.map((edit) => {
      const page = textPages[edit.pageNumber];
      const custom = edit.customSize.trim() ? Number(edit.customSize) : undefined;
      return {
        pageNumber: edit.pageNumber,
        mode: edit.mode,
        bounds: edit.bounds,
        anchorX: edit.anchorX,
        baselineY: edit.baselineY,
        originalText: edit.originalText,
        newText: edit.newText,
        fontKey: edit.fontKey,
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
    });
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files: [originalFile],
      config: {
        edits: payload,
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
    setDraft(null);
    setSelectedKey(null);
    setInteractionMode("replace");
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
    if (edits.length > 0) setConfirmReset(true);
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
              <h3 className="font-display text-xl text-ink">这份 PDF 没有可编辑的文字层</h3>
              <p className="mt-1.5 max-w-2xl text-[0.82rem] leading-relaxed text-muted">
                「{originalFile.name}」的页面由图片组成（扫描件或纯图像），没有可定位的文字算子，因此无法在这里改字。
                你可以先用本机 OCR 识别文字，或返回重新选择文件。
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link to="/tool/ocr" className="btn btn-primary btn-sm">
                  使用 OCR 识别
                </Link>
                <button type="button" className="btn btn-sm btn-quiet" onClick={() => setInteractionMode("insert")}>
                  <Plus className="h-3.5 w-3.5" /> 直接插入文字
                </button>
                <button type="button" className="btn btn-sm btn-quiet" onClick={resetProject}>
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
                ]}
              />
            </div>
            {selectedEdit ? (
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
                    value={selectedEdit.useOriginalFont && (selectedEdit.standardFont || selectedEdit.embeddedFontId) ? "original" : selectedEdit.fontKey}
                    onChange={(e) => {
                      if (e.target.value === "original") patchSelected({ useOriginalFont: true });
                      else patchSelected({ fontKey: e.target.value as TextEditFontKey, useOriginalFont: false });
                    }}
                  >
                    {selectedEdit.standardFont || selectedEdit.embeddedFontId ? (
                      <option value="original">原字体 · {selectedEdit.standardFont || selectedEdit.originalFontLabel}</option>
                    ) : null}
                    {FONT_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {FONT_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </Field>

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
                    {interactionMode === "insert" ? <Plus className="h-3.5 w-3.5" /> : <MousePointer2 className="h-3.5 w-3.5" />}
                  </span>
                  <div className="text-[0.82rem] font-semibold text-ink">
                    {interactionMode === "insert" ? "点击页面插入文字" : "选择要修改的文字"}
                  </div>
                </div>
                <p className="text-[0.74rem] leading-relaxed text-muted">
                  {interactionMode === "insert"
                    ? "自动继承附近文字样式；插入后可拖动，方向键微调。"
                    : "点击页面中的任意一行文字开始修改。"}
                </p>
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
            <div className="border-b border-line bg-warnsoft px-4 py-2 text-[0.72rem] text-warn">
              第 {currentPage + 1} 页没有文字层（可能是扫描页），不能修改原文，但仍可插入文字。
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
                    session={session}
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
                    {segments.map((seg, segIndex) => {
                      const key = `${currentPage}:${segIndex}`;
                      const edit = editMap.get(key);
                      const left = seg.x0 * scaleX;
                      const top = seg.yTop * scaleX;
                      const width = Math.max(6, (seg.x1 - seg.x0) * scaleX);
                      const height = Math.max(8, (seg.yBottom - seg.yTop) * scaleX);
                      const selected = selectedKey === key;
                      const isSampling = samplingKey === key;
                      if (edit) return renderEditPreview(edit);
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={(e) => {
                            if (interactionMode === "insert") handleInsertPointer(e);
                            else void handleSelectSegment(segIndex);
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
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* thumbnails */}
          {textPages.length > 1 ? (
          <div className="flex shrink-0 gap-2 overflow-x-auto border-t border-line bg-panel p-2">
            {textPages.map((page, index) => {
              const count = edits.filter((e) => e.pageNumber === index).length;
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
            <span className="font-mono text-[0.64rem] text-muted">{edits.length} 项</span>
          </div>
          {edits.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line px-3 py-5 text-center text-[0.72rem] text-muted">
              还没有修改。点击页面文字即可添加第一项。
            </div>
          ) : (
            <div className="space-y-1.5">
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
          {edits.length > 0 ? (
            <button
              type="button"
              className="mt-2.5 text-[0.68rem] text-muted hover:text-danger"
              onClick={() => {
                const snapshot = [...edits];
                setEdits([]);
                deselect();
                toast({
                  kind: "info",
                  title: `已清空 ${snapshot.length} 项修改`,
                  action: { label: "撤销", onClick: () => setEdits(snapshot) },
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
          disabled={actionableEditCount === 0 || samplingKey !== null}
          title={actionableEditCount === 0 ? "请先修改或插入文字" : "应用所有修改并导出"}
        >
          <Zap className="h-4 w-4" />
          {actionableEditCount === 0 ? "先修改或插入文字" : `生成修改后的 PDF（${actionableEditCount} 项）`}
        </button>
      </div>

      <ConfirmDialog
        open={confirmReset}
        title="放弃当前修改？"
        description={`已添加的 ${edits.length} 项文字修改将丢失，原文件不受影响。`}
        confirmLabel="放弃并重新选择"
        onCancel={() => setConfirmReset(false)}
        onConfirm={resetProject}
      />
    </div>
  );
}
