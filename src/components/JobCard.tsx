import { useState, type ReactNode } from "react";
import {
  CircleAlert,
  CircleCheck,
  CircleX,
  Clock,
  Download,
  FileArchive,
  FileImage,
  FileText,
  FileType2,
  FileSpreadsheet,
  Info,
  Square,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { downloadJobAll, downloadOutput } from "../lib/download";
import { formatBytes, formatDate, formatDuration, formatPercent } from "../lib/format";
import type { Job, OutputFile, ReportNote } from "../lib/types";
import { cancelJob, useJobsStore } from "../store/jobs";
import { useUiStore } from "../store/ui";
import { Spinner, cn } from "./ui";
import { TablePreview } from "./TablePreview";
import type { ExtractedTable } from "../engine/tableExtract";

function StatusIcon({ job }: { job: Job }) {
  switch (job.status) {
    case "running":
      return <Spinner className="h-4 w-4 text-accent" />;
    case "done":
      return <CircleCheck className="h-4 w-4 text-jade" />;
    case "error":
      return <CircleAlert className="h-4 w-4 text-danger" />;
    case "cancelled":
      return <CircleX className="h-4 w-4 text-muted" />;
    default:
      return <Clock className="h-4 w-4 text-muted" />;
  }
}

function outputIcon(output: OutputFile): ReactNode {
  if (output.mime.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(output.name)) return <FileImage className="h-4 w-4" />;
  if (/\.xlsx$/i.test(output.name)) return <FileSpreadsheet className="h-4 w-4 text-jade" />;
  if (/\.docx$/i.test(output.name)) return <FileType2 className="h-4 w-4" />;
  if (/\.txt$/i.test(output.name)) return <FileText className="h-4 w-4" />;
  if (/\.zip$/i.test(output.name)) return <FileArchive className="h-4 w-4" />;
  return <FileText className="h-4 w-4 text-accent" />;
}

function noteStyle(kind: ReportNote["kind"]): { icon: ReactNode; className: string } {
  switch (kind) {
    case "warn":
      return { icon: <TriangleAlert className="h-3.5 w-3.5 text-warn" />, className: "text-warn" };
    case "error":
      return { icon: <CircleAlert className="h-3.5 w-3.5 text-danger" />, className: "text-danger" };
    case "success":
      return { icon: <CircleCheck className="h-3.5 w-3.5 text-jade" />, className: "text-jade" };
    default:
      return { icon: <Info className="h-3.5 w-3.5 text-muted" />, className: "text-muted" };
  }
}

export function JobCard({ job, compact = false }: { job: Job; compact?: boolean }) {
  const [zipping, setZipping] = useState(false);
  const removeJob = useJobsStore((s) => s.removeJob);
  const openJobsDrawer = useUiStore((s) => s.setJobsOpen);

  const active = job.status === "running" || job.status === "queued";
  const duration =
    job.startedAt && job.finishedAt ? formatDuration(job.finishedAt - job.startedAt) : undefined;
  const report = job.report;
  const tables = (report?.data?.tables as ExtractedTable[] | undefined) || [];
  const previews = job.outputs.filter((o) => o.previewUrl);
  const plainOutputs = job.outputs.filter((o) => !o.previewUrl);
  const shownPreviews = previews.slice(0, compact ? 4 : 12);
  const singlePlainOutput = previews.length === 0 && plainOutputs.length === 1;

  const handleZip = async () => {
    if (zipping) return;
    setZipping(true);
    try {
      await downloadJobAll(job);
    } finally {
      setZipping(false);
    }
  };

  return (
    <article
      className={cn(
        "card overflow-hidden animate-fade-up",
        job.status === "error" && "border-danger/30",
      )}
    >
      <div className="flex items-start gap-3 px-4 py-3.5">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line bg-paper2">
          <StatusIcon job={job} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="truncate text-[0.86rem] font-semibold text-ink max-w-full">{job.title}</h3>
            {job.fromHistory ? <span className="chip !h-5 !text-[0.64rem]">历史</span> : null}
            {job.status === "done" && job.outputs.length > 0 ? (
              <span className="chip chip-jade !h-5 !text-[0.64rem]">完成</span>
            ) : null}
            {job.status === "error" ? (
              <span className="chip !h-5 !text-[0.64rem] !text-danger !border-danger/30 !bg-danger/5">失败</span>
            ) : null}
            {job.status === "cancelled" ? <span className="chip !h-5 !text-[0.64rem]">已取消</span> : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.7rem] text-muted">
            <span>{formatDate(job.createdAt)}</span>
            {duration ? <span>耗时 {duration}</span> : null}
            <span>{job.inputNames.length > 1 ? `${job.inputNames.length} 个文件 · ` : ""}{formatBytes(job.inputSize)}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {active ? (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => cancelJob(job.id)}
              title="取消任务"
            >
              <Square className="h-3 w-3" />
              取消
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-icon btn-sm btn-ghost"
              onClick={() => void removeJob(job.id)}
              title="删除任务"
              aria-label="删除任务"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {active ? (
        <div className="px-4 pb-4">
          <div
            className="relative h-1.5 overflow-hidden rounded-full bg-paper2"
            role="progressbar"
            aria-label="任务进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(job.progress * 100)}
          >
            <div
              className={cn("h-full rounded-full bg-accent transition-[width] duration-300", job.status === "running" && "stripe-progress")}
              style={{ width: `${Math.max(4, Math.round(job.progress * 100))}%` }}
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[0.7rem] text-muted">
            <span>{job.stage || "处理中"}</span>
            <span className="font-mono tabular-nums">{formatPercent(job.progress)}</span>
          </div>
        </div>
      ) : null}

      {job.status === "error" ? (
        <div className="mx-4 mb-4 rounded-lg border border-danger/25 bg-dangersoft px-3.5 py-2.5">
          <div className="text-[0.82rem] font-medium text-danger">{job.error || "处理失败"}</div>
          {job.errorDetail ? (
            <details className="mt-1.5 text-[0.7rem] text-muted">
              <summary className="cursor-pointer select-none hover:text-ink">技术细节</summary>
              <pre className="mt-1.5 max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-[0.65rem] leading-relaxed">
                {job.errorDetail}
              </pre>
            </details>
          ) : null}
        </div>
      ) : null}

      {job.status === "done" && report ? (
        <div className="border-t border-line px-4 py-3.5 space-y-3">
          {report.summary ? (
            <p className="text-[0.82rem] leading-relaxed text-ink2">{report.summary}</p>
          ) : null}
          {report.stats && report.stats.length > 0 ? (
            <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3">
              {report.stats.map((stat, i) => (
                <div key={i} className="min-w-0">
                  <div className="text-[0.66rem] uppercase tracking-wider text-faint">{stat.label}</div>
                  <div className="truncate text-[0.79rem] font-medium text-ink tabular-nums" title={stat.value}>
                    {stat.value}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          {report.notes && report.notes.length > 0 ? (
            <ul className="space-y-1.5">
              {report.notes.map((note, i) => {
                const style = noteStyle(note.kind);
                return (
                  <li key={i} className="flex items-start gap-1.5 text-[0.74rem] leading-relaxed">
                    <span className="mt-0.5 shrink-0">{style.icon}</span>
                    <span className={style.className}>{note.text}</span>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {tables.length > 0 ? (
            <details className="group" open={!compact}>
              <summary className="cursor-pointer select-none text-[0.72rem] text-muted hover:text-ink">
                查看识别出的表格结构（{tables.length} 个）
              </summary>
              <div className="mt-2 space-y-2">
                {tables.map((table, i) => (
                  <div key={i}>
                    <div className="mb-1 text-[0.68rem] text-faint">
                      第 {table.page + 1} 页 · {table.rows.length} 行 × {table.columns} 列
                    </div>
                    <TablePreview table={table} />
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}

      {job.status === "done" && job.outputs.length > 0 ? (
        <div className="border-t border-line bg-paper2/60 px-4 py-3.5">
          {previews.length > 0 ? (
            <div className="mb-3">
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                {shownPreviews.map((output) => (
                  <div key={output.name} className="group relative overflow-hidden rounded-lg border border-line bg-panel">
                    <button
                      type="button"
                      className="block w-full"
                      onClick={() => downloadOutput(output)}
                      title={`下载 ${output.name}`}
                    >
                      <div className="checker flex aspect-[3/4] items-center justify-center overflow-hidden">
                        {output.previewUrl ? (
                          <img
                            src={output.previewUrl}
                            alt={output.name}
                            loading="lazy"
                            className="h-full w-full object-contain"
                          />
                        ) : null}
                      </div>
                      <div className="px-1.5 py-1 text-left">
                        <div className="truncate text-[0.62rem] text-ink2">{output.name}</div>
                        <div className="text-[0.6rem] text-faint font-mono">{formatBytes(output.size)}</div>
                      </div>
                    </button>
                    <span className="absolute right-1 top-1 rounded-md bg-ink/70 p-1 text-paper opacity-0 transition-opacity group-hover:opacity-100">
                      <Download className="h-3 w-3" />
                    </span>
                  </div>
                ))}
              </div>
              {previews.length > shownPreviews.length ? (
                <div className="mt-1.5 text-[0.68rem] text-muted">
                  另有 {previews.length - shownPreviews.length} 张图片，请打包下载或打开任务面板查看。
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-1.5">
            {(plainOutputs.length > 1 ? plainOutputs : plainOutputs.length === 1 ? plainOutputs : []).map((output) => (
              <div
                key={output.name}
                className="flex items-center gap-2.5 rounded-lg border border-line bg-panel px-3 py-2"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-paper2 border border-line">
                  {outputIcon(output)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[0.78rem] font-medium text-ink">{output.name}</div>
                  <div className="text-[0.66rem] text-muted font-mono tabular-nums">
                    {formatBytes(output.size)}
                    {output.pages ? ` · ${output.pages} 页` : ""}
                    {output.note ? ` · ${output.note}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => downloadOutput(output)}
                >
                  <Download className="h-3.5 w-3.5" />
                  {singlePlainOutput ? "下载结果" : "下载"}
                </button>
              </div>
            ))}
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[0.68rem] text-muted">
              输出 {job.outputs.length} 个文件 · 共 {formatBytes(job.outputs.reduce((s, o) => s + o.size, 0))}
            </div>
            <div className="flex items-center gap-2">
              {job.outputs.length > 1 ? (
                <button type="button" className="btn btn-sm btn-primary" onClick={() => void handleZip()} disabled={zipping}>
                  {zipping ? <Spinner className="h-3.5 w-3.5" /> : <FileArchive className="h-3.5 w-3.5" />}
                  {zipping ? "打包中…" : `下载全部（ZIP）`}
                </button>
              ) : !singlePlainOutput ? (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => downloadOutput(job.outputs[0])}
                >
                  <Download className="h-3.5 w-3.5" />
                  下载结果
                </button>
              ) : null}
              {!compact ? (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => openJobsDrawer(true)}
                >
                  任务面板
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </article>
  );
}
