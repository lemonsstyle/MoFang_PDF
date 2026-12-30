import { CircleAlert, CircleCheck, Info, RotateCcw, X } from "lucide-react";
import { useToastStore } from "../store/toasts";
import { cn } from "./ui";

export function Toaster() {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-4 right-4 z-[70] flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2">
      {toasts.map((t) => {
        const Icon = t.kind === "success" ? CircleCheck : t.kind === "error" ? CircleAlert : Info;
        return (
          <div
            key={t.id}
            className="animate-scale-in flex items-start gap-2.5 rounded-xl border border-line bg-panel px-3.5 py-3 shadow-[0_18px_48px_-18px_rgba(0,0,0,0.4)]"
            role="status"
            aria-live="polite"
          >
            <Icon
              className={cn(
                "mt-0.5 h-4 w-4 shrink-0",
                t.kind === "success" ? "text-jade" : t.kind === "error" ? "text-danger" : "text-accent",
              )}
            />
            <div className="min-w-0 flex-1">
              <div className="text-[0.8rem] font-medium text-ink">{t.title}</div>
              {t.message ? <div className="mt-0.5 break-words text-[0.72rem] leading-relaxed text-muted">{t.message}</div> : null}
              {t.action ? (
                <button
                  type="button"
                  className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-line bg-paper2 px-2 py-1 text-[0.7rem] font-medium text-ink transition hover:border-accent hover:text-accent"
                  onClick={() => {
                    t.action?.onClick();
                    dismiss(t.id);
                  }}
                >
                  <RotateCcw className="h-3 w-3" />
                  {t.action.label}
                </button>
              ) : null}
            </div>
            <button
              type="button"
              className="rounded p-0.5 text-faint hover:text-ink"
              onClick={() => dismiss(t.id)}
              aria-label="关闭提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
