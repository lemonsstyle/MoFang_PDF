import type { ReactNode } from "react";
import { ChevronDown, Lock, SlidersHorizontal, Zap } from "lucide-react";
import type { ToolDef } from "../tools/registry";
import { CATEGORY_LABELS } from "../tools/categories";
import { PageHeader } from "./PageHeader";
import { Spinner, cn } from "./ui";

export function ToolLayout({
  tool,
  panel,
  children,
  wide = false,
}: {
  tool: ToolDef;
  panel?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  const Icon = tool.icon;
  return (
    <div className="animate-fade-in">
      <PageHeader
        eyebrow={`${CATEGORY_LABELS[tool.category]} · ${tool.en}`}
        title={tool.name}
        description={tool.description}
        icon={<Icon className="h-4.5 w-4.5" />}
        right={
          <div className="hidden sm:flex items-center gap-2">
            <span className="chip chip-jade">
              <Lock className="h-3 w-3" />
              本机处理
            </span>
          </div>
        }
      />
      {wide ? (
        <div className="min-w-0">{children}</div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[310px_minmax(0,1fr)]">
          <aside className="lg:sticky lg:top-[76px]">
            {panel ? <div className="panel p-5 space-y-5">{panel}</div> : null}
          </aside>
          <div className="min-w-0 space-y-5">{children}</div>
        </div>
      )}
    </div>
  );
}

export function ConfigHeading({ title, hint }: { title: string; hint?: string }) {
  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="h-1.5 w-1.5 rounded-full bg-accent" />
        <h2 className="text-[0.82rem] font-semibold tracking-wide text-ink">{title}</h2>
      </div>
      {hint ? <p className="mt-1.5 text-[0.72rem] leading-relaxed text-muted">{hint}</p> : null}
    </div>
  );
}

export function RunButton({
  onClick,
  disabled,
  running,
  label = "开始处理",
  hint,
}: {
  onClick: () => void;
  disabled?: boolean;
  running?: boolean;
  label?: string;
  hint?: string;
}) {
  return (
    <div>
      <button
        type="button"
        className="btn btn-primary btn-lg btn-block"
        onClick={onClick}
        disabled={disabled || running}
      >
        {running ? <Spinner className="h-4 w-4" /> : <Zap className="h-4 w-4" />}
        {running ? "处理中…" : label}
      </button>
      <div className="mt-2.5 flex items-center justify-center gap-1.5 text-[0.7rem] text-muted">
        <Lock className="h-3 w-3" />
        {hint || "全程在本机处理 · 0 字节上传"}
      </div>
    </div>
  );
}

export function SectionCard({
  title,
  right,
  children,
  className,
  padded = true,
}: {
  title?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  padded?: boolean;
}) {
  return (
    <section className={cn("card overflow-hidden", className)}>
      {title ? (
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 sm:px-5 py-3">
          <h3 className="text-[0.82rem] font-semibold text-ink">{title}</h3>
          {right}
        </div>
      ) : null}
      <div className={cn(padded && "p-4 sm:p-5")}>{children}</div>
    </section>
  );
}

/** Progressive disclosure for low-frequency fields (PRN-013), consistent across tools. */
export function AdvancedOptions({
  children,
  summary = "更多选项",
  hint,
}: {
  children: ReactNode;
  summary?: string;
  hint?: string;
}) {
  return (
    <details className="group rounded-xl border border-line bg-paper2/50 open:bg-paper2/70">
      <summary className="flex cursor-pointer list-none select-none items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-[0.76rem] text-ink2 transition hover:text-ink [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-1.5">
          <SlidersHorizontal className="h-3.5 w-3.5 text-muted" />
          {summary}
          {hint ? <span className="text-faint">· {hint}</span> : null}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-3.5 border-t border-line px-3 py-3.5">{children}</div>
    </details>
  );
}
