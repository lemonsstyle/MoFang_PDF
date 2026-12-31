import type { ReactNode } from "react";
import { ChevronDown, SlidersHorizontal, Zap } from "lucide-react";
import type { ToolDef } from "../tools/registry";
import { PageHeader } from "./PageHeader";
import { Spinner, cn } from "./ui";

export function ToolLayout({
  tool,
  panel,
  children,
  wide = false,
  hideHeader = false,
}: {
  tool: ToolDef;
  panel?: ReactNode;
  children: ReactNode;
  wide?: boolean;
  hideHeader?: boolean;
}) {
  const Icon = tool.icon;
  return (
    <div className="animate-fade-in flex flex-col lg:h-full lg:min-h-0">
      {hideHeader ? (
        <h1 className="sr-only">{tool.name}</h1>
      ) : (
        <PageHeader
          className={cn("studio-header shrink-0", wide ? "mb-2" : "mb-4")}
          title={tool.name}
          description={tool.description}
          icon={<Icon className="h-4 w-4" />}
          compact={wide}
        />
      )}
      {wide ? (
        <div className="flex min-h-0 w-full flex-1 flex-col">{children}</div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
          <aside className="min-w-0 lg:min-h-0 lg:overflow-y-auto lg:pr-0.5">
            {panel ? <div className="panel space-y-4 p-4">{panel}</div> : null}
          </aside>
          <div className="min-w-0 space-y-4 lg:min-h-0 lg:overflow-y-auto lg:pr-1">{children}</div>
        </div>
      )}
    </div>
  );
}

export function ConfigHeading({ title }: { title: string; hint?: string }) {
  return <h2 className="text-[0.82rem] font-semibold text-ink">{title}</h2>;
}

export function RunButton({
  onClick,
  disabled,
  running,
  label = "开始处理",
  hint,
  variant = "primary",
}: {
  onClick: () => void;
  disabled?: boolean;
  running?: boolean;
  label?: string;
  hint?: string;
  variant?: "primary" | "quiet";
}) {
  return (
    <div>
      <button
        type="button"
        className={cn("btn btn-lg btn-block", variant === "primary" ? "btn-primary" : "btn-quiet")}
        onClick={onClick}
        disabled={disabled || running}
      >
        {running ? <Spinner className="h-4 w-4" /> : <Zap className="h-4 w-4" />}
        {running ? "处理中…" : label}
      </button>
      <div className="mt-2 text-center text-[0.7rem] text-muted">{hint || "文件只在本机处理"}</div>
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
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5 sm:px-5">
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
    <details className="group rounded-lg border border-line bg-paper2/60 open:bg-paper2/80">
      <summary className="flex cursor-pointer list-none select-none items-center justify-between gap-2 rounded-lg px-3 py-2 text-[0.76rem] text-ink2 transition hover:text-ink [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-1.5">
          <SlidersHorizontal className="h-3.5 w-3.5 text-muted" />
          {summary}
          {hint ? <span className="text-faint">· {hint}</span> : null}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-3.5 border-t border-line px-3 py-3">{children}</div>
    </details>
  );
}
