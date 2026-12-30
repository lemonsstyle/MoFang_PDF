import { useEffect } from "react";
import { ChevronDown, History, ShieldCheck, Trash2, X } from "lucide-react";
import { usePrivacyStore } from "../lib/privacy";
import { useOfflineStore } from "../store/offline";
import { useJobsStore } from "../store/jobs";
import { useUiStore } from "../store/ui";
import { JobCard } from "./JobCard";
import { EmptyHint, cn } from "./ui";

function useEscape(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);
}

export function JobsDrawer() {
  const open = useUiStore((s) => s.jobsOpen);
  const setOpen = useUiStore((s) => s.setJobsOpen);
  const jobs = useJobsStore((s) => s.jobs);
  const clearHistory = useJobsStore((s) => s.clearHistory);
  const historyCount = jobs.filter((j) => j.fromHistory).length;

  useEscape(open, () => setOpen(false));
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-[var(--c-overlay)] backdrop-blur-sm animate-fade-in" onClick={() => setOpen(false)} />
      <aside
        className="drawer-right absolute inset-y-0 right-0 flex w-full max-w-[460px] flex-col border-l border-line bg-paper shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label="任务"
      >
        <div className="flex items-center gap-3 border-b border-line bg-panel px-5 py-4">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-paper2 text-ink2">
            <History className="h-4 w-4" />
          </span>
          <div className="flex-1">
            <h2 className="font-display text-xl leading-none text-ink">任务</h2>
            <p className="mt-1.5 text-[0.7rem] text-muted">
              {jobs.length} 条记录 · 结果保存在本机，可离线重新下载
            </p>
          </div>
          {historyCount > 0 ? (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => void clearHistory()}
              title="仅清除已保存到本机的历史记录"
            >
              <Trash2 className="h-3.5 w-3.5" />
              清空历史
            </button>
          ) : null}
          <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => setOpen(false)} aria-label="关闭任务面板">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {jobs.length === 0 ? (
            <EmptyHint icon={<History className="h-5 w-5" />} title="还没有任务">
              选一个工具、添加文件并开始处理，任务进度与下载结果会出现在这里。
            </EmptyHint>
          ) : (
            <div className="space-y-3">
              {jobs.map((job) => (
                <JobCard key={job.id} job={job} compact />
              ))}
            </div>
          )}
        </div>
        <div className="border-t border-line bg-panel px-5 py-3 text-[0.68rem] text-muted">
          输入文件只保留在当前页面内存中，不会写入磁盘；输出结果保存在本机浏览器存储中。
        </div>
      </aside>
    </div>
  );
}

export function PrivacyDrawer() {
  const open = useUiStore((s) => s.privacyOpen);
  const setOpen = useUiStore((s) => s.setPrivacyOpen);
  const privacy = usePrivacyStore();
  const offline = useOfflineStore();

  useEscape(open, () => setOpen(false));
  if (!open) return null;

  const clean = privacy.uploadedBytes === 0 && privacy.externalRequests === 0;
  const offlineText = offline.ready
    ? offline.builtIn
      ? "离线可用 · 资源随扩展内置"
      : `离线可用 · 已缓存 ${offline.cachedFiles || 98} 项`
    : offline.online
      ? "在线 · 引擎加载后即可离线"
      : "离线 · 已加载功能仍可使用";

  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-[var(--c-overlay)] backdrop-blur-sm animate-fade-in" onClick={() => setOpen(false)} />
      <aside
        className="drawer-right absolute inset-y-0 right-0 flex w-full max-w-[420px] flex-col border-l border-line bg-paper shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label="本机处理"
      >
        <div className="flex items-center gap-3 border-b border-line bg-panel px-5 py-4">
          <span className={cn("flex h-8 w-8 items-center justify-center rounded-lg border", clean ? "border-jade/30 bg-jadesoft text-jade" : "border-danger/30 bg-dangersoft text-danger")}>
            <ShieldCheck className="h-4 w-4" />
          </span>
          <div className="flex-1">
            <h2 className="font-display text-xl leading-none text-ink">本机处理</h2>
            <p className="mt-1.5 text-[0.7rem] text-muted">文件只在本机处理，不会上传。</p>
          </div>
          <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => setOpen(false)} aria-label="关闭隐私面板">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-xl border border-line bg-panel p-3.5">
              <div className="text-[0.68rem] text-muted">上传字节</div>
              <div
                data-testid="uploaded-bytes"
                className={cn("mt-1 font-mono text-[1.35rem] tabular-nums", privacy.uploadedBytes === 0 ? "text-accent" : "text-danger")}
              >
                {privacy.uploadedBytes === 0 ? "0 B" : `${privacy.uploadedBytes} B`}
              </div>
            </div>
            <div className="rounded-xl border border-line bg-panel p-3.5">
              <div className="text-[0.68rem] text-muted">跨域请求</div>
              <div
                data-testid="external-requests"
                className={cn("mt-1 font-mono text-[1.35rem] tabular-nums", privacy.externalRequests === 0 ? "text-accent" : "text-danger")}
              >
                {privacy.externalRequests}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-line bg-panel px-3.5 py-2.5 text-[0.72rem] text-muted">
            <div className="flex items-center gap-2">
              <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", offline.ready ? "bg-accent" : "bg-gold")} />
              <span>{offlineText}</span>
            </div>
            <div className="mt-1 pl-3.5 font-mono text-[0.62rem] text-faint">
              本机资源 {privacy.localRequests} · 写入 {privacy.nonGetRequests}
            </div>
          </div>

          <details
            className="group overflow-hidden rounded-xl border border-line bg-panel"
            open={!clean}
          >
            <summary className="flex cursor-pointer list-none select-none items-center justify-between gap-2 px-3.5 py-3 text-[0.78rem] font-medium text-ink2 hover:text-ink [&::-webkit-details-marker]:hidden">
              <span className="flex items-center gap-2">
                <History className="h-3.5 w-3.5 text-muted" />
                网络记录
                <span className="font-mono text-[0.64rem] font-normal text-faint">{privacy.records.length}</span>
              </span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted transition-transform group-open:rotate-180" />
            </summary>
            <div className="max-h-[360px] overflow-y-auto border-t border-line bg-paper">
              {privacy.records.length === 0 ? (
                <div className="px-3 py-5 text-center text-[0.72rem] text-muted">暂无网络记录。</div>
              ) : (
                <ul className="divide-y divide-line/70">
                  {privacy.records.map((r) => {
                    const risky = !r.sameOrigin || !["GET", "HEAD", "WS"].includes(r.method) || r.bytesOut > 0;
                    return (
                      <li key={r.id} className="flex items-start gap-2.5 px-3 py-2">
                        <span
                          className={cn(
                            "mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[0.58rem] uppercase",
                            risky ? "bg-dangersoft text-danger" : "bg-paper2 text-muted",
                          )}
                        >
                          {r.method}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-[0.68rem] text-ink2" title={r.url}>
                            {r.url.replace(/^https?:\/\/[^/]+/, "") || "/"}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[0.62rem] text-faint">
                            <span>{sourceLabel(r.source)} · {kindLabel(r.kind)}</span>
                            <span>{r.host}</span>
                            {r.bytesOut > 0 ? <span className="text-danger">请求体 {r.bytesOut} B</span> : null}
                            {!r.sameOrigin ? <span className="text-danger">跨域</span> : null}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </details>
        </div>
      </aside>
    </div>
  );
}

function sourceLabel(source: string): string {
  const map: Record<string, string> = {
    static: "静态资源",
    app: "应用",
    pdfium: "渲染引擎",
    convert: "转换引擎",
    text: "文本分析",
    ocr: "OCR 引擎",
  };
  return map[source] || source;
}

function kindLabel(kind: string): string {
  const map: Record<string, string> = {
    img: "图片",
    css: "样式",
    script: "脚本",
    link: "预加载",
    fetch: "请求",
    "worker-fetch": "后台请求",
    xhr: "请求",
    websocket: "实时连接",
    resource: "资源",
    "other": "资源",
  };
  return map[kind] || kind;
}

