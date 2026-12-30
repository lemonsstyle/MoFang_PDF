import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileSignature,
  LoaderCircle,
  Lock,
  Maximize2,
  MousePointer2,
  PenLine,
  PenTool,
  Trash2,
  Type,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Dropzone } from "../components/Dropzone";
import { JobResults } from "../components/JobResults";
import { PageThumb, SessionPageImage, usePdfSession } from "../components/PdfPreview";
import { SignatureModal, type SignatureAsset } from "../components/SignatureModal";
import { ToolLayout } from "../components/ToolLayout";
import { ColorField, NumberInput, cn } from "../components/ui";
import { convertCall } from "../lib/backends";
import { rgbUnit } from "../lib/colorSample";
import { isPdfFile } from "../lib/fileKinds";
import { listSignatures } from "../lib/idb";
import type { FormFieldInfo, FormInspection, FieldValue } from "../engine/forms";
import type { TextEditFontKey } from "../engine/textEdit";
import { FONT_LABELS } from "../engine/fonts";
import type { TextBounds } from "../lib/types";
import { submitTool } from "../store/jobs";
import { usePendingStore } from "../store/pending";
import { toast } from "../store/toasts";
import { TOOL_BY_ID, type ToolDef } from "./registry";

interface StampState {
  id: string;
  pageIndex: number;
  type: "signature" | "text";
  rect: TextBounds;
  text?: string;
  fontKey?: TextEditFontKey;
  fontSize?: number;
  colorHex?: string;
  imageBytes?: ArrayBuffer;
  imageMime?: string;
  dataUrl?: string;
}

type Placing =
  | { type: "signature"; asset: SignatureAsset }
  | { type: "text"; text: string; fontKey: TextEditFontKey; fontSize: number; colorHex: string };

interface QuickSig {
  id: string;
  name: string;
  asset: SignatureAsset;
}

let stampCounter = 0;
function newStampId(): string {
  stampCounter += 1;
  return `stamp-${Date.now()}-${stampCounter}`;
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function fieldsInitialValues(inspection: FormInspection): Record<string, FieldValue> {
  const values: Record<string, FieldValue> = {};
  for (const field of inspection.fields) {
    if (field.name in values) continue;
    if (field.type === "checkbox") values[field.name] = field.value === true;
    else if (field.type === "optionlist") values[field.name] = Array.isArray(field.value) ? [...field.value] : [];
    else values[field.name] = typeof field.value === "string" ? field.value : "";
  }
  return values;
}

export default function FillSignTool() {
  const tool = TOOL_BY_ID["fill-sign"];
  return (
    <ToolLayout tool={tool} wide>
      <FillSignStudio tool={tool} />
    </ToolLayout>
  );
}

function FillSignStudio({ tool }: { tool: ToolDef }) {
  const [originalFile, setOriginalFile] = useState<File | null>(null);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inspection, setInspection] = useState<FormInspection | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const initialValuesRef = useRef<Record<string, FieldValue>>({});
  const [fieldValues, setFieldValues] = useState<Record<string, FieldValue>>({});
  const [stamps, setStamps] = useState<StampState[]>([]);
  const [selectedStampId, setSelectedStampId] = useState<string | null>(null);
  const [activeField, setActiveField] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [viewerWidth, setViewerWidth] = useState(720);
  const [sigOpen, setSigOpen] = useState(false);
  const [placing, setPlacing] = useState<Placing | null>(null);
  const [textValue, setTextValue] = useState(() => new Date().toISOString().slice(0, 10));
  const [textFont, setTextFont] = useState<TextEditFontKey>("sans");
  const [textSize, setTextSize] = useState(16);
  const [textColor, setTextColor] = useState("#1a1815");
  const [quickSigs, setQuickSigs] = useState<QuickSig[]>([]);
  const [flatten, setFlatten] = useState(true);
  const [outName, setOutName] = useState("{name}-已填写");
  const viewerRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const { session, error: sessionError } = usePdfSession(bytes);

  const uniqueFields = useMemo(() => {
    if (!inspection) return [] as FormFieldInfo[];
    const seen = new Set<string>();
    const list: FormFieldInfo[] = [];
    for (const field of inspection.fields) {
      if (seen.has(field.name)) continue;
      seen.add(field.name);
      list.push(field);
    }
    return list;
  }, [inspection]);

  const loadQuickSignatures = async () => {
    try {
      const items = await listSignatures();
      const quick: QuickSig[] = [];
      for (const item of items.slice(0, 4)) {
        try {
          const asset: SignatureAsset = {
            bytes: await item.blob.arrayBuffer(),
            mime: item.blob.type || "image/png",
            dataUrl: await blobToDataUrl(item.blob),
            width: item.width,
            height: item.height,
            name: item.name,
          };
          quick.push({ id: item.id, name: item.name, asset });
        } catch {
          // ignore broken entries
        }
      }
      setQuickSigs(quick);
    } catch {
      setQuickSigs([]);
    }
  };

  useEffect(() => {
    void loadQuickSignatures();
  }, []);

  const loadFile = async (file: File) => {
    if (!isPdfFile(file)) {
      toast({ kind: "info", title: "需要 PDF 文件" });
      return;
    }
    setLoadingFile(true);
    setError(null);
    setInspection(null);
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      setOriginalFile(file);
      setBytes(data);
      setStamps([]);
      setSelectedStampId(null);
      setActiveField(null);
      setCurrentPage(0);
      setZoom(1);
      setPlacing(null);
      setOutName("{name}-已填写");
      setInspecting(true);
      try {
        const info = await convertCall<FormInspection>("forms.inspect", {
          bytes: data.slice().buffer,
        });
        const initial = fieldsInitialValues(info);
        initialValuesRef.current = initial;
        setInspection(info);
        setFieldValues(initial);
      } catch (err) {
        setError(err instanceof Error ? err.message : "无法解析表单字段");
      } finally {
        setInspecting(false);
      }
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
    const el = viewerRef.current;
    if (!el) return;
    const update = () => setViewerWidth(el.clientWidth || 720);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [inspection, originalFile]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (sigOpen) return;
      const target = e.target as HTMLElement | null;
      const typing = target && (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable);
      if (e.key === "Escape") {
        if (placing) setPlacing(null);
        else if (selectedStampId) setSelectedStampId(null);
        else if (activeField) setActiveField(null);
      } else if ((e.key === "Delete" || e.key === "Backspace") && !typing && selectedStampId) {
        e.preventDefault();
        removeStamp(selectedStampId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [placing, selectedStampId, activeField, sigOpen]);

  const pageInfo = inspection?.pages[currentPage];
  const baseWidth = Math.max(320, Math.min(viewerWidth - 28, 820));
  const displayWidth = Math.round(baseWidth * zoom);
  const scale = pageInfo ? displayWidth / pageInfo.width : 1;
  const pageHeightPx = pageInfo ? Math.round(pageInfo.height * scale) : 0;

  const currentFields = useMemo(
    () => (inspection ? inspection.fields.filter((f) => f.pageIndex === currentPage) : []),
    [inspection, currentPage],
  );
  const currentStamps = useMemo(
    () => stamps.filter((s) => s.pageIndex === currentPage),
    [stamps, currentPage],
  );
  const selectedStamp = selectedStampId ? stamps.find((s) => s.id === selectedStampId) || null : null;
  const dirty =
    stamps.length > 0 || JSON.stringify(fieldValues) !== JSON.stringify(initialValuesRef.current);

  const requestReset = () => {
    if (dirty) setConfirmReset(true);
    else resetProject();
  };

  const goToPage = (index: number) => {
    if (!inspection) return;
    const next = clamp(index, 0, inspection.pages.length - 1);
    setCurrentPage(next);
    setPlacing(null);
  };

  const removeStamp = (id: string) => {
    setStamps((prev) => prev.filter((s) => s.id !== id));
    if (selectedStampId === id) setSelectedStampId(null);
    if (placing) setPlacing(null);
  };

  const focusField = (field: FormFieldInfo) => {
    setActiveField(field.name);
    setSelectedStampId(null);
    if (field.pageIndex !== currentPage) setCurrentPage(field.pageIndex);
    setTimeout(() => {
      const el = document.getElementById(`field-input-${field.name}`);
      el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      (el as HTMLInputElement | null)?.focus?.({ preventScroll: true });
    }, 60);
  };

  const startStampDrag = (
    e: React.PointerEvent,
    stamp: StampState,
    mode: "move" | "resize",
  ) => {
    e.stopPropagation();
    e.preventDefault();
    setSelectedStampId(stamp.id);
    setActiveField(null);
    const startX = e.clientX;
    const startY = e.clientY;
    const startRect = { ...stamp.rect };
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / scale;
      const dy = (ev.clientY - startY) / scale;
      setStamps((prev) =>
        prev.map((s) => {
          if (s.id !== stamp.id) return s;
          if (mode === "move") {
            const w = startRect.x1 - startRect.x0;
            const h = startRect.y1 - startRect.y0;
            return { ...s, rect: { x0: startRect.x0 + dx, y0: startRect.y0 + dy, x1: startRect.x0 + dx + w, y1: startRect.y0 + dy + h } };
          }
          return {
            ...s,
            rect: {
              ...startRect,
              x1: Math.max(startRect.x0 + 18, startRect.x1 + dx),
              y1: Math.max(startRect.y0 + 12, startRect.y1 + dy),
            },
          };
        }),
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handlePlaceClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!placing || !pageInfo || !pageRef.current) return;
    const rect = pageRef.current.getBoundingClientRect();
    const px = (e.clientX - rect.left) / scale;
    const py = (e.clientY - rect.top) / scale;
    if (placing.type === "signature") {
      const asset = placing.asset;
      const ratio = asset.width / Math.max(1, asset.height);
      const w = clamp(150, 40, Math.min(280, pageInfo.width - 10));
      const h = clamp(w / Math.max(0.2, ratio), 22, 150);
      const x0 = clamp(px - w / 2, 0, Math.max(0, pageInfo.width - w));
      const y0 = clamp(py - h / 2, 0, Math.max(0, pageInfo.height - h));
      const stamp: StampState = {
        id: newStampId(),
        pageIndex: currentPage,
        type: "signature",
        rect: { x0, y0, x1: x0 + w, y1: y0 + h },
        imageBytes: asset.bytes.slice(0),
        imageMime: asset.mime,
        dataUrl: asset.dataUrl,
      };
      setStamps((prev) => [...prev, stamp]);
      setSelectedStampId(stamp.id);
      setPlacing(null);
    } else {
      const size = placing.fontSize;
      let em = 0;
      for (const ch of placing.text || " ") {
        em += /[\u2E80-\u9FFF\uFF00-\uFFEF\u3000-\u303F]/.test(ch) ? 1 : 0.58;
      }
      const w = clamp(em * size + 10, 40, Math.min(320, pageInfo.width - 8));
      const h = size * 1.6;
      const x0 = clamp(px - w / 2, 0, Math.max(0, pageInfo.width - w));
      const y0 = clamp(py - h / 2, 0, Math.max(0, pageInfo.height - h));
      const stamp: StampState = {
        id: newStampId(),
        pageIndex: currentPage,
        type: "text",
        rect: { x0, y0, x1: x0 + w, y1: y0 + h },
        text: placing.text,
        fontKey: placing.fontKey,
        fontSize: placing.fontSize,
        colorHex: placing.colorHex,
      };
      setStamps((prev) => [...prev, stamp]);
      setSelectedStampId(stamp.id);
      setPlacing(null);
    }
  };

  const handleExport = () => {
    if (!originalFile || !inspection) return;
    const payloadStamps = stamps.map((s) => ({
      id: s.id,
      pageIndex: s.pageIndex,
      type: s.type,
      rect: s.rect,
      text: s.text,
      fontKey: s.fontKey,
      fontSize: s.fontSize,
      color: s.colorHex ? rgbUnit(s.colorHex) : undefined,
      imageBytes: s.imageBytes ? s.imageBytes.slice(0) : undefined,
      imageMime: s.imageMime,
    }));
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files: [originalFile],
      config: {
        fieldValues,
        flatten,
        stamps: payloadStamps,
        outName: outName.trim() || "{name}-已填写",
      },
      run: tool.run,
    });
  };

  const resetProject = () => {
    setOriginalFile(null);
    setBytes(null);
    setInspection(null);
    setStamps([]);
    setSelectedStampId(null);
    setActiveField(null);
    setPlacing(null);
    setError(null);
    setFieldValues({});
    initialValuesRef.current = {};
    setConfirmReset(false);
  };

  if (!originalFile) {
    return (
      <div className="space-y-5">
        <Dropzone
          kind="pdf"
          onFiles={(files) => {
            if (files[0]) void loadFile(files[0]);
          }}
          title="拖入 PDF，填写表单并签署"
          hint="自动识别文本框、复选框、单选与下拉字段"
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
            { icon: <FileSignature className="h-4 w-4" />, title: "自动识别表单字段", desc: "读取 AcroForm 的文本、复选、单选、下拉与列表字段，直接在页面上高亮定位。" },
            { icon: <PenTool className="h-4 w-4" />, title: "本机签名板", desc: "手写签名自动裁边，可保存到本机签名库复用；也支持上传 PNG / JPG 签名图片。" },
            { icon: <MousePointer2 className="h-4 w-4" />, title: "拖拽、缩放、压平", desc: "签名和文字可在页面上自由拖动与缩放；导出时一键压平，成为不可编辑的最终稿。" },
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

  const fatalError = error || sessionError;
  const hasContent = uniqueFields.length > 0 || stamps.length > 0;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_348px]">
        {/* Viewer */}
        <div className="panel min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2.5">
            <span className="max-w-[180px] truncate text-[0.8rem] font-semibold text-ink" title={originalFile.name}>
              {originalFile.name}
            </span>
            <span className="chip !h-5 !text-[0.62rem]">
              {uniqueFields.length} 个字段 · {stamps.length} 项签章
            </span>
            <div className="ml-auto flex items-center gap-1">
              <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => goToPage(currentPage - 1)} disabled={!inspection || currentPage <= 0} aria-label="上一页">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-[64px] text-center font-mono text-[0.72rem] tabular-nums text-ink2">
                {currentPage + 1} / {inspection?.pages.length || "…"}
              </span>
              <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => goToPage(currentPage + 1)} disabled={!inspection || currentPage >= inspection.pages.length - 1} aria-label="下一页">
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

          {placing ? (
            <div className="flex items-center justify-between gap-2 border-b border-accent/30 bg-accent/10 px-4 py-2 text-[0.76rem] text-accent">
              <span className="flex items-center gap-1.5">
                <MousePointer2 className="h-3.5 w-3.5" />
                {placing.type === "signature" ? "点击页面上的位置放置签名" : `点击页面上的位置放置文字「${placing.text}」`}
              </span>
              <button type="button" className="btn btn-sm btn-ghost !text-accent" onClick={() => setPlacing(null)}>
                取消（Esc）
              </button>
            </div>
          ) : null}

          <div ref={viewerRef} className="max-h-[calc(100vh-210px)] min-h-[360px] overflow-auto bg-paper2/70 p-4">
            {inspecting || !inspection || !pageInfo ? (
              <div className="flex flex-col items-center justify-center gap-2 py-24 text-[0.82rem] text-muted">
                {fatalError ? (
                  <>
                    <span className="text-danger">{fatalError}</span>
                    <button type="button" className="btn btn-sm btn-quiet" onClick={resetProject}>重新选择文件</button>
                  </>
                ) : (
                  <>
                    <LoaderCircle className="h-5 w-5 animate-spin-slow text-accent" />
                    正在解析表单字段与页面几何…
                  </>
                )}
              </div>
            ) : (
              <div className="mx-auto" style={{ width: displayWidth }}>
                <div
                  ref={pageRef}
                  data-testid="fill-page"
                  className="relative overflow-hidden rounded-md border border-line bg-panel shadow-[0_18px_50px_-30px_rgba(0,0,0,0.45)]"
                  style={{ width: displayWidth, height: pageHeightPx }}
                >
                  <SessionPageImage
                    session={session}
                    pageIndex={currentPage}
                    pageWidth={pageInfo.width}
                    pageHeight={pageInfo.height}
                    width={displayWidth}
                    format="jpeg"
                    quality={0.9}
                    className="!bg-panel"
                  />
                  <div
                    className="absolute inset-0"
                    onClick={(e) => {
                      if (e.target === e.currentTarget) {
                        setSelectedStampId(null);
                        setActiveField(null);
                      }
                    }}
                  >
                    {/* Form fields */}
                    {currentFields.map((field) => {
                      const left = field.rect.x0 * scale;
                      const top = field.rect.y0 * scale;
                      const width = Math.max(8, (field.rect.x1 - field.rect.x0) * scale);
                      const height = Math.max(8, (field.rect.y1 - field.rect.y0) * scale);
                      const isActive = activeField === field.name;
                      const value = fieldValues[field.name];
                      return (
                        <button
                          key={`${field.name}-${field.pageIndex}-${field.rect.x0}`}
                          type="button"
                          className={cn(
                            "absolute z-10 flex items-center justify-start overflow-hidden rounded-[3px] px-1 text-left transition-colors",
                            isActive
                              ? "border border-accent bg-accent/10 shadow-[0_0_0_2px_rgba(195,74,44,0.25)]"
                              : "border border-dashed border-accent/55 bg-accent/[0.04] hover:bg-accent/10",
                          )}
                          style={{ left, top, width, height }}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (field.type === "checkbox" && !field.readOnly) {
                              setFieldValues((prev) => ({ ...prev, [field.name]: !prev[field.name] }));
                              setActiveField(field.name);
                              setSelectedStampId(null);
                            } else {
                              focusField(field);
                            }
                          }}
                          title={`${field.name} · ${field.type}`}
                        >
                          {field.type === "checkbox" ? (
                            <span
                              className={cn(
                                "flex h-[70%] min-h-2.5 w-auto min-w-2.5 aspect-square items-center justify-center rounded-[2px] border text-paper",
                                value ? "border-accent bg-accent" : "border-accent/60 bg-panel",
                              )}
                            >
                              {value ? <Check className="h-2.5 w-2.5" strokeWidth={3} /> : null}
                            </span>
                          ) : (
                            typeof value === "string" && value ? (
                              <span className="truncate text-[0.64rem] leading-none text-ink">{value}</span>
                            ) : Array.isArray(value) && value.length ? (
                              <span className="truncate text-[0.64rem] leading-none text-ink">{value.join(", ")}</span>
                            ) : null
                          )}
                        </button>
                      );
                    })}

                    {/* Stamps */}
                    {currentStamps.map((stamp) => {
                      const left = stamp.rect.x0 * scale;
                      const top = stamp.rect.y0 * scale;
                      const width = Math.max(10, (stamp.rect.x1 - stamp.rect.x0) * scale);
                      const height = Math.max(8, (stamp.rect.y1 - stamp.rect.y0) * scale);
                      const selected = selectedStampId === stamp.id;
                      let content: React.ReactNode = null;
                      if (stamp.type === "signature" && stamp.dataUrl) {
                        content = (
                          <img src={stamp.dataUrl} alt="签名" draggable={false} className="pointer-events-none h-full w-full object-contain" />
                        );
                      } else if (stamp.type === "text" && stamp.text) {
                        const baseFont = stamp.fontSize || 16;
                        let em = 0;
                        for (const ch of stamp.text) em += /[\u2E80-\u9FFF\uFF00-\uFFEF\u3000-\u303F]/.test(ch) ? 1 : 0.58;
                        const widthPts = stamp.rect.x1 - stamp.rect.x0;
                        const fitSize = Math.min(baseFont, widthPts / Math.max(0.5, em));
                        content = (
                          <span
                            className="pointer-events-none block whitespace-nowrap"
                            style={{
                              color: stamp.colorHex || "#1a1815",
                              fontFamily: stamp.fontKey?.startsWith("serif") ? "var(--font-serif-stack)" : "var(--font-sans-stack)",
                              fontWeight: stamp.fontKey?.endsWith("bold") ? 700 : 400,
                              fontSize: `${Math.max(5, fitSize * scale)}px`,
                              lineHeight: 1.2,
                            }}
                          >
                            {stamp.text}
                          </span>
                        );
                      }
                      return (
                        <div
                          key={stamp.id}
                          role="button"
                          tabIndex={0}
                          className={cn(
                            "absolute z-20 cursor-move select-none overflow-visible rounded-[2px]",
                            selected
                              ? "shadow-[0_0_0_1.5px_var(--c-accent)]"
                              : "hover:shadow-[0_0_0_1px_rgba(195,74,44,0.55)]",
                          )}
                          style={{ left, top, width, height }}
                          onPointerDown={(e) => startStampDrag(e, stamp, "move")}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex h-full w-full items-center overflow-hidden">{content}</div>
                          {selected ? (
                            <button
                              type="button"
                              className="absolute -bottom-1.5 -right-1.5 z-30 h-3.5 w-3.5 cursor-nwse-resize rounded-[3px] border border-accent bg-panel shadow"
                              onPointerDown={(e) => startStampDrag(e, stamp, "resize")}
                              aria-label="调整大小"
                              title="拖动调整大小"
                            />
                          ) : null}
                        </div>
                      );
                    })}

                    {/* Placement catcher */}
                    {placing ? (
                      <div
                        className="absolute inset-0 z-40 cursor-crosshair bg-accent/[0.06]"
                        onClick={handlePlaceClick}
                        title="点击放置"
                      />
                    ) : null}
                  </div>
                </div>
                <div className="mt-2 text-center font-mono text-[0.62rem] tracking-wide text-faint">
                  虚线框为可填写字段 · 点击字段后在右侧填写 · 签名与文字可拖动，选中后拖动右下角缩放
                </div>
              </div>
            )}
          </div>

          {inspection ? (
            <div className="flex gap-2 overflow-x-auto border-t border-line bg-panel p-3">
              {inspection.pages.map((page, index) => {
                const count = stamps.filter((s) => s.pageIndex === index).length;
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

        {/* Right panel */}
        <div className="space-y-4 lg:sticky lg:top-[68px] lg:max-h-[calc(100vh-88px)] lg:overflow-y-auto">
          {uniqueFields.length > 0 ? (
            <div className="panel p-4">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/10 text-accent">
                    <FileSignature className="h-3.5 w-3.5" />
                  </span>
                  <div>
                    <div className="text-[0.8rem] font-semibold text-ink">表单字段</div>
                    <div className="font-mono text-[0.6rem] text-faint">{uniqueFields.length} FIELDS</div>
                  </div>
                </div>
              </div>
              <div className="max-h-[300px] space-y-3 overflow-y-auto pr-0.5">
                {uniqueFields.map((field) => (
                  <FieldInput
                    key={field.name}
                    field={field}
                    value={fieldValues[field.name]}
                    active={activeField === field.name}
                    onFocus={() => {
                      setActiveField(field.name);
                      setSelectedStampId(null);
                      if (field.pageIndex !== currentPage) setCurrentPage(field.pageIndex);
                    }}
                    onChange={(value) => setFieldValues((prev) => ({ ...prev, [field.name]: value }))}
                  />
                ))}
              </div>
            </div>
          ) : (
            <div className="panel p-4">
              <div className="flex items-start gap-2.5 text-[0.76rem] leading-relaxed text-muted">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-paper2 text-accent">
                  <FileSignature className="h-3.5 w-3.5" />
                </span>
                <span>
                  这份 PDF 没有可识别的表单字段。你仍可以在页面任意位置放置签名、日期或文字，
                  它们会以矢量/图片形式写入页面并在导出时压平。
                </span>
              </div>
            </div>
          )}

          <div className="panel p-4 space-y-3.5">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/10 text-accent">
                <PenLine className="h-3.5 w-3.5" />
              </span>
              <div>
                <div className="text-[0.8rem] font-semibold text-ink">签名与文字</div>
                <div className="font-mono text-[0.6rem] text-faint">SIGN · STAMP</div>
              </div>
            </div>

            <div>
              <div className="field-label"><span>签名</span></div>
              <button type="button" className="btn btn-primary btn-sm btn-block" onClick={() => setSigOpen(true)}>
                <PenTool className="h-3.5 w-3.5" />
                手写 / 选择签名
              </button>
              {quickSigs.length > 0 ? (
                <div className="mt-2">
                  <div className="mb-1.5 text-[0.66rem] text-faint">快速使用已保存的签名</div>
                  <div className="flex gap-2">
                    {quickSigs.map((sig) => (
                      <button
                        key={sig.id}
                        type="button"
                        className="group h-12 flex-1 rounded-lg border border-line bg-paper p-1.5 transition hover:border-accent"
                        onClick={() => {
                          setPlacing({ type: "signature", asset: { ...sig.asset, bytes: sig.asset.bytes.slice(0) } });
                          setSelectedStampId(null);
                          setActiveField(null);
                        }}
                        title={`放置 ${sig.name}`}
                      >
                        <img src={sig.asset.dataUrl} alt={sig.name} className="h-full w-full object-contain" />
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="divider" />

            <div>
              <div className="field-label"><span>文字 / 日期</span></div>
              <input
                className="input"
                value={textValue}
                onChange={(e) => setTextValue(e.target.value)}
                placeholder="输入要放置的文字"
              />
              <div className="mt-2 grid grid-cols-2 gap-2">
                <select className="select" value={textFont} onChange={(e) => setTextFont(e.target.value as TextEditFontKey)} aria-label="文字字体">
                  {(Object.keys(FONT_LABELS) as TextEditFontKey[]).map((key) => (
                    <option key={key} value={key}>{FONT_LABELS[key]}</option>
                  ))}
                </select>
                <NumberInput value={textSize} onChange={setTextSize} min={6} max={72} suffix="pt" />
              </div>
              <div className="mt-2">
                <ColorField label="文字颜色" value={textColor} onChange={setTextColor} />
              </div>
              <button
                type="button"
                className="btn btn-sm btn-quiet btn-block mt-2"
                onClick={() => {
                  if (!textValue.trim()) {
                    toast({ kind: "info", title: "请输入要放置的文字" });
                    return;
                  }
                  setPlacing({ type: "text", text: textValue.trim(), fontKey: textFont, fontSize: textSize, colorHex: textColor });
                  setSelectedStampId(null);
                  setActiveField(null);
                }}
              >
                <Type className="h-3.5 w-3.5" />
                放置文字到页面
              </button>
            </div>

            {selectedStamp ? (
              <div className="rounded-lg border border-accent/35 bg-accent/5 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[0.74rem] font-medium text-ink">
                    已选中：{selectedStamp.type === "signature" ? "签名" : `文字「${selectedStamp.text?.slice(0, 10)}」`}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost !text-danger"
                    onClick={() => removeStamp(selectedStamp.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> 删除
                  </button>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <label className="text-[0.66rem] text-muted">
                    宽（pt）
                    <NumberInput
                      className="mt-1"
                      value={Math.round(selectedStamp.rect.x1 - selectedStamp.rect.x0)}
                      onChange={(w) =>
                        setStamps((prev) =>
                          prev.map((s) =>
                            s.id === selectedStamp.id
                              ? { ...s, rect: { ...s.rect, x1: s.rect.x0 + Math.max(18, Math.min(600, w)) } }
                              : s,
                          ),
                        )
                      }
                      min={18}
                      max={600}
                    />
                  </label>
                  <label className="text-[0.66rem] text-muted">
                    高（pt）
                    <NumberInput
                      className="mt-1"
                      value={Math.round(selectedStamp.rect.y1 - selectedStamp.rect.y0)}
                      onChange={(h) =>
                        setStamps((prev) =>
                          prev.map((s) =>
                            s.id === selectedStamp.id
                              ? { ...s, rect: { ...s.rect, y1: s.rect.y0 + Math.max(12, Math.min(400, h)) } }
                              : s,
                          ),
                        )
                      }
                      min={12}
                      max={400}
                    />
                  </label>
                </div>
              </div>
            ) : null}

            {stamps.length > 0 ? (
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[0.72rem] text-muted">已放置（{stamps.length}）</span>
                </div>
                <div className="space-y-1 max-h-32 overflow-y-auto">
                  {stamps.map((stamp) => (
                    <div
                      key={stamp.id}
                      className={cn(
                        "flex items-center gap-2 rounded-lg border px-2 py-1.5 text-[0.72rem]",
                        selectedStampId === stamp.id ? "border-accent/50 bg-accent/5" : "border-line bg-panel",
                      )}
                    >
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        onClick={() => {
                          setCurrentPage(stamp.pageIndex);
                          setSelectedStampId(stamp.id);
                          setActiveField(null);
                        }}
                      >
                        <span className="rounded bg-paper2 px-1.5 py-0.5 font-mono text-[0.58rem] text-muted">P{stamp.pageIndex + 1}</span>
                        <span className="truncate text-ink2">
                          {stamp.type === "signature" ? "签名" : stamp.text}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="text-faint hover:text-danger"
                        onClick={() => removeStamp(stamp.id)}
                        aria-label="删除签章"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Export bar */}
      <div className="panel sticky bottom-4 z-20 flex flex-wrap items-center gap-3 px-4 py-3">
        <label className="flex min-w-[170px] flex-1 items-center gap-2">
          <span className="shrink-0 text-[0.72rem] text-muted">输出文件名</span>
          <input className="input !py-1.5" value={outName} onChange={(e) => setOutName(e.target.value)} placeholder="{name}-已填写" />
        </label>
        <label className="inline-flex items-center gap-1.5 text-[0.72rem] text-muted">
          <input
            type="checkbox"
            checked={flatten}
            onChange={(e) => setFlatten(e.target.checked)}
            className="h-3.5 w-3.5 accent-[var(--c-accent)]"
          />
          压平表单
        </label>
        <button type="button" className="btn btn-primary" onClick={handleExport} disabled={!hasContent || inspecting}>
          <Zap className="h-4 w-4" />
          {hasContent ? `生成 PDF（${uniqueFields.length} 字段 · ${stamps.length} 签章）` : "填写或放置签名后可导出"}
        </button>
        <span className="hidden items-center gap-1.5 text-[0.68rem] text-muted sm:flex">
          <Lock className="h-3 w-3 text-jade" /> 本机填写
        </span>
      </div>

      <JobResults toolId="fill-sign" limit={2} />

      <SignatureModal
        open={sigOpen}
        onClose={() => {
          setSigOpen(false);
          void loadQuickSignatures();
        }}
        onPick={(asset) => {
          setPlacing({ type: "signature", asset });
          setSelectedStampId(null);
          setActiveField(null);
          setSigOpen(false);
          void loadQuickSignatures();
        }}
      />

      <ConfirmDialog
        open={confirmReset}
        title="放弃当前填写？"
        description="已填写的表单内容与已放置的签名、文字将丢失，原文件不受影响。"
        confirmLabel="放弃并重新选择"
        onCancel={() => setConfirmReset(false)}
        onConfirm={resetProject}
      />
    </div>
  );
}

function FieldInput({
  field,
  value,
  active,
  onFocus,
  onChange,
}: {
  field: FormFieldInfo;
  value: FieldValue | undefined;
  active: boolean;
  onFocus: () => void;
  onChange: (value: FieldValue) => void;
}) {
  const id = `field-input-${field.name}`;
  const className = cn(
    "rounded-lg border p-2.5 transition-colors",
    active ? "border-accent/50 bg-accent/[0.04]" : "border-line bg-panel",
  );
  const label = (
    <div className="mb-1.5 flex items-center gap-2">
      <label htmlFor={id} className="min-w-0 flex-1 truncate text-[0.72rem] font-medium text-ink" title={field.name}>
        {field.name || "未命名字段"}
      </label>
      <span className="shrink-0 rounded bg-paper2 px-1.5 py-0.5 font-mono text-[0.56rem] uppercase text-faint">
        P{field.pageIndex + 1} · {field.type}
      </span>
    </div>
  );

  if (field.type === "text") {
    return (
      <div className={className} onFocus={onFocus}>
        {label}
        {field.multiline ? (
          <textarea
            id={id}
            aria-label={field.name}
            className="textarea !min-h-16 !text-[0.8rem]"
            value={typeof value === "string" ? value : ""}
            maxLength={field.maxLength}
            disabled={field.readOnly}
            onFocus={onFocus}
            onChange={(e) => onChange(e.target.value)}
          />
        ) : (
          <input
            id={id}
            aria-label={field.name}
            className="input"
            value={typeof value === "string" ? value : ""}
            maxLength={field.maxLength}
            disabled={field.readOnly}
            onFocus={onFocus}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </div>
    );
  }

  if (field.type === "checkbox") {
    const checked = value === true;
    return (
      <div className={className}>
        <label className="flex cursor-pointer items-center gap-2.5">
          <input
            id={id}
            type="checkbox"
            checked={checked}
            disabled={field.readOnly}
            onFocus={onFocus}
            onChange={(e) => onChange(e.target.checked)}
            className="h-4 w-4 accent-[var(--c-accent)]"
          />
          <span className="min-w-0 flex-1 truncate text-[0.74rem] text-ink2">{field.name || "复选字段"}</span>
          <span className="font-mono text-[0.56rem] text-faint">P{field.pageIndex + 1}</span>
        </label>
      </div>
    );
  }

  if (field.type === "dropdown" || field.type === "radio") {
    const options = field.options || [];
    return (
      <div className={className}>
        {label}
        <select
          id={id}
          aria-label={field.name}
          className="select"
          value={typeof value === "string" ? value : ""}
          disabled={field.readOnly}
          onFocus={onFocus}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">— 请选择 —</option>
          {options.map((opt, i) => (
            <option key={`${opt}-${i}`} value={opt}>
              {opt || `选项 ${i + 1}`}
            </option>
          ))}
        </select>
      </div>
    );
  }

  if (field.type === "optionlist") {
    const options = field.options || [];
    const selected = Array.isArray(value) ? value : [];
    return (
      <div className={className}>
        {label}
        <select
          id={id}
          aria-label={field.name}
          className="select"
          multiple
          size={Math.min(4, Math.max(2, options.length))}
          value={selected}
          disabled={field.readOnly}
          onFocus={onFocus}
          onChange={(e) => onChange(Array.from(e.target.selectedOptions).map((o) => o.value))}
        >
          {options.map((opt, i) => (
            <option key={`${opt}-${i}`} value={opt}>
              {opt || `选项 ${i + 1}`}
            </option>
          ))}
        </select>
      </div>
    );
  }

  return (
    <div className={className}>
      {label}
      <div className="text-[0.68rem] text-muted">此字段类型（{field.type}）暂不支持填写。</div>
    </div>
  );
}

