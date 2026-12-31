import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "./ui";

export interface FontPickerOption {
  value: string;
  label: string;
  fontFamily?: string;
  fontWeight?: number;
}

export function FontPicker({
  value,
  options,
  onChange,
  ariaLabel = "字体",
}: {
  value: string;
  options: FontPickerOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.value === value) || options[0];

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative min-w-0 flex-1">
      <button
        type="button"
        className="select flex w-full items-center gap-2 text-left"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        data-font-value={value}
        onClick={() => setOpen((current) => !current)}
      >
        <span
          className="min-w-0 flex-1 truncate"
          style={{ fontFamily: selected?.fontFamily, fontWeight: selected?.fontWeight }}
        >
          {selected?.label || "选择字体"}
        </span>
        <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 text-muted transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div
          role="listbox"
          aria-label={`${ariaLabel}选项`}
          className="absolute left-0 right-0 top-[calc(100%+4px)] z-50 max-h-56 overflow-y-auto rounded-lg border border-line bg-panel p-1 shadow-lg"
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              className={cn(
                "flex min-h-9 w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[0.82rem] text-ink2 hover:bg-paper2",
                option.value === value && "bg-accent/8 text-accent",
              )}
              onClick={() => {
                onChange(option.value);
                setOpen(false);
              }}
            >
              <span
                className="min-w-0 flex-1 truncate"
                style={{ fontFamily: option.fontFamily, fontWeight: option.fontWeight }}
              >
                {option.label}
              </span>
              {option.value === value ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
