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
  large = false,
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
  large?: boolean;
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
        large ? "flex flex-col px-6 py-8" : compact ? "px-4 py-3.5" : "px-5 py-6 sm:px-7",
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
      {large ? (
        <div className="flex min-h-full flex-1 flex-col items-center justify-center text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-soft text-accent shadow-sm">
            <UploadCloud className="h-7 w-7" />
          </span>
          <div className="mt-4 text-[1.12rem] font-semibold text-ink">
            {title || (drag ? "松开鼠标，添加文件" : "拖入文件到这里")}
          </div>
          {hint ? <div className="mt-1.5 text-[0.84rem] text-muted">{hint}</div> : null}
          <span className="btn btn-primary btn-lg pointer-events-none mt-5">选择文件</span>
          {children ? <div className="mt-5">{children}</div> : null}
        </div>
      ) : compact ? (
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
            <FileUp className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[0.84rem] font-medium text-ink">
              {title || (drag ? "松开以添加文件" : "拖入文件，或点击选择")}
            </div>
            {hint ? <div className="truncate text-[0.72rem] text-muted">{hint}</div> : null}
          </div>
          <span className="btn btn-sm btn-quiet pointer-events-none shrink-0">选择文件</span>
        </div>
      ) : (
        <div className="flex items-center gap-4">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <UploadCloud className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[0.98rem] font-semibold text-ink">
              {title || (drag ? "松开鼠标，添加文件" : "拖入文件，或点击选择")}
            </div>
            <div className="mt-0.5 text-[0.78rem] text-muted">
              {hint || `支持${kindLabel(kind)}${multiple ? " · 可多选" : ""}`}
            </div>
            {children}
          </div>
          <span className="btn btn-primary pointer-events-none hidden shrink-0 sm:inline-flex">选择文件</span>
        </div>
      )}
    </div>
  );
}
