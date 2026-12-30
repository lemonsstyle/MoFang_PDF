import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CornerDownLeft, Search, ShieldCheck, Moon, Sun, X } from "lucide-react";
import { CATEGORY_LABELS } from "../tools/categories";
import { TOOLS } from "../tools/registry";
import { useUiStore } from "../store/ui";
import { cn } from "./ui";

interface Action {
  id: string;
  label: string;
  hint: string;
  category: string;
  icon: React.ComponentType<{ className?: string }>;
  run: () => void;
}

export function CommandPalette() {
  const open = useUiStore((s) => s.commandOpen);
  const setOpen = useUiStore((s) => s.setCommandOpen);
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open]);

  const actions: Action[] = useMemo(() => {
    const toolActions: Action[] = TOOLS.map((tool) => ({
      id: tool.id,
      label: tool.name,
      hint: tool.tagline,
      category: CATEGORY_LABELS[tool.category],
      icon: tool.icon,
      run: () => navigate(`/tool/${tool.id}`),
    }));
    const extra: Action[] = [
      {
        id: "privacy",
        label: "隐私与网络面板",
        hint: "查看实时网络记录与本机处理说明",
        category: "系统",
        icon: ShieldCheck,
        run: () => useUiStore.getState().setPrivacyOpen(true),
      },
      {
        id: "theme",
        label: useUiStore.getState().theme === "dark" ? "切换到浅色主题" : "切换到深色主题",
        hint: "纸白 / 夜墨",
        category: "系统",
        icon: useUiStore.getState().theme === "dark" ? Sun : Moon,
        run: () => useUiStore.getState().toggleTheme(),
      },
    ];
    return [...toolActions, ...extra];
  }, [navigate]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((a) =>
      `${a.label} ${a.hint} ${a.category} ${a.id}`.toLowerCase().includes(q),
    );
  }, [actions, query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((i) => Math.min(filtered.length - 1, i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter") {
        e.preventDefault();
        const action = filtered[active];
        if (action) {
          setOpen(false);
          action.run();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, filtered, active, setOpen]);

  if (!open) return null;

  let lastCategory = "";
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center px-4 pt-[12vh]">
      <div
        className="absolute inset-0 bg-[var(--c-overlay)] backdrop-blur-sm animate-fade-in"
        onClick={() => setOpen(false)}
      />
      <div
        className="animate-scale-in relative w-full max-w-[620px] overflow-hidden rounded-2xl border border-line bg-panel shadow-[0_30px_90px_-30px_rgba(0,0,0,0.6)]"
        role="dialog"
        aria-modal="true"
        aria-label="搜索工具与操作"
      >
        <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
          <Search className="h-4 w-4 text-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            placeholder="搜索工具或操作…"
            aria-label="搜索工具或操作"
            className="flex-1 bg-transparent text-[0.9rem] text-ink outline-none placeholder:text-faint"
          />
          <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => setOpen(false)} aria-label="关闭搜索">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="max-h-[52vh] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <div className="text-[0.86rem] text-ink2">没有找到与「{query.trim()}」匹配的工具</div>
              <p className="mt-1.5 text-[0.74rem] text-muted">可以试试「转换」「OCR」「签名」，或清除当前搜索。</p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    setQuery("");
                    setActive(0);
                    inputRef.current?.focus();
                  }}
                >
                  清除搜索
                </button>
                {["转换", "OCR", "签名", "压缩"].map((word) => (
                  <button
                    key={word}
                    type="button"
                    className="chip hover:border-accent hover:text-accent"
                    onClick={() => {
                      setQuery(word);
                      setActive(0);
                      inputRef.current?.focus();
                    }}
                  >
                    {word}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            filtered.map((action, index) => {
              const Icon = action.icon;
              const showHeader = action.category !== lastCategory;
              lastCategory = action.category;
              return (
                <div key={action.id}>
                  {showHeader ? (
                    <div className="px-3 pb-1 pt-2.5 font-mono text-[0.6rem] tracking-[0.16em] text-faint">
                      {action.category}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    onMouseEnter={() => setActive(index)}
                    onClick={() => {
                      setOpen(false);
                      action.run();
                    }}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors",
                      index === active ? "bg-paper2" : "hover:bg-paper2/60",
                    )}
                  >
                    <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line", index === active ? "bg-panel text-accent" : "text-muted")}>
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[0.83rem] font-medium text-ink">{action.label}</span>
                      <span className="block truncate text-[0.7rem] text-muted">{action.hint}</span>
                    </span>
                    {index === active ? <CornerDownLeft className="h-3.5 w-3.5 text-faint" /> : null}
                  </button>
                </div>
              );
            })
          )}
        </div>
        <div className="flex items-center gap-4 border-t border-line bg-paper2/60 px-4 py-2 text-[0.66rem] text-faint">
          <span className="flex items-center gap-1"><span className="kbd">↑</span><span className="kbd">↓</span> 选择</span>
          <span className="flex items-center gap-1"><span className="kbd">↵</span> 打开</span>
          <span className="flex items-center gap-1"><span className="kbd">esc</span> 关闭</span>
          <span className="ml-auto font-mono">{filtered.length} 项</span>
        </div>
      </div>
    </div>
  );
}
