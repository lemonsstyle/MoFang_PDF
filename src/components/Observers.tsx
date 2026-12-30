import { useEffect, useState } from "react";
import { History, Trash2, X } from "lucide-react";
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
  const [filter, setFilter] = useState<"all" | "flagged">("all");

  useEscape(open, () => setOpen(false));
  if (!open) return null;

  const flagged = privacy.records.filter((r) => !r.sameOrigin || !["GET", "HEAD", "WS"].includes(r.method) || r.bytesOut > 0);
  const records = filter === "flagged" ? flagged : privacy.records;
  const clean = privacy.uploadedBytes === 0 && privacy.externalRequests === 0;

  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-[var(--c-overlay)] backdrop-blur-sm animate-fade-in" onClick={() => setOpen(false)} />
      <aside
        className="drawer-right absolute inset-y-0 right-0 flex w-full max-w-[520px] flex-col border-l border-line bg-paper shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label="隐私与网络"
      >
        <div className="flex items-center gap-3 border-b border-line bg-panel px-5 py-4">
          <span className={cn("flex h-8 w-8 items-center justify-center rounded-lg border", clean ? "border-jade/30 bg-jadesoft text-jade" : "border-danger/30 bg-dangersoft text-danger")}>
            <ShieldCheckIcon />
          </span>
          <div className="flex-1">
            <h2 className="font-display text-xl leading-none text-ink">隐私与网络</h2>
            <p className="mt-1.5 text-[0.7rem] text-muted">实时观测应用发出的每一个请求</p>
          </div>
          <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={() => setOpen(false)} aria-label="关闭隐私面板">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-4">
          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-xl border border-line bg-panel p-3.5">
              <div className="text-[0.66rem] tracking-wider text-faint">上传字节</div>
              <div
                data-testid="uploaded-bytes"
                className={cn("mt-1 font-mono text-[1.35rem] tabular-nums", privacy.uploadedBytes === 0 ? "text-accent" : "text-danger")}
              >
                {privacy.uploadedBytes === 0 ? "0 B" : `${privacy.uploadedBytes} B`}
              </div>
              <div className="mt-0.5 text-[0.68rem] text-muted">请求体中携带的数据量</div>
            </div>
            <div className="rounded-xl border border-line bg-panel p-3.5">
              <div className="text-[0.66rem] tracking-wider text-faint">跨域请求</div>
              <div
                data-testid="external-requests"
                className={cn("mt-1 font-mono text-[1.35rem] tabular-nums", privacy.externalRequests === 0 ? "text-accent" : "text-danger")}
              >
                {privacy.externalRequests}
              </div>
              <div className="mt-0.5 text-[0.68rem] text-muted">跨域请求会被浏览器拦截</div>
            </div>
            <div className="rounded-xl border border-line bg-panel p-3.5">
              <div className="text-[0.66rem] tracking-wider text-faint">本机资源加载</div>
              <div className="mt-1 font-mono text-[1.35rem] tabular-nums text-ink">{privacy.localRequests}</div>
              <div className="mt-0.5 text-[0.68rem] text-muted">界面、字体与引擎脚本</div>
            </div>
            <div className="rounded-xl border border-line bg-panel p-3.5">
              <div className="text-[0.66rem] tracking-wider text-faint">上传 / 写入请求</div>
              <div className={cn("mt-1 font-mono text-[1.35rem] tabular-nums", privacy.nonGetRequests === 0 ? "text-ink" : "text-warn")}>
                {privacy.nonGetRequests}
              </div>
              <div className="mt-0.5 text-[0.68rem] text-muted">非只读请求的发送次数</div>
            </div>
          </div>

          <div className="flex items-center gap-2 rounded-xl border border-line bg-panel px-3.5 py-2.5 text-[0.74rem] text-muted">
            <span className={cn("h-1.5 w-1.5 rounded-full", offline.ready ? "bg-accent" : "bg-gold")} />
            {offline.ready
              ? offline.builtIn
                ? "离线就绪 · 资源随扩展内置"
                : `离线就绪 · ${offline.cachedFiles || 98} 个资源已缓存`
              : offline.online
                ? "在线 · 首次访问后会在后台缓存引擎，随后可离线使用"
                : "当前离线 · 已加载的功能仍可使用"}
          </div>

          <div className="rounded-xl border border-line bg-panel p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-[0.8rem] font-semibold text-ink">网络记录</h3>
                <p className="mt-0.5 text-[0.68rem] text-muted">记录应用发出的网络请求与静态资源加载</p>
              </div>
              <div className="segmented">
                <button type="button" className="segmented-item" data-active={filter === "all"} onClick={() => setFilter("all")}>
                  全部
                </button>
                <button type="button" className="segmented-item" data-active={filter === "flagged"} onClick={() => setFilter("flagged")}>
                  可疑（{flagged.length}）
                </button>
              </div>
            </div>
            <div className="mt-3 max-h-[260px] overflow-y-auto rounded-lg border border-line bg-paper">
              {records.length === 0 ? (
                <div className="px-3 py-6 text-center text-[0.74rem] text-muted">
                  {filter === "flagged" ? "没有任何非 GET、跨域或携带上传数据的请求。" : "暂无网络记录。"}
                </div>
              ) : (
                <ul className="divide-y divide-line/70">
                  {records.map((r) => {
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
          </div>

          <div className="rounded-xl border border-line bg-panel p-4">
            <h3 className="text-[0.8rem] font-semibold text-ink">为什么可以放心</h3>
            <ul className="mt-2.5 space-y-2 text-[0.74rem] leading-relaxed text-ink2">
              <li className="flex gap-2"><span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-accent" />渲染、编辑、转换与 OCR 都在浏览器本机完成，文档不会进入网络请求。</li>
              <li className="flex gap-2"><span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-accent" />生产构建通过 CSP 限制为同源连接，跨域上传会被浏览器直接拦截。</li>
              <li className="flex gap-2"><span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-accent" />引擎与字体在首次加载后缓存到本机，断网后仍可使用。</li>
            </ul>
            <div className="mt-3 rounded-lg border border-line bg-paper p-3">
              <div className="font-mono text-[0.62rem] tracking-[0.12em] text-faint">自行验证</div>
              <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[0.72rem] leading-relaxed text-ink2">
                <li>打开开发者工具 Network 面板，等待状态显示「离线就绪」。</li>
                <li>把网络切换为 Offline，刷新页面。</li>
                <li>转换一份本地 PDF —— 仍可完整导出；Network 中不会出现文档上传请求。</li>
              </ol>
            </div>
          </div>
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

function ShieldCheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}
