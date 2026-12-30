import type { ToolId } from "../lib/types";
import { useJobsStore } from "../store/jobs";
import { JobCard } from "./JobCard";

export function JobResults({ toolId, limit = 6 }: { toolId: ToolId; limit?: number }) {
  const jobs = useJobsStore((s) => s.jobs);
  const filtered = jobs.filter((job) => job.toolId === toolId);
  if (filtered.length === 0) return null;
  const shown = filtered.slice(0, limit);
  return (
    <section className="space-y-3" aria-label="处理结果">
      {shown.map((job) => (
        <JobCard key={job.id} job={job} />
      ))}
      {filtered.length > shown.length ? (
        <div className="text-center text-[0.72rem] text-muted">
          还有 {filtered.length - shown.length} 条更早的记录
        </div>
      ) : null}
    </section>
  );
}
