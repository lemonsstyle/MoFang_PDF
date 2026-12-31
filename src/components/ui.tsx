import clsx, { type ClassValue } from "clsx";
import { LoaderCircle } from "lucide-react";
import { Children, cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from "react";

export function cn(...inputs: ClassValue[]): string {
  return clsx(inputs);
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle className={cn("animate-spin-slow", className)} aria-hidden />;
}

export function Field({
  label,
  hint,
  right,
  children,
  className,
}: {
  label: string;
  hint?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const autoId = useId();
  const child = Children.count(children) === 1 && isValidElement(children)
    ? (children as ReactElement<any>)
    : null;
  const isNative =
    child && typeof child.type === "string" && ["input", "select", "textarea"].includes(child.type);
  const childId: string | undefined = isNative
    ? (child.props.id as string | undefined) ?? autoId
    : undefined;
  let control: ReactNode = children;
  if (isNative && child) {
    control = cloneElement(child, {
      id: childId,
      "aria-label": child.props["aria-label"] ?? label,
    });
  } else if (child && child.type === NumberInput) {
    control = cloneElement(child, {
      ariaLabel: child.props.ariaLabel ?? label,
    });
  }
  return (
    <div className={className}>
      <div className="field-label">
        {isNative ? (
          <label htmlFor={childId}>{label}</label>
        ) : (
          <span>{label}</span>
        )}
        {right}
      </div>
      {control}
      {hint ? <div className="field-hint mt-1.5">{hint}</div> : null}
    </div>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  block,
  ariaLabel,
}: {
  options: { value: T; label: ReactNode; title?: string }[];
  value: T;
  onChange: (value: T) => void;
  block?: boolean;
  ariaLabel?: string;
}) {
  return (
    <div className={cn("segmented", block && "segmented-block")} role="tablist" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          title={option.title}
          aria-selected={value === option.value}
          className="segmented-item"
          data-active={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel ?? (typeof label === "string" ? label : undefined)}
      onClick={() => onChange(!checked)}
      className="flex w-full items-start gap-3 text-left group"
    >
      <span
        className={cn(
          "mt-0.5 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors",
          checked ? "bg-accent border-accent" : "bg-paper2 border-linestrong",
        )}
      >
        <span
          className={cn(
            "block h-3.5 w-3.5 rounded-full bg-panel shadow-sm transition-transform",
            checked ? "translate-x-[17px]" : "translate-x-[2px]",
          )}
        />
      </span>
      <span>
        <span className="block text-[0.82rem] font-medium text-ink leading-5">{label}</span>
        {hint ? <span className="block text-[0.72rem] text-muted leading-relaxed mt-0.5">{hint}</span> : null}
      </span>
    </button>
  );
}

export function RangeField({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  display,
  hint,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  display?: (value: number) => string;
  hint?: ReactNode;
}) {
  return (
    <div>
      <div className="field-label">
        <span>{label}</span>
        <span className="font-mono text-[0.72rem] text-ink2 tabular-nums">{display ? display(value) : value}</span>
      </div>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={display ? display(value) : String(value)}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-1.5 appearance-none rounded-full bg-paper2 accent-[var(--c-accent)] cursor-pointer"
        style={{ accentColor: "var(--c-accent)" }}
      />
      {hint ? <div className="field-hint mt-1.5">{hint}</div> : null}
    </div>
  );
}

export function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <div className="field-label">
        <span>{label}</span>
      </div>
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 w-11 rounded-md border border-line bg-panel p-1 cursor-pointer"
          aria-label={`${label}颜色`}
        />
        <input
          type="text"
          aria-label={`${label}十六进制色值`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="input min-w-0 font-mono !text-[0.78rem] uppercase"
          maxLength={7}
        />
      </div>
    </div>
  );
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix,
  className,
  ariaLabel,
}: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <div className={cn("relative", className)}>
      <input
        type="number"
        aria-label={ariaLabel}
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (!Number.isNaN(n)) onChange(n);
        }}
        className={cn("input font-mono tabular-nums", suffix && "pr-10")}
      />
      {suffix ? (
        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[0.7rem] text-muted pointer-events-none">
          {suffix}
        </span>
      ) : null}
    </div>
  );
}

export function EmptyHint({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-10 px-6">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-paper2 text-muted">
        {icon}
      </div>
      <div className="font-display text-lg text-ink">{title}</div>
      {children ? <div className="mt-1 max-w-xs text-xs text-muted leading-relaxed">{children}</div> : null}
    </div>
  );
}
