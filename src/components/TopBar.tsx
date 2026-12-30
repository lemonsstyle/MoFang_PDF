import { Link, useLocation } from "react-router-dom";
import { History, Menu, Moon, Search, Sun } from "lucide-react";
import { useJobsStore } from "../store/jobs";
import { useUiStore } from "../store/ui";
import { getTool } from "../tools/registry";
import { Spinner, cn } from "./ui";

export function TopBar() {
  const location = useLocation();
  const ui = useUiStore();
  const jobs = useJobsStore((s) => s.jobs);
  const activeJobs = jobs.filter((j) => j.status === "running" || j.status === "queued").length;

  const toolMatch = location.pathname.match(/^\/tool\/([^/]+)/);
  const tool = toolMatch ? getTool(toolMatch[1]) : undefined;

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-paper/90 backdrop-blur-md">
      <div className="flex h-[52px] items-center gap-2 px-4 sm:px-6 lg:px-8">
        <button
          type="button"
          className="btn btn-icon btn-sm btn-ghost lg:hidden"
          onClick={() => ui.setNavOpen(true)}
          aria-label="打开导航"
        >
          <Menu className="h-4 w-4" />
        </button>

        <div className="flex min-w-0 items-center gap-1.5 text-[0.82rem]">
          {tool ? (
            <>
              <Link to="/" className="shrink-0 text-muted transition-colors hover:text-ink">
                工作台
              </Link>
              <span className="text-faint">/</span>
              <span className="truncate font-medium text-ink">{tool.name}</span>
            </>
          ) : null}
        </div>

        <div className="ml-auto flex items-center gap-1">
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
