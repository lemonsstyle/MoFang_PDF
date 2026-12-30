import { create } from "zustand";
import { deleteHistoryJob, clearHistory, loadHistoryJobs, saveHistoryJob } from "../lib/idb";
import { isAbortError } from "../lib/rpc";
import type { Job, JobContext, ToolId, ToolRunInput, ToolRunResult } from "../lib/types";
import { toast } from "./toasts";

export type ToolRunFn = (input: ToolRunInput) => Promise<ToolRunResult>;

interface SubmitOptions {
  toolId: ToolId;
  toolName: string;
  files: File[];
  config: Record<string, unknown>;
  multiFile?: boolean;
  title?: string;
  run: ToolRunFn;
}

interface JobsState {
  jobs: Job[];
  historyLoaded: boolean;
  addJob: (job: Job) => void;
  updateJob: (id: string, patch: Partial<Job>) => void;
  removeJobLocal: (id: string) => void;
  loadHistory: () => Promise<void>;
  removeJob: (id: string) => Promise<void>;
  restoreJob: (job: Job) => void;
  clearHistory: () => Promise<void>;
  restoreJobs: (jobs: Job[]) => Promise<void>;
}

export const useJobsStore = create<JobsState>()((set, get) => ({
  jobs: [],
  historyLoaded: false,
  addJob: (job) => set((state) => ({ jobs: [job, ...state.jobs] })),
  updateJob: (id, patch) =>
    set((state) => ({
      jobs: state.jobs.map((job) => (job.id === id ? { ...job, ...patch } : job)),
    })),
  removeJobLocal: (id) => set((state) => ({ jobs: state.jobs.filter((job) => job.id !== id) })),
  loadHistory: async () => {
    if (get().historyLoaded) return;
    set({ historyLoaded: true });
    const stored = await loadHistoryJobs();
    if (stored.length === 0) return;
    set((state) => {
      const existing = new Set(state.jobs.map((j) => j.id));
      const merged = [...state.jobs, ...stored.filter((j) => !existing.has(j.id))];
      merged.sort((a, b) => b.createdAt - a.createdAt);
      return { jobs: merged };
    });
  },
  removeJob: async (id) => {
    const job = get().jobs.find((j) => j.id === id);
    if (job?.status === "running" || job?.status === "queued") cancelJob(id);
    set((state) => ({ jobs: state.jobs.filter((j) => j.id !== id) }));
    await deleteHistoryJob(id);
    if (job) {
      toast({
        kind: "info",
        title: "已删除任务记录",
        message: job.title,
        action: {
          label: "撤销",
          onClick: () => {
            useJobsStore.getState().restoreJob(job);
          },
        },
      });
    }
  },
  restoreJob: (job) => {
    set((state) => {
      if (state.jobs.some((j) => j.id === job.id)) return state;
      const merged = [...state.jobs, job].sort((a, b) => b.createdAt - a.createdAt);
      return { jobs: merged };
    });
    if (job.status === "done" && job.outputs.length > 0) void saveHistoryJob(job);
  },
  clearHistory: async () => {
    const removed = get().jobs.filter((job) => job.fromHistory);
    await clearHistory();
    set((state) => ({ jobs: state.jobs.filter((job) => !job.fromHistory) }));
    if (removed.length > 0) {
      toast({
        kind: "info",
        title: `已清空 ${removed.length} 条历史记录`,
        action: {
          label: "撤销",
          onClick: () => {
            void useJobsStore.getState().restoreJobs(removed);
          },
        },
      });
    }
  },
  restoreJobs: async (jobs) => {
    for (const job of jobs) {
      useJobsStore.getState().restoreJob(job);
    }
  },
}));

interface PendingRun {
  jobId: string;
  files: File[];
  config: Record<string, unknown>;
  run: ToolRunFn;
  controller: AbortController;
}

const pendingRuns = new Map<string, PendingRun>();
const queue: string[] = [];
let activeCount = 0;
const MAX_ACTIVE = 2;

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `job-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function makeJob(opts: { toolId: ToolId; title: string; files: File[] }): Job {
  return {
    id: newId(),
    toolId: opts.toolId,
    title: opts.title,
    inputNames: opts.files.map((f) => f.name),
    inputSize: opts.files.reduce((sum, f) => sum + f.size, 0),
    status: "queued",
    progress: 0,
    stage: "排队中",
    createdAt: Date.now(),
    outputs: [],
  };
}

export function submitTool(opts: SubmitOptions): string[] {
  if (opts.files.length === 0) {
    toast({ kind: "info", title: "请先添加文件" });
    return [];
  }
  const groups: File[][] = opts.multiFile ? [opts.files] : opts.files.map((file) => [file]);
  const ids: string[] = [];
  for (const files of groups) {
    const title =
      opts.multiFile || files.length > 1
        ? opts.title || `${opts.toolName} · ${files.length} 个文件`
        : files[0].name;
    const job = makeJob({ toolId: opts.toolId, title, files });
    useJobsStore.getState().addJob(job);
    const controller = new AbortController();
    pendingRuns.set(job.id, {
      jobId: job.id,
      files,
      config: opts.config,
      run: opts.run,
      controller,
    });
    queue.push(job.id);
    ids.push(job.id);
  }
  pump();
  return ids;
}

function pump(): void {
  while (activeCount < MAX_ACTIVE && queue.length > 0) {
    const id = queue.shift()!;
    const entry = pendingRuns.get(id);
    if (!entry) continue;
    if (entry.controller.signal.aborted) {
      useJobsStore.getState().updateJob(id, { status: "cancelled", stage: "已取消", finishedAt: Date.now() });
      pendingRuns.delete(id);
      continue;
    }
    void runJob(entry);
  }
}

async function runJob(entry: PendingRun): Promise<void> {
  activeCount += 1;
  const store = useJobsStore.getState();
  const startedAt = Date.now();
  store.updateJob(entry.jobId, { status: "running", startedAt, stage: "准备中…", progress: 0 });

  let lastProgress = 0;
  const ctx: JobContext = {
    signal: entry.controller.signal,
    progress: (value, stage) => {
      const progress = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
      if (Math.abs(progress - lastProgress) < 0.004 && !stage) return;
      lastProgress = progress;
      useJobsStore.getState().updateJob(entry.jobId, {
        progress,
        ...(stage ? { stage } : {}),
      });
    },
  };

  try {
    const result = await entry.run({ files: entry.files, config: entry.config, ctx });
    if (entry.controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
    const finishedAt = Date.now();
    useJobsStore.getState().updateJob(entry.jobId, {
      status: "done",
      progress: 1,
      stage: "已完成",
      finishedAt,
      outputs: result.outputs,
      report: result.report,
      ...(result.title ? { title: result.title } : {}),
    });
    const job = useJobsStore.getState().jobs.find((j) => j.id === entry.jobId);
    if (job) {
      void saveHistoryJob({ ...job, finishedAt });
      const first = result.outputs[0];
      const summary = result.report?.summary;
      const title = summary ? (summary.length > 58 ? `${summary.slice(0, 58)}…` : summary) : "处理完成";
      toast({
        kind: "success",
        title,
        message: first ? `${first.name}${result.outputs.length > 1 ? ` 等 ${result.outputs.length} 个文件` : ""}` : undefined,
      });
    }
  } catch (error) {
    const finishedAt = Date.now();
    if (isAbortError(error) || entry.controller.signal.aborted) {
      useJobsStore.getState().updateJob(entry.jobId, {
        status: "cancelled",
        stage: "已取消",
        finishedAt,
      });
    } else {
      const err = error as Error;
      useJobsStore.getState().updateJob(entry.jobId, {
        status: "error",
        stage: "处理失败",
        finishedAt,
        error: err?.message || "处理过程中发生未知错误",
        errorDetail: err?.stack,
      });
      const job = useJobsStore.getState().jobs.find((j) => j.id === entry.jobId);
      toast({
        kind: "error",
        title: "处理失败",
        message: `${job?.inputNames[0] || "文件"}：${err?.message || "未知错误"}`,
      });
    }
  } finally {
    pendingRuns.delete(entry.jobId);
    activeCount -= 1;
    pump();
  }
}

export function cancelJob(jobId: string): void {
  const idx = queue.indexOf(jobId);
  if (idx >= 0) {
    queue.splice(idx, 1);
    pendingRuns.delete(jobId);
    useJobsStore.getState().updateJob(jobId, { status: "cancelled", stage: "已取消", finishedAt: Date.now() });
    return;
  }
  const entry = pendingRuns.get(jobId);
  if (entry) entry.controller.abort();
}
