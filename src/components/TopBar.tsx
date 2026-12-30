import { Link, useLocation } from "react-router-dom";
import { History, Menu, Moon, ShieldCheck, Sun, TriangleAlert } from "lucide-react";
import { formatBytes } from "../lib/format";
import { useJobsStore } from "../store/jobs";
import { useOfflineStore } from "../store/offline";
import { usePrivacyStore } from "../lib/privacy";
import { useUiStore } from "../store/ui";
import { CATEGORY_LABELS } from "../tools/categories";
import { getTool } from "../tools/registry";
import { cn, Spinner } from "./ui";

export function TopBar() {
  const location = useLocation();
  const ui = useUiStore();
  const privacy = usePrivacyStore();
  const offline = useOfflineStore();
  const jobs = useJobsStore((s) => s.jobs);
  const activeJobs = jobs.filter((j) => j.status === "running" || j.status === "queued").length;

  const toolMatch = location.pathname.match(/^\/tool\/([^/]+)/);
  const tool = toolMatch ? getTool(toolMatch[1]) : undefined;

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-paper/82 backdrop-blur-md">
      <div className="flex h-[54px] items-center gap-3 px-4 sm:px-6 lg:px-8">
        <button
          type="button"
          className="btn btn-icon btn-sm btn-ghost lg:hidden"
          onClick={() => ui.setNavOpen(true)}
          aria-label="打开导航"
        >
          <Menu className="h-4 w-4" />
        </button>

        <div className="flex min-w-0 items-center gap-2 text-[0.78rem]">
          <Link to="/" className="text-muted hover:text-ink transition-colors shrink-0">
            工作台
          </Link>
          {tool ? (
            <>
              <span className="text-faint">/</span>
              <span className="text-faint shrink-0">{CATEGORY_LABELS[tool.category]}</span>
              <span className="text-faint">/</span>
              <span className="truncate font-medium text-ink">{tool.name}</span>
            </>
          ) : (
            <>
              <span className="text-faint">/</span>
              <span className="font-medium text-ink">首页</span>
            </>
          )}
        </div>

        <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
          <span
            className={cn(
              "hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[0.68rem] sm:inline-flex",
              offline.ready
                ? "border-jade/25 bg-jadesoft text-jade"
                : offline.online
                  ? "border-line bg-panel text-muted"
                  : "border-warn/30 bg-warnsoft text-warn",
            )}
            title={offline.ready ? "应用与引擎资源已缓存，断网后仍可使用" : "首次访问会在后台缓存引擎资源"}
          >
            <span className={cn("h-1.5 w-1.5 rounded-full", offline.ready ? "bg-jade" : offline.online ? "bg-gold" : "bg-warn")} />
            {offline.ready ? "离线就绪" : offline.online ? "在线" : "离线"}
          </span>

          <button
            type="button"
            onClick={() => ui.setPrivacyOpen(true)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-[0.7rem] transition-colors",
              privacy.uploadedBytes === 0 && privacy.externalRequests === 0
                ? "border-line bg-panel text-ink2 hover:border-linestrong"
                : "border-danger/30 bg-dangersoft text-danger",
            )}
            title="查看实时网络记录"
          >
            {privacy.externalRequests > 0 || privacy.uploadedBytes > 0 ? (
              <TriangleAlert className="h-3.5 w-3.5" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5 text-jade" />
            )}
            <span className="sr-only">隐私与网络面板：</span>
            <span className="hidden md:inline">
              {privacy.uploadedBytes > 0 ? `${formatBytes(privacy.uploadedBytes)} 上传` : "0 B 上传"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => ui.setJobsOpen(true)}
            className="relative inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 text-[0.7rem] text-ink2 transition-colors hover:border-linestrong"
            title="任务面板"
          >
            {activeJobs > 0 ? <Spinner className="h-3.5 w-3.5 text-accent" /> : <History className="h-3.5 w-3.5" />}
            <span className="sr-only">任务面板</span>
            <span className="hidden sm:inline">任务</span>
            {jobs.length > 0 ? (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-ink px-1 font-mono text-[0.58rem] text-paper tabular-nums">
                {jobs.length}
              </span>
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
