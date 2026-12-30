import { NavLink, useNavigate } from "react-router-dom";
import { Command, House, Moon, Search, ShieldCheck, Sun, Wifi, WifiOff, X, Zap } from "lucide-react";
import { formatBytes } from "../lib/format";
import { isMacPlatform } from "../lib/platform";
import { CATEGORIES } from "../tools/categories";
import { TOOLS } from "../tools/registry";
import { useOfflineStore } from "../store/offline";
import { usePrivacyStore } from "../lib/privacy";
import { useUiStore } from "../store/ui";
import { cn } from "./ui";

export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cn("flex items-center gap-2.5", compact && "gap-2")}>
      <img src="/icon.svg" alt="" className="h-9 w-9 rounded-[0.65rem] shadow-sm" />
      <div className="leading-none">
        <div className="flex items-baseline gap-1.5">
          <span className="font-display text-[1.42rem] font-semibold tracking-tight text-ink">墨方</span>
          <span className="font-mono text-[0.62rem] tracking-[0.18em] text-muted">PDF</span>
        </div>
        <div className="mt-1.5 font-mono text-[0.58rem] tracking-[0.2em] text-faint">LOCAL STUDIO</div>
      </div>
    </div>
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const navigate = useNavigate();
  const ui = useUiStore();
  const privacy = usePrivacyStore();
  const offline = useOfflineStore();
  const cleanUpload = privacy.uploadedBytes === 0 && privacy.externalRequests === 0;
  const isMac = isMacPlatform();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between px-5 pb-4 pt-5">
        <button type="button" onClick={() => { navigate("/"); onNavigate?.(); }} className="text-left">
          <BrandMark />
        </button>
        {onNavigate ? (
          <button type="button" className="btn btn-icon btn-sm btn-ghost lg:hidden" onClick={onNavigate} aria-label="关闭导航">
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      <div className="px-4 pb-3">
        <button
          type="button"
          onClick={() => {
            ui.setCommandOpen(true);
            onNavigate?.();
          }}
          className="flex w-full items-center gap-2 rounded-xl border border-line bg-panel px-3 py-2.5 text-left text-[0.8rem] text-muted transition hover:border-linestrong hover:text-ink"
          aria-label={`搜索工具（${isMac ? "⌘K" : "Ctrl+K"}）`}
        >
          <Search className="h-3.5 w-3.5" />
          <span className="flex-1">搜索工具…</span>
          <span className="hidden items-center gap-1 xl:inline-flex">
            {isMac ? (
              <span className="kbd"><Command className="h-2.5 w-2.5" /></span>
            ) : (
              <span className="kbd">Ctrl</span>
            )}
            <span className="kbd">K</span>
          </span>
        </button>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-3 pb-3" aria-label="工具导航">
        <NavLink
          to="/"
          end
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              "group mb-3 flex items-center gap-2.5 rounded-lg border px-2.5 py-2 text-[0.82rem] transition-all",
              isActive
                ? "border-line bg-panel text-ink shadow-[0_1px_0_rgba(0,0,0,0.03)]"
                : "border-transparent text-ink2 hover:bg-panel/70 hover:text-ink",
            )
          }
        >
          {({ isActive }) => (
            <>
              <House className={cn("h-[15px] w-[15px] shrink-0 transition-colors", isActive ? "text-accent" : "text-muted group-hover:text-ink2")} />
              <span className="truncate">工作台首页</span>
              {isActive ? <span className="ml-auto h-1.5 w-1.5 rounded-full bg-accent" aria-hidden /> : null}
            </>
          )}
        </NavLink>

        {CATEGORIES.map((category) => {
          const tools = TOOLS.filter((tool) => tool.category === category.id);
          return (
            <div key={category.id} className="mb-4">
              <div className="flex items-center gap-2 px-2.5 pb-1.5 pt-1">
                <span className="font-mono text-[0.6rem] tracking-[0.16em] text-faint">{category.en}</span>
                <span className="text-[0.68rem] text-faint">{category.label}</span>
                <span className="ml-auto h-px flex-1 bg-line" />
              </div>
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
                          "group flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[0.82rem] transition-all",
                          isActive
                            ? "bg-panel text-ink shadow-[0_1px_0_rgba(0,0,0,0.03)] border border-line"
                            : "border border-transparent text-ink2 hover:bg-panel/70 hover:text-ink",
                        )
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <Icon className={cn("h-[15px] w-[15px] shrink-0 transition-colors", isActive ? "text-accent" : "text-muted group-hover:text-ink2")} />
                          <span className="truncate">{tool.name}</span>
                          {isActive ? <span className="ml-auto h-1.5 w-1.5 rounded-full bg-accent" aria-hidden /> : null}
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

      <div className="border-t border-line p-3">
        <button
          type="button"
          onClick={() => {
            ui.setPrivacyOpen(true);
            onNavigate?.();
          }}
          className="w-full rounded-xl border border-line bg-panel p-3 text-left transition hover:border-linestrong"
          aria-label="查看隐私与网络面板"
        >
          <div className="flex items-center gap-2">
            <span className={cn("flex h-6 w-6 items-center justify-center rounded-md", cleanUpload ? "bg-jadesoft text-jade" : "bg-dangersoft text-danger")}>
              <ShieldCheck className="h-3.5 w-3.5" />
            </span>
            <span className="text-[0.78rem] font-medium text-ink">本机处理</span>
            <span className="ml-auto font-mono text-[0.64rem] tabular-nums text-muted">
              {cleanUpload ? "0 B 上传" : `${formatBytes(privacy.uploadedBytes)} 上传`}
            </span>
          </div>
          <div className="mt-1.5 flex items-center gap-1.5 text-[0.68rem] text-muted">
            {offline.ready ? (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-jade" />
                {offline.builtIn ? "离线就绪 · 资源随扩展内置" : `离线就绪 · ${offline.cachedFiles || "全部"} 个资源已缓存`}
              </>
            ) : offline.online ? (
              <>
                <Zap className="h-3 w-3 text-gold" />
                在线 · 引擎已在本机
              </>
            ) : (
              <>
                <WifiOff className="h-3 w-3 text-warn" />
                当前离线 · 已加载功能仍可使用
              </>
            )}
          </div>
        </button>
        <div className="mt-2 flex items-center justify-between px-1">
          <span className="font-mono text-[0.6rem] tracking-[0.12em] text-faint">15 TOOLS · v1.0</span>
          <div className="flex items-center gap-1">
            {offline.online ? <Wifi className="h-3 w-3 text-faint" /> : <WifiOff className="h-3 w-3 text-warn" />}
            <button
              type="button"
              className="btn btn-icon btn-sm btn-ghost"
              onClick={ui.toggleTheme}
              aria-label="切换深浅色主题"
              title="切换主题"
            >
              {ui.theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function Sidebar() {
  const navOpen = useUiStore((s) => s.navOpen);
  const setNavOpen = useUiStore((s) => s.setNavOpen);
  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[252px] border-r border-line bg-paper2/70 backdrop-blur-sm lg:block">
        <SidebarContent />
      </aside>
      {navOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-[var(--c-overlay)] backdrop-blur-sm animate-fade-in" onClick={() => setNavOpen(false)} />
          <aside
            className="drawer-left absolute inset-y-0 left-0 w-[286px] max-w-[86vw] border-r border-line bg-paper shadow-2xl"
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
