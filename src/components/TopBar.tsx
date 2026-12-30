import { Link, useLocation } from "react-router-dom";
import { ArrowLeft, History, Moon, Search, ShieldCheck, Sun } from "lucide-react";
import { useJobsStore } from "../store/jobs";
import { useOfflineStore } from "../store/offline";
import { useUiStore } from "../store/ui";
import { getTool } from "../tools/registry";
import { Spinner, cn } from "./ui";

export function TopBar() {
  const location = useLocation();
  const ui = useUiStore();
  const offline = useOfflineStore();
  const jobs = useJobsStore((s) => s.jobs);
  const activeJobs = jobs.filter((j) => j.status === "running" || j.status === "queued").length;

  const toolMatch = location.pathname.match(/^\/tool\/([^/]+)/);
  const tool = toolMatch ? getTool(toolMatch[1]) : undefined;

  return (
    <header className="sticky top-0 z-30 shrink-0 border-b border-line bg-paper/95 backdrop-blur-md">
      <div className="flex h-[48px] items-center gap-2 px-4 sm:px-6 lg:px-8">
        {tool ? (
          <div className="flex min-w-0 items-center gap-1.5">
            <Link
              to="/"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-1 text-[0.82rem] text-muted transition-colors hover:bg-panel2 hover:text-ink"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>工作台</span>
            </Link>
            <span className="text-faint">/</span>
            <span className="truncate text-[0.86rem] font-medium text-ink">{tool.name}</span>
          </div>
        ) : (
          <Link to="/" className="flex items-center gap-2" aria-label="墨方 PDF 工作台">
            <img src="/icon.svg" alt="" className="h-7 w-7 rounded-lg" />
            <span className="text-[1rem] font-semibold tracking-tight text-ink">墨方 PDF</span>
          </Link>
        )}

        <div className="ml-auto flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => ui.setPrivacyOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[0.78rem] text-ink2 transition-colors hover:bg-panel2"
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
            <span className="hidden sm:inline">本机处理</span>
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                offline.ready ? "bg-accent" : offline.online ? "bg-gold" : "bg-warn",
              )}
              aria-hidden
            />
          </button>

          <button
            type="button"
            className="btn btn-icon btn-sm btn-ghost"
            onClick={() => ui.setCommandOpen(true)}
            aria-label="搜索工具"
            title="搜索工具（Ctrl+K）"
          >
            <Search className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => ui.setJobsOpen(true)}
            className="relative inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[0.78rem] text-ink2 transition-colors hover:bg-panel2"
            title="任务"
            aria-label={activeJobs > 0 ? `任务，${activeJobs} 个进行中` : "任务"}
          >
            {activeJobs > 0 ? <Spinner className="h-3.5 w-3.5 text-accent" /> : <History className="h-4 w-4" />}
            {jobs.length > 0 ? (
              <span className="font-mono text-[0.68rem] tabular-nums text-muted">{jobs.length}</span>
            ) : null}
          </button>

          <button
            type="button"
            className="btn btn-icon btn-sm btn-ghost"
            onClick={ui.toggleTheme}
            aria-label="切换深浅色主题"
            title="切换主题"
          >
            {ui.theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </header>
  );
}
