import { ArrowRight, Lock, Sparkles } from "lucide-react";
import type { ToolId } from "../lib/types";
import { useJobsStore } from "../store/jobs";
import { useUiStore } from "../store/ui";
import { JobCard } from "./JobCard";

export function JobResults({ toolId, limit = 6 }: { toolId: ToolId; limit?: number }) {
  const jobs = useJobsStore((s) => s.jobs);
  const openJobs = useUiStore((s) => s.setJobsOpen);
  const filtered = jobs.filter((job) => job.toolId === toolId);
  if (filtered.length === 0) {
    return (
      <section className="card border-dashed bg-panel/60 p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-paper2 text-accent">
            <Sparkles className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="text-[0.84rem] font-medium text-ink">结果会出现在这里</div>
            <p className="mt-1 text-[0.74rem] leading-relaxed text-muted">
              添加文件并开始处理后，这里会显示输出文件、下载按钮与逐项处理报告。
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[0.68rem] text-muted">
              <span className="chip !h-6">① 添加文件</span>
              <span className="text-faint">→</span>
              <span className="chip !h-6">② 调整参数</span>
              <span className="text-faint">→</span>
              <span className="chip !h-6">③ 本机处理</span>
              <span className="text-faint">→</span>
              <span className="chip !h-6">④ 下载结果</span>
              <span className="ml-auto hidden items-center gap-1 sm:inline-flex">
                <Lock className="h-3 w-3 text-jade" /> 全程 0 字节上传
              </span>
            </div>
          </div>
        </div>
      </section>
    );
  }
  const shown = filtered.slice(0, limit);
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-[0.82rem] font-semibold tracking-wide text-ink">任务与结果</h2>
        <button
          type="button"
          className="inline-flex items-center gap-1 text-[0.72rem] text-muted hover:text-accent transition-colors"
          onClick={() => openJobs(true)}
        >
          全部任务 <ArrowRight className="h-3 w-3" />
        </button>
      </div>
      <div className="space-y-3">
        {shown.map((job) => (
          <JobCard key={job.id} job={job} />
        ))}
      </div>
      {filtered.length > shown.length ? (
        <div className="text-center text-[0.72rem] text-muted">
          还有 {filtered.length - shown.length} 条更早的任务，可在任务面板中查看。
        </div>
      ) : null}
    </section>
  );
}
