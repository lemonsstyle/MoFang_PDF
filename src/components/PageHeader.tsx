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
  compact = false,
}: {
  eyebrow?: string;
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  right?: ReactNode;
  back?: { to: string; label: string };
  className?: string;
  compact?: boolean;
}) {
  return (
    <header className={cn("mb-4", className)}>
      {back ? (
        <Link to={back.to} className="mb-3 inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-accent">
          <ArrowLeft className="h-3.5 w-3.5" />
          {back.label}
        </Link>
      ) : null}
      <div className={cn("flex flex-wrap items-start justify-between gap-4", compact && "lg:flex-nowrap lg:items-center")}>
        <div className={cn("min-w-0", compact && "lg:flex lg:flex-1 lg:items-center lg:justify-between lg:gap-6")}>
          <div className="flex shrink-0 items-center gap-2.5">
            {icon ? (
              <span className={cn("flex shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent", compact ? "h-6 w-6" : "h-8 w-8")}>
                {icon}
              </span>
            ) : null}
            <h1 className={cn("font-semibold leading-tight tracking-tight text-ink", compact ? "text-[1rem]" : "text-[1.3rem]")}>{title}</h1>
          </div>
          {description ? (
            <p className={cn("mt-1.5 max-w-2xl text-[0.82rem] leading-relaxed text-muted", compact && "lg:mt-0 lg:max-w-none lg:shrink-0 lg:text-right lg:text-[0.75rem]")}>{description}</p>
          ) : null}
        </div>
        {right ? <div className="shrink-0">{right}</div> : null}
      </div>
    </header>
  );
}
