import { useRef, useState, type ReactNode } from "react";
import { FileUp, UploadCloud } from "lucide-react";
import { acceptAttr, acceptsFile, kindLabel, type FileKind } from "../lib/fileKinds";
import { toast } from "../store/toasts";
import { cn } from "./ui";

export function Dropzone({
  kind,
  multiple = false,
  onFiles,
  title,
  hint,
  compact = false,
  className,
  children,
  inputId,
}: {
  kind: FileKind;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
  title?: string;
  hint?: string;
  compact?: boolean;
  className?: string;
  children?: ReactNode;
  inputId?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const depth = useRef(0);

  const handle = (list: FileList | File[] | null) => {
    if (!list) return;
    const all = Array.from(list);
    if (all.length === 0) return;
    const accepted = all.filter((f) => acceptsFile(f, kind));
    if (accepted.length < all.length) {
      toast({
        kind: "info",
        title: `已忽略 ${all.length - accepted.length} 个不支持的文件`,
        message: `此工具需要${kindLabel(kind)}`,
      });
    }
    if (accepted.length > 0) onFiles(multiple ? accepted : [accepted[0]]);
  };

  return (
    <div
      className={cn(
        "dropzone relative cursor-pointer select-none focus-visible:outline-none",
        compact ? "px-4 py-4" : "px-6 py-10 sm:px-10 sm:py-14",
        className,
      )}
      data-drag={drag}
      role="button"
      tabIndex={0}
      aria-label={title || "选择文件"}
      onClick={() => inputRef.current?.click()}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      onDragEnter={(e) => {
        e.preventDefault();
        depth.current += 1;
        setDrag(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        depth.current -= 1;
        if (depth.current <= 0) {
          depth.current = 0;
          setDrag(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        depth.current = 0;
        setDrag(false);
        handle(e.dataTransfer.files);
      }}
    >
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        className="hidden"
        accept={acceptAttr(kind)}
        multiple={multiple}
        tabIndex={-1}
        onChange={(e) => {
          handle(e.target.files);
          e.target.value = "";
        }}
      />
      {compact ? (
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
              <FileUp className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-medium text-ink truncate">
                {title || (drag ? "松开以添加文件" : "拖入文件，或点击选择")}
              </div>
              <div className="text-[0.72rem] text-muted truncate">
                {hint || `支持 ${kindLabel(kind)}${multiple ? " · 可多选" : ""}`}
              </div>
            </div>
          </div>
          <span className="btn btn-sm btn-quiet shrink-0 pointer-events-none">选择文件</span>
        </div>
      ) : (
        <div className="flex flex-col items-center text-center">
          <div
            className={cn(
              "mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-panel text-accent shadow-[0_8px_24px_-12px_rgba(0,0,0,0.25)] transition-transform",
              drag && "scale-105",
            )}
          >
            <UploadCloud className="h-6 w-6" />
          </div>
          <div className="font-display text-2xl text-ink">{title || (drag ? "松开鼠标，添加文件" : "拖入文件，或点击选择")}</div>
          <div className="mt-2 text-[0.8rem] text-muted">
            {hint || `支持 ${kindLabel(kind)}${multiple ? " · 可一次选择多个文件" : ""}`}
          </div>
          {children ? <div className="mt-5" onClick={(e) => e.stopPropagation()}>{children}</div> : null}
        </div>
      )}
    </div>
  );
}
