import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { cn } from "./ui";

export function PageHeader({
  eyebrow,
  title,
  description,
  icon,
  right,
  back,
  className,
}: {
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  right?: ReactNode;
  back?: { to: string; label: string };
  className?: string;
}) {
  return (
    <header className={cn("mb-9 animate-fade-up", className)}>
      {back ? (
        <Link to={back.to} className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-accent mb-4 transition-colors">
          <ArrowLeft className="h-3.5 w-3.5" />
          {back.label}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            {icon ? (
              <span className="flex h-9 w-9 items-center justify-center rounded-[0.55rem] border border-line bg-panel text-accent shadow-[0_1px_0_rgba(0,0,0,0.03)]">
                {icon}
              </span>
            ) : null}
            <span className="eyebrow">{eyebrow}</span>
          </div>
          <h1 className="font-display mt-4 text-[2rem] sm:text-[2.35rem] leading-[1.12] text-ink text-balance">
            {title}
          </h1>
          {description ? (
            <p className="mt-3 max-w-2xl text-[0.9rem] leading-relaxed text-muted">{description}</p>
          ) : null}
        </div>
        {right ? <div className="shrink-0 pt-1">{right}</div> : null}
      </div>
    </header>
  );
}
