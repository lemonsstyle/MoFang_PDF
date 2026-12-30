import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Info,
  LoaderCircle,
  Lock,
  Maximize2,
  MousePointer2,
  Pencil,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Dropzone } from "../components/Dropzone";
import { JobResults } from "../components/JobResults";
import { PageThumb, SessionPageImage, usePdfSession } from "../components/PdfPreview";
import { ToolLayout } from "../components/ToolLayout";
import { ColorField, Field, Segmented, Toggle, cn } from "../components/ui";
import { extractText } from "../lib/backends";
import { rgbUnit, sampleSegmentColors, type RawBitmap } from "../lib/colorSample";
import { isPdfFile } from "../lib/fileKinds";
import type { PageTextData, TextBounds } from "../lib/types";
import { buildLineSegments } from "../engine/textLayout";
import type { TextEditFontKey, TextEditSpec } from "../engine/textEdit";
import { FONT_LABELS } from "../engine/fonts";
import { submitTool } from "../store/jobs";
import { usePendingStore } from "../store/pending";
import { toast } from "../store/toasts";
import { TOOL_BY_ID, type ToolDef } from "./registry";

interface EditState {
  id: string;
  pageNumber: number;
  segmentIndex: number;
  bounds: TextBounds;
  anchorX: number;
  baselineY: number;
  originalText: string;
  fontSize: number;
  newText: string;
  fontKey: TextEditFontKey;
  originalFontGuess: TextEditFontKey;
  customSize: string;
  colorHex: string;
  coverColorHex: string;
  autoShrink: boolean;
  wrap: boolean;
  align: "left" | "center" | "right";
}

const FONT_KEYS = Object.keys(FONT_LABELS) as TextEditFontKey[];

function cssFontFamily(key: TextEditFontKey): string {
  return key.startsWith("serif")
    ? '"Newsreader", "Noto Serif CJK SC", "Noto Serif SC", "Songti SC", "SimSun", serif'
    : '"PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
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
  const [samplingKey, setSamplingKey] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [viewerWidth, setViewerWidth] = useState(760);
  const [outName, setOutName] = useState("{name}-已编辑");

  const viewerRef = useRef<HTMLDivElement>(null);
  const rawCacheRef = useRef<Map<number, RawBitmap>>(new Map());
  const sampleRequestRef = useRef(0);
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

  useEffect(() => {
    rawCacheRef.current.clear();
  }, [session]);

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
      setSamplingKey(null);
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
    extractText(bytes)
      .then((pages) => {
        if (!cancelled) {
          setTextPages(pages);
          setCurrentPage(0);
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
    const update = () => setViewerWidth(el.clientWidth || 760);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [textPages, originalFile]);

  const baseWidth = Math.max(320, Math.min(viewerWidth - 28, 840));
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
      const colors = raw
        ? sampleSegmentColors(raw, pageData, seg)
        : { textHex: "#1a1815", backgroundHex: "#ffffff" };
      const family = `${pageData.styles[seg.fontName]?.fontFamily || ""} ${seg.fontName}`.toLowerCase();
      const isSansFamily = /sans|helvetica|arial|inter|roboto|pingfang|yahei|gothic/.test(family);
      const isSerif = !isSansFamily && /serif|times|song|ming|simsun|georgia|book|kai/.test(family);
      const originalFontGuess: TextEditFontKey = isSerif
        ? seg.bold
          ? "serif-bold"
          : "serif"
        : seg.bold
          ? "sans-bold"
          : "sans";
      const nextDraft: EditState = {
        id: key,
        pageNumber: currentPage,
        segmentIndex: segIndex,
        bounds: { x0: seg.x0, y0: seg.yTop, x1: seg.x1, y1: seg.yBottom },
        anchorX: seg.x0,
        baselineY: seg.baseline,
        originalText: seg.text,
        fontSize: seg.fontSize || 12,
        newText: seg.text,
        fontKey: originalFontGuess,
        originalFontGuess,
        customSize: "",
        colorHex: colors.textHex,
        coverColorHex: colors.backgroundHex,
        autoShrink: true,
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

  const handleExport = () => {
    if (!originalFile || !textPages || edits.length === 0) return;
    const sorted = [...edits].sort(
      (a, b) => a.pageNumber - b.pageNumber || a.segmentIndex - b.segmentIndex,
    );
    const payload: TextEditSpec[] = sorted.map((edit) => {
      const page = textPages[edit.pageNumber];
      const custom = edit.customSize.trim() ? Number(edit.customSize) : undefined;
      return {
        pageNumber: edit.pageNumber,
        bounds: edit.bounds,
        anchorX: edit.anchorX,
        baselineY: edit.baselineY,
        originalText: edit.originalText,
        newText: edit.newText,
        fontKey: edit.fontKey,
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
      config: { edits: payload, outName: outName.trim() || "{name}-已编辑" },
      run: tool.run,
    });
  };

  const resetProject = () => {
    sampleRequestRef.current += 1;
    setOriginalFile(null);
    setBytes(null);
    setTextPages(null);
    setEdits([]);
    setDraft(null);
    setSelectedKey(null);
    setSamplingKey(null);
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
          title="拖入 PDF，点选任意一行文字直接改写"
          hint="先读取页面文字坐标与颜色，再让你逐行修改"
        />
        {loadingFile ? (
          <div className="flex items-center justify-center gap-2 text-[0.82rem] text-muted">
            <LoaderCircle className="h-4 w-4 animate-spin-slow" /> 正在读取文档…
          </div>
        ) : null}
        {error ? (
          <div className="rounded-xl border border-danger/25 bg-dangersoft px-4 py-3 text-[0.82rem] text-danger">{error}</div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-3">
          {[
            {
              icon: <Type className="h-4 w-4" />,
              title: "对象级重写优先",
              desc: "解析页面内容流，移除原文字算子，再以相同基线重写新文字——原背景、图片与其它内容保持不动。",
            },
            {
              icon: <Sparkles className="h-4 w-4" />,
              title: "自动取色",
              desc: "从渲染像素中采样文字颜色与背景色，作为新文字颜色与回退遮盖色的默认值，可手动调整。",
            },
            {
              icon: <Info className="h-4 w-4" />,
              title: "如实报告回退",
              desc: "内容流含不支持结构或无法完整匹配时，自动改用背景遮盖并重写，且会在任务报告里逐项标明。",
            },
          ].map((item) => (
            <div key={item.title} className="card p-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-paper2 text-accent">{item.icon}</span>
              <div className="mt-3 text-[0.82rem] font-semibold text-ink">{item.title}</div>
              <p className="mt-1 text-[0.72rem] leading-relaxed text-muted">{item.desc}</p>
            </div>
          ))}
        </div>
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

  if (noTextLayer) {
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

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* Viewer */}
        <div className="panel min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2.5">
            <span className="truncate text-[0.8rem] font-semibold text-ink max-w-[200px]" title={originalFile.name}>
              {originalFile.name}
            </span>
            <span className="chip !h-5 !text-[0.62rem]">{textPages.length} 页 · {edits.length} 处修改</span>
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
              第 {currentPage + 1} 页没有文字层（可能是扫描页），无法在这页上改字。
            </div>
          ) : null}

          <div ref={viewerRef} className="max-h-[calc(100vh-210px)] min-h-[360px] overflow-auto bg-paper2/70 p-4">
            {pageData ? (
              <div className="mx-auto" style={{ width: displayWidth }}>
                <div
                  className="relative overflow-hidden rounded-md border border-line bg-panel shadow-[0_18px_50px_-30px_rgba(0,0,0,0.45)]"
                  style={{ width: displayWidth, height: pageHeightPx }}
                >
                  <SessionPageImage
                    session={session}
                    pageIndex={currentPage}
                    pageWidth={pageData.width}
                    pageHeight={pageData.height}
                    width={displayWidth}
                    format="jpeg"
                    quality={0.88}
                    className="!bg-panel"
                  />
                  <div
                    className="absolute inset-0"
                    onClick={(e) => {
                      if (e.target === e.currentTarget) deselect();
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
                      if (edit) {
                        const baseFontSize = (edit.customSize.trim() ? Number(edit.customSize) || edit.fontSize : edit.fontSize) * scaleX;
                        const weight = edit.fontKey.endsWith("bold") ? 700 : 400;
                        const family = cssFontFamily(edit.fontKey);
                        let previewFontSize = Math.max(5, baseFontSize);
                        if (!edit.wrap && edit.autoShrink && edit.newText) {
                          const natural = measureTextWidth(edit.newText, `${weight} ${Math.max(5, baseFontSize)}px ${family}`);
                          if (natural > width && natural > 0) {
                            previewFontSize = Math.max(4, (Math.max(5, baseFontSize) * width) / natural);
                          }
                        }
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              sampleRequestRef.current += 1;
                              setSamplingKey(null);
                              setDraft(null);
                              setSelectedKey(key);
                            }}
                            className={cn(
                              "absolute block cursor-text text-left",
                              selected ? "z-20 shadow-[0_0_0_1.5px_var(--c-accent)]" : "z-10 hover:shadow-[0_0_0_1px_rgba(195,74,44,0.45)]",
                            )}
                            style={{
                              left,
                              top,
                              width,
                              height,
                              backgroundColor: edit.coverColorHex,
                            }}
                            title={`正在编辑：${edit.originalText}`}
                          >
                            {edit.newText ? (
                              <span
                                className="block"
                                style={{
                                  color: edit.colorHex,
                                  fontFamily: family,
                                  fontWeight: weight,
                                  fontSize: `${previewFontSize}px`,
                                  lineHeight: 1.2,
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
                              <span className="flex h-full items-center justify-center text-[0.55rem] text-danger/80">
                                （将删除原文）
                              </span>
                            )}
                            {selected ? (
                              <span className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-accent text-accentink shadow" aria-hidden>
                                <Pencil className="h-2.5 w-2.5" />
                              </span>
                            ) : null}
                          </button>
                        );
                      }
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => void handleSelectSegment(segIndex)}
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
                  </div>
                </div>
                <div className="mt-2 text-center font-mono text-[0.62rem] tracking-wide text-faint">
                  点击任意文字行开始修改 · 高亮区域为近似预览，导出时由排版引擎重写
                </div>
              </div>
            ) : null}
          </div>

          {/* thumbnails */}
          <div className="flex gap-2 overflow-x-auto border-t border-line bg-panel p-3">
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
        </div>

        {/* Editor panel */}
        <div className="space-y-4 lg:sticky lg:top-[68px] lg:max-h-[calc(100vh-88px)] lg:overflow-y-auto">
          <div className="panel p-4">
            {selectedEdit ? (
              <div className="space-y-3.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/10 text-accent">
                      <Type className="h-3.5 w-3.5" />
                    </span>
                    <div>
                      <div className="text-[0.8rem] font-semibold text-ink">编辑第 {selectedEdit.pageNumber + 1} 页文字</div>
                      <div className="font-mono text-[0.6rem] text-faint">SEGMENT · {selectedEdit.originalText.length} 字符</div>
                    </div>
                  </div>
                  <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={deselect} aria-label="关闭编辑面板">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div>
                  <div className="field-label"><span>原文</span></div>
                  <div className="max-h-16 overflow-y-auto rounded-lg border border-line bg-paper2 px-2.5 py-2 text-[0.76rem] leading-relaxed text-ink2">
                    {selectedEdit.originalText}
                  </div>
                </div>

                <Field label="替换为" hint="留空则只删除原文字；支持中文、英文与换行。">
                  <textarea
                    className="textarea"
                    rows={3}
                    value={selectedEdit.newText}
                    onChange={(e) => patchSelected({ newText: e.target.value })}
                    placeholder="输入新的文字…"
                  />
                </Field>

                <Field label="字体" hint={`原字体判断：${FONT_LABELS[selectedEdit.originalFontGuess]}`}>
                  <select
                    className="select"
                    value={selectedEdit.fontKey}
                    onChange={(e) => patchSelected({ fontKey: e.target.value as TextEditFontKey })}
                  >
                    {FONT_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {FONT_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </Field>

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

                <div className="space-y-2.5 rounded-lg border border-line bg-paper2/60 p-3">
                  <Toggle
                    checked={selectedEdit.autoShrink}
                    onChange={(autoShrink) => patchSelected({ autoShrink })}
                    label="自动缩小以适配原行宽"
                    hint="新文字比原行宽时按比例缩小字号，避免挤压相邻内容。"
                  />
                  <Toggle
                    checked={selectedEdit.wrap}
                    onChange={(wrap) => patchSelected({ wrap })}
                    label="长文本自动换行"
                    hint="在原行宽内换行，后续行向下延伸，可能与下方内容重叠。"
                  />
                </div>

                <ColorField
                  label="文字颜色"
                  value={selectedEdit.colorHex}
                  onChange={(colorHex) => patchSelected({ colorHex })}
                />
                <ColorField
                  label="回退遮盖色"
                  value={selectedEdit.coverColorHex}
                  onChange={(coverColorHex) => patchSelected({ coverColorHex })}
                />
                <p className="text-[0.68rem] leading-relaxed text-muted">
                  文字颜色与遮盖色默认从页面像素自动采样。遮盖色仅在对象级移除失败时使用；成功重写时原背景保持不变。
                </p>

                {isDraft ? (
                  <div className="flex items-center gap-2 border-t border-line pt-3">
                    <p className="flex-1 text-[0.68rem] leading-relaxed text-muted">修改任意内容后会加入修改列表。</p>
                    <button type="button" className="btn btn-sm btn-quiet" onClick={deselect}>
                      取消
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 border-t border-line pt-3">
                    <button type="button" className="btn btn-sm btn-primary flex-1" onClick={deselect}>
                      <Check className="h-3.5 w-3.5" /> 完成
                    </button>
                    <button type="button" className="btn btn-sm btn-quiet" onClick={() => removeEdit(selectedEdit.id)}>
                      <Undo2 className="h-3.5 w-3.5" /> 还原原文
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-line bg-paper2 text-accent">
                    <MousePointer2 className="h-3.5 w-3.5" />
                  </span>
                  <div className="text-[0.82rem] font-semibold text-ink">选择要修改的文字</div>
                </div>
                <p className="text-[0.74rem] leading-relaxed text-muted">
                  在左侧页面上点击任意一行文字。系统会读取原始文字、字号与颜色，并在页面上显示近似预览。
                </p>
                <div className="rounded-lg border border-line bg-paper2/60 p-3 text-[0.7rem] leading-relaxed text-muted">
                  <div className="mb-1.5 flex items-center gap-1.5 font-medium text-ink2">
                    <Info className="h-3.5 w-3.5 text-accent" /> 导出时会发生什么？
                  </div>
                  引擎解析页面内容流，定位并移除原文字的绘制算子，再在原基线写入新文字（内嵌字体自动子集化）。
                  遇到内联图片、复杂字体或无法完整匹配的内容流时会回退为背景遮盖，并在任务报告中逐项标明。
                </div>
                {samplingKey ? (
                  <div className="flex items-center gap-2 text-[0.72rem] text-muted">
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin-slow" /> 正在采样文字与背景颜色…
                  </div>
                ) : null}
              </div>
            )}
          </div>

          <div className="panel p-4">
            <div className="mb-2.5 flex items-center justify-between">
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
                        <span className="truncate text-[0.72rem] text-ink2 line-through decoration-faint/70">{edit.originalText}</span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1 text-[0.72rem] text-ink">
                        <ArrowRight className="h-3 w-3 shrink-0 text-faint" />
                        <span className="truncate">{edit.newText || "（删除原文）"}</span>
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
      </div>

      {/* Export bar */}
      <div className="panel sticky bottom-4 z-20 flex flex-wrap items-center gap-3 px-4 py-3">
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
          disabled={edits.length === 0 || samplingKey !== null}
          title={edits.length === 0 ? "请先在页面上点选文字并修改" : "应用所有修改并导出"}
        >
          <Zap className="h-4 w-4" />
          {edits.length === 0 ? "先点选文字进行修改" : `生成修改后的 PDF（${edits.length} 项）`}
        </button>
        <span className="hidden items-center gap-1.5 text-[0.68rem] text-muted sm:flex">
          <Lock className="h-3 w-3 text-jade" /> 本机重写
        </span>
      </div>

      <JobResults toolId="edit-text" limit={2} />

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
