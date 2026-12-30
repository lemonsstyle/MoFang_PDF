import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { cn } from "./ui";

export function PageHeader({
  title,
  description,
  icon,
  right,
  back,
  className,
}: {
  eyebrow?: string;
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  right?: ReactNode;
  back?: { to: string; label: string };
  className?: string;
}) {
  return (
    <header className={cn("mb-5", className)}>
      {back ? (
        <Link to={back.to} className="mb-3 inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-accent">
          <ArrowLeft className="h-3.5 w-3.5" />
          {back.label}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            {icon ? (
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                {icon}
              </span>
            ) : null}
            <h1 className="text-[1.4rem] font-semibold leading-tight tracking-tight text-ink">{title}</h1>
          </div>
          {description ? (
            <p className="mt-1.5 max-w-2xl text-[0.82rem] leading-relaxed text-muted">{description}</p>
          ) : null}
        </div>
        {right ? <div className="shrink-0">{right}</div> : null}
      </div>
    </header>
  );
}
