import { NavLink, useNavigate } from "react-router-dom";
import { House, ShieldCheck, X } from "lucide-react";
import { CATEGORIES } from "../tools/categories";
import { TOOLS } from "../tools/registry";
import { useOfflineStore } from "../store/offline";
import { useUiStore } from "../store/ui";
import { cn } from "./ui";

export function BrandMark() {
  return (
    <div className="flex items-center gap-2.5">
      <img src="/icon.svg" alt="" className="h-8 w-8 rounded-lg" />
      <span className="text-[1.08rem] font-semibold tracking-tight text-ink">墨方 PDF</span>
    </div>
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const navigate = useNavigate();
  const ui = useUiStore();
  const offline = useOfflineStore();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between px-4 pb-3 pt-4">
        <button type="button" onClick={() => { navigate("/"); onNavigate?.(); }} className="text-left" aria-label="返回工作台">
          <BrandMark />
        </button>
        {onNavigate ? (
          <button type="button" className="btn btn-icon btn-sm btn-ghost lg:hidden" onClick={onNavigate} aria-label="关闭导航">
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-3 pb-2" aria-label="工具导航">
        <NavLink
          to="/"
          end
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              "group flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[0.84rem] transition-colors",
              isActive ? "bg-panel font-medium text-ink" : "text-ink2 hover:bg-panel/70 hover:text-ink",
            )
          }
        >
          {({ isActive }) => (
            <>
              <House className={cn("h-[15px] w-[15px] shrink-0", isActive ? "text-accent" : "text-muted")} />
              <span>工作台</span>
            </>
          )}
        </NavLink>

        {CATEGORIES.map((category) => {
          const tools = TOOLS.filter((tool) => tool.category === category.id);
          return (
            <div key={category.id} className="mt-4">
              <div className="px-2.5 pb-1 text-[0.7rem] font-medium text-faint">{category.label}</div>
              <div className="space-y-0.5">
                {tools.map((tool) => {
                  const Icon = tool.icon;
                  return (
                    <NavLink
                      key={tool.id}
                      to={`/tool/${tool.id}`}
                      onClick={onNavigate}
                      className={({ isActive }) =>
                        cn(
                          "group flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[0.84rem] transition-colors",
                          isActive ? "bg-panel font-medium text-ink" : "text-ink2 hover:bg-panel/70 hover:text-ink",
                        )
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <Icon className={cn("h-[15px] w-[15px] shrink-0", isActive ? "text-accent" : "text-muted")} />
                          <span className="truncate">{tool.name}</span>
                        </>
                      )}
                    </NavLink>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="border-t border-line px-3 py-3">
        <button
          type="button"
          onClick={() => {
            ui.setPrivacyOpen(true);
            onNavigate?.();
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[0.8rem] text-ink2 transition-colors hover:bg-panel hover:text-ink"
          aria-label="隐私与网络面板"
          data-offline-ready={offline.ready ? "true" : "false"}
          title={
            offline.ready
              ? offline.builtIn
                ? "本机处理 · 扩展内置资源，可离线使用"
                : "本机处理 · 引擎已缓存，可离线使用"
              : "本机处理 · 文件不会上传"
          }
        >
          <ShieldCheck className="h-4 w-4 text-accent" />
          <span>本机处理</span>
          <span
            className={cn(
              "ml-auto h-1.5 w-1.5 rounded-full",
              offline.ready ? "bg-accent" : offline.online ? "bg-gold" : "bg-warn",
            )}
            aria-hidden
          />
        </button>
      </div>
    </div>
  );
}

export function Sidebar() {
  const navOpen = useUiStore((s) => s.navOpen);
  const setNavOpen = useUiStore((s) => s.setNavOpen);
  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[228px] border-r border-line bg-paper lg:block">
        <SidebarContent />
      </aside>
      {navOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-[var(--c-overlay)] backdrop-blur-sm animate-fade-in" onClick={() => setNavOpen(false)} />
          <aside
            className="drawer-left absolute inset-y-0 left-0 w-[260px] max-w-[84vw] border-r border-line shadow-xl"
            style={{ background: "var(--c-bg)" }}
            role="dialog"
            aria-modal="true"
            aria-label="导航"
          >
            <SidebarContent onNavigate={() => setNavOpen(false)} />
          </aside>
        </div>
      ) : null}
    </>
  );
}
