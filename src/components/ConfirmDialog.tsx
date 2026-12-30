import { useEffect, useId, useRef } from "react";
import { TriangleAlert } from "lucide-react";
import { cn } from "./ui";

/**
 * Confirm destructive or hard-to-recover actions.
 * Used sparingly per PRN-003 / PRN-004 (only actions that cannot be undone in-place).
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "确认",
  cancelLabel = "取消",
  danger = true,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const descId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[75] flex items-center justify-center px-4">
      <div className="absolute inset-0 bg-[var(--c-overlay)] backdrop-blur-sm animate-fade-in" onClick={onCancel} />
      <div
        className="animate-scale-in relative w-full max-w-[400px] overflow-hidden rounded-2xl border border-line bg-panel p-5 shadow-[0_30px_90px_-30px_rgba(0,0,0,0.65)]"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
      >
        <div className="flex items-start gap-3">
          <span
            className={cn(
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border",
              danger ? "border-danger/25 bg-dangersoft text-danger" : "border-line bg-paper2 text-accent",
            )}
          >
            <TriangleAlert className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 id={titleId} className="font-display text-xl leading-tight text-ink">
              {title}
            </h2>
            {description ? (
              <p id={descId} className="mt-2 text-[0.78rem] leading-relaxed text-muted">
                {description}
              </p>
            ) : null}
          </div>
        </div>
        <div className="mt-5 flex items-center justify-end gap-2">
          <button ref={cancelRef} type="button" className="btn btn-sm btn-quiet" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={cn("btn btn-sm", danger ? "btn-danger-solid" : "btn-primary")}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
