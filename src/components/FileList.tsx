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
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { FileImage, FileText, FileType2, GripVertical, X } from "lucide-react";
import { formatBytes } from "../lib/format";
import { extOf, isImageFile, isPdfFile } from "../lib/fileKinds";
import { cn } from "./ui";

export function FileIcon({ file, className }: { file: File; className?: string }) {
  if (isPdfFile(file)) return <FileText className={cn("h-4 w-4 text-accent", className)} />;
  if (isImageFile(file)) return <FileImage className={cn("h-4 w-4 text-jade", className)} />;
  if (["docx", "doc"].includes(extOf(file.name))) return <FileType2 className={cn("h-4 w-4 text-ink2", className)} />;
  return <FileText className={cn("h-4 w-4 text-muted", className)} />;
}

export function FileMeta({ file }: { file: File }) {
  return (
    <span className="font-mono text-[0.68rem] text-muted tabular-nums shrink-0">
      {extOf(file.name).toUpperCase() || "FILE"} · {formatBytes(file.size)}
    </span>
  );
}

export function SingleFileRow({ file, onRemove }: { file: File; onRemove?: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-panel px-3.5 py-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-paper2 border border-line">
        <FileIcon file={file} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[0.84rem] font-medium text-ink">{file.name}</div>
        <FileMeta file={file} />
      </div>
      {onRemove ? (
        <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={onRemove} aria-label="移除文件">
          <X className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function SortableRow({
  file,
  index,
  onRemove,
}: {
  file: File;
  index: number;
  onRemove?: (index: number) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `${file.name}:${file.size}:${file.lastModified}:${index}`,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "group flex items-center gap-2.5 rounded-xl border border-line bg-panel px-2.5 py-2.5",
        isDragging && "relative z-10 shadow-lg border-accent/50 opacity-95",
      )}
    >
      <button
        type="button"
        className="cursor-grab touch-none rounded-md p-1 text-faint hover:text-ink hover:bg-paper2 active:cursor-grabbing"
        aria-label={`拖动排序 ${file.name}`}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="h-4 w-4" />
      </button>
      <span className="w-5 text-right font-mono text-[0.68rem] text-faint tabular-nums">{index + 1}</span>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper2 border border-line">
        <FileIcon file={file} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[0.82rem] font-medium text-ink">{file.name}</div>
        <div className="text-[0.68rem] text-muted font-mono tabular-nums">
          {extOf(file.name).toUpperCase() || "FILE"} · {formatBytes(file.size)}
        </div>
      </div>
      {onRemove ? (
        <button
          type="button"
          className="btn btn-icon btn-sm btn-ghost opacity-60 group-hover:opacity-100"
          onClick={() => onRemove(index)}
          aria-label={`移除 ${file.name}`}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}

export function SortableFileList({
  files,
  onRemove,
  onReorder,
  className,
}: {
  files: File[];
  onRemove?: (index: number) => void;
  onReorder: (from: number, to: number) => void;
  className?: string;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = files.map((file, index) => `${file.name}:${file.size}:${file.lastModified}:${index}`);
  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from >= 0 && to >= 0) onReorder(from, to);
  };
  return (
    <div className={className}>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <div className="space-y-2">
            {files.map((file, index) => (
              <SortableRow key={ids[index]} file={file} index={index} onRemove={onRemove} />
            ))}
          </div>
        </SortableContext>
      </DndContext>
    </div>
  );
}
