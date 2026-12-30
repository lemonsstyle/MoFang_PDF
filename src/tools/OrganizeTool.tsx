import { useEffect, useRef, useState } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Copy,
  FilePlus2,
  GripVertical,
  Layers,
  LoaderCircle,
  Lock,
  RotateCcw,
  RotateCw,
  Trash2,
  Undo2,
  Zap,
} from "lucide-react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Dropzone } from "../components/Dropzone";
import { JobResults } from "../components/JobResults";
import { SessionPageImage, useMultiPdfSessions } from "../components/PdfPreview";
import { ToolLayout } from "../components/ToolLayout";
import { Spinner, cn } from "../components/ui";
import { PdfiumSession, convertCall, type PdfiumOpenResult } from "../lib/backends";
import { isPdfFile } from "../lib/fileKinds";
import { formatBytes } from "../lib/format";
import { submitTool } from "../store/jobs";
import { usePendingStore } from "../store/pending";
import { toast } from "../store/toasts";
import { TOOL_BY_ID, type ToolDef } from "./registry";

interface Source {
  name: string;
  bytes: Uint8Array;
}

interface PlanItem {
  id: string;
  source: number;
  page: number;
  rotation: number;
}

let idCounter = 0;
function makeId(): string {
  idCounter += 1;
  return `page-${Date.now()}-${idCounter}`;
}

function rotatedSize(size: { width: number; height: number }, rotation: number) {
  const norm = ((rotation % 360) + 360) % 360;
  return norm === 90 || norm === 270
    ? { width: size.height, height: size.width }
    : { width: size.width, height: size.height };
}

function SortablePlanCard({
  item,
  index,
  session,
  info,
  onRotate,
  onDuplicate,
  onDelete,
}: {
  item: PlanItem;
  index: number;
  session: PdfiumSession | null;
  info: PdfiumOpenResult | null;
  onRotate: (delta: number) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const style = { transform: CSS.Transform.toString(transform), transition };
  const size = info?.sizes[item.page] ?? { width: 595, height: 842 };
  const rotation = ((item.rotation % 360) + 360) % 360;
  const visible = rotatedSize(size, rotation);
  const boxW = 148;
  const boxH = 142;
  const scale = Math.min(boxW / Math.max(1, visible.width), boxH / Math.max(1, visible.height));
  const imgW = Math.max(1, size.width * scale);
  const imgH = Math.max(1, size.height * scale);

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-testid="plan-card"
      data-source-page={item.page + 1}
      data-rotation={rotation}
      className={cn(
        "group overflow-hidden rounded-xl border bg-panel transition-shadow",
        isDragging ? "z-20 border-accent/60 shadow-xl" : "border-line hover:border-linestrong",
      )}
    >
      <div className="flex items-center gap-1.5 border-b border-line bg-paper2/60 px-2 py-1.5">
        <button
          type="button"
          className="cursor-grab touch-none rounded p-0.5 text-faint hover:text-ink active:cursor-grabbing"
          aria-label={`拖动第 ${index + 1} 页`}
          {...attributes}
          {...listeners}
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
        <span className="font-mono text-[0.66rem] tabular-nums text-ink2">{String(index + 1).padStart(2, "0")}</span>
        <span className="ml-auto font-mono text-[0.58rem] text-faint">
          源 {item.source + 1} · P{item.page + 1}
        </span>
      </div>
      <div className="relative flex h-[150px] items-center justify-center overflow-hidden bg-paper2/80 p-1">
        {session && info ? (
          <div style={{ transform: `rotate(${rotation}deg)` }} className="transition-transform">
            <SessionPageImage
              session={session}
              pageIndex={item.page}
              pageWidth={size.width}
              pageHeight={size.height}
              width={imgW}
              format="jpeg"
              quality={0.8}
              className="!bg-transparent"
              style={{ height: imgH }}
            />
          </div>
        ) : (
          <LoaderCircle className="h-4 w-4 animate-spin-slow text-muted" />
        )}
        {rotation !== 0 ? (
          <span className="absolute right-1.5 top-1.5 rounded bg-ink/75 px-1.5 py-0.5 font-mono text-[0.56rem] text-paper">
            {rotation}°
          </span>
        ) : null}
      </div>
      <div className="flex items-center justify-between border-t border-line px-1.5 py-1">
        <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => onRotate(-90)} title="逆时针旋转 90°" aria-label="逆时针旋转 90°">
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
        <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => onRotate(90)} title="顺时针旋转 90°" aria-label="顺时针旋转 90°">
          <RotateCw className="h-3.5 w-3.5" />
        </button>
        <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={onDuplicate} title="复制此页" aria-label="复制此页">
          <Copy className="h-3.5 w-3.5" />
        </button>
        <button type="button" className="btn btn-icon btn-sm btn-ghost hover:!text-danger" onClick={onDelete} title="删除此页" aria-label="删除此页">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

export default function OrganizeTool() {
  const tool = TOOL_BY_ID.organize;
  return (
    <ToolLayout tool={tool} wide>
      <OrganizeStudio tool={tool} />
    </ToolLayout>
  );
}

function OrganizeStudio({ tool }: { tool: ToolDef }) {
  const [primaryFile, setPrimaryFile] = useState<File | null>(null);
  const [sources, setSources] = useState<Source[] | null>(null);
  const [plan, setPlan] = useState<PlanItem[]>([]);
  const [outName, setOutName] = useState("{name}-整理");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const insertInputRef = useRef<HTMLInputElement>(null);
  const initialCountRef = useRef(0);
  const sessions = useMultiPdfSessions(sources);

  const loadPrimary = async (file: File) => {
    if (!isPdfFile(file)) {
      toast({ kind: "info", title: "需要 PDF 文件" });
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const info = await convertCall<{ pages: { index: number }[] }>("pdf.info", {
        bytes: bytes.slice().buffer,
      });
      const items: PlanItem[] = info.pages.map((p) => ({
        id: makeId(),
        source: 0,
        page: p.index,
        rotation: 0,
      }));
      setPrimaryFile(file);
      setSources([{ name: file.name, bytes }]);
      setPlan(items);
      initialCountRef.current = info.pages.length;
      setOutName("{name}-整理");
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取这份 PDF");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const pending = usePendingStore.getState().files;
    if (pending.length > 0) {
      usePendingStore.getState().clear();
      const pdf = pending.find(isPdfFile);
      if (pdf) void loadPrimary(pdf);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = plan.findIndex((p) => p.id === active.id);
    const to = plan.findIndex((p) => p.id === over.id);
    if (from >= 0 && to >= 0) setPlan((prev) => arrayMove(prev, from, to));
  };

  const updateItem = (id: string, fn: (item: PlanItem) => PlanItem) => {
    setPlan((prev) => prev.map((item) => (item.id === id ? fn(item) : item)));
  };

  const insertPdfs = async (fileList: FileList | null) => {
    if (!fileList || !sources) return;
    const files = Array.from(fileList).filter(isPdfFile);
    if (files.length === 0) return;
    setLoading(true);
    try {
      const additions: Source[] = [];
      const items: PlanItem[] = [];
      for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const info = await convertCall<{ pages: { index: number }[] }>("pdf.info", {
          bytes: bytes.slice().buffer,
        });
        const sourceIndex = sources.length + additions.length;
        additions.push({ name: file.name, bytes });
        for (const p of info.pages) {
          items.push({ id: makeId(), source: sourceIndex, page: p.index, rotation: 0 });
        }
      }
      setSources([...sources, ...additions]);
      setPlan((prev) => [...prev, ...items]);
      toast({ kind: "info", title: `已插入 ${files.length} 份 PDF，共 ${items.length} 页` });
    } catch (err) {
      toast({ kind: "error", title: "插入失败", message: err instanceof Error ? err.message : "无法读取 PDF" });
    } finally {
      setLoading(false);
    }
  };

  const handleExport = () => {
    if (!primaryFile || !sources || plan.length === 0) return;
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files: [primaryFile],
      config: {
        sources: sources.map((s) => ({ name: s.name, bytes: s.bytes })),
        plan: plan.map((item) => ({ source: item.source, page: item.page, rotation: item.rotation })),
        outName: outName.trim() || "{name}-整理",
      },
      run: tool.run,
    });
  };

  const modified =
    !!sources &&
    (sources.length > 1 ||
      plan.length !== initialCountRef.current ||
      plan.some(
        (item, index) =>
          item.source !== 0 ||
          item.page !== index ||
          ((item.rotation % 360) + 360) % 360 !== 0,
      ));

  const resetProject = () => {
    setSources(null);
    setPrimaryFile(null);
    setPlan([]);
    setError(null);
    setConfirmReset(false);
  };

  if (!sources || !primaryFile) {
    return (
      <div className="space-y-5">
        <Dropzone
          kind="pdf"
          onFiles={(files) => {
            if (files[0]) void loadPrimary(files[0]);
          }}
          title="拖入 PDF，开始整理页面"
          hint="单份文档 · 每页渲染为缩略图后即可拖拽重排"
        />
        {loading ? (
          <div className="flex items-center justify-center gap-2 text-[0.82rem] text-muted">
            <LoaderCircle className="h-4 w-4 animate-spin-slow" /> 正在打开文档…
          </div>
        ) : null}
        {error ? (
          <div className="rounded-xl border border-danger/25 bg-dangersoft px-4 py-3 text-[0.82rem] text-danger">{error}</div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-3">
          {[
            { icon: <Layers className="h-4 w-4" />, title: "拖拽重排", desc: "按下每张缩略图顶部的握把，拖到新的位置。" },
            { icon: <RotateCw className="h-4 w-4" />, title: "旋转 · 复制 · 删除", desc: "每页独立调整角度，可复制页面或移除不需要的页。" },
            { icon: <FilePlus2 className="h-4 w-4" />, title: "插入其他 PDF", desc: "把另一份 PDF 的页面追加进来，一起排序导出。" },
          ].map((item) => (
            <div key={item.title} className="card p-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-paper2 text-accent">
                {item.icon}
              </span>
              <div className="mt-3 text-[0.82rem] font-semibold text-ink">{item.title}</div>
              <p className="mt-1 text-[0.72rem] leading-relaxed text-muted">{item.desc}</p>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="panel flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[0.85rem] font-semibold text-ink">{primaryFile.name}</span>
            <span className="chip !h-5 !text-[0.62rem]">
              {sources.length} 个来源 · {plan.length} 页输出
            </span>
          </div>
          <div className="mt-0.5 text-[0.68rem] text-muted">
            原文件 {formatBytes(primaryFile.size)} · 拖拽握把调整顺序，修改实时保存在内存中
          </div>
        </div>
        <input
          ref={insertInputRef}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          className="hidden"
          onChange={(e) => {
            void insertPdfs(e.target.files);
            e.target.value = "";
          }}
        />
        <button type="button" className="btn btn-sm btn-quiet" onClick={() => insertInputRef.current?.click()} disabled={loading}>
          {loading ? <Spinner className="h-3.5 w-3.5" /> : <FilePlus2 className="h-3.5 w-3.5" />}
          插入 PDF
        </button>
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          onClick={() => setPlan((prev) => prev.map((item) => ({ ...item, rotation: 0 })))}
        >
          <Undo2 className="h-3.5 w-3.5" />
          角度归零
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => {
            if (modified) setConfirmReset(true);
            else resetProject();
          }}
        >
          重新选择
        </button>
      </div>

      {sessions.length !== sources.length ? (
        <div className="card flex items-center justify-center gap-2 py-16 text-[0.82rem] text-muted">
          <LoaderCircle className="h-4 w-4 animate-spin-slow" /> 正在打开 {sources.length} 份文档…
        </div>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={plan.map((p) => p.id)} strategy={rectSortingStrategy}>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
              {plan.map((item, index) => (
                <SortablePlanCard
                  key={item.id}
                  item={item}
                  index={index}
                  session={sessions[item.source]?.session ?? null}
                  info={sessions[item.source]?.info ?? null}
                  onRotate={(delta) =>
                    updateItem(item.id, (prev) => ({ ...prev, rotation: (((prev.rotation + delta) % 360) + 360) % 360 }))
                  }
                  onDuplicate={() => {
                    setPlan((prev) => {
                      const idx = prev.findIndex((p) => p.id === item.id);
                      if (idx < 0) return prev;
                      const clone = { ...prev[idx], id: makeId() };
                      const next = [...prev];
                      next.splice(idx + 1, 0, clone);
                      return next;
                    });
                  }}
                  onDelete={() => {
                    if (plan.length <= 1) {
                      toast({ kind: "info", title: "至少保留一页", message: "输出不能是空文档。" });
                      return;
                    }
                    setPlan((prev) => prev.filter((p) => p.id !== item.id));
                  }}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}

      <div className="panel sticky bottom-4 z-20 flex flex-wrap items-center gap-3 px-4 py-3">
        <label className="flex min-w-[180px] flex-1 items-center gap-2">
          <span className="shrink-0 text-[0.72rem] text-muted">输出文件名</span>
          <input
            className="input !py-1.5"
            value={outName}
            onChange={(e) => setOutName(e.target.value)}
            placeholder="{name}-整理"
          />
        </label>
        <button type="button" className="btn btn-primary" onClick={handleExport} disabled={plan.length === 0}>
          <Zap className="h-4 w-4" />
          导出整理后的 PDF
        </button>
        <span className="hidden items-center gap-1.5 text-[0.68rem] text-muted sm:flex">
          <Lock className="h-3 w-3 text-jade" /> 本机处理
        </span>
      </div>

      <JobResults toolId="organize" limit={2} />

      <ConfirmDialog
        open={confirmReset}
        title="放弃当前整理？"
        description="已调整的页面顺序、旋转或插入的页面将丢失，原文件不受影响。"
        confirmLabel="放弃并重新选择"
        onCancel={() => setConfirmReset(false)}
        onConfirm={resetProject}
      />
    </div>
  );
}

