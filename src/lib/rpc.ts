/**
 * Small typed RPC layer for Web Workers.
 * - one call in flight per worker (serialized queue)
 * - progress messages, cooperative cancellation + hard terminate on abort
 * - automatic transfer of ArrayBuffers found in results
 */

export interface OpContext {
  progress: (value: number, stage?: string) => void;
  /** Yield to the event loop, check cancellation, and optionally report progress. */
  tick: (value?: number, stage?: string) => Promise<void>;
  isCancelled: () => boolean;
}

export type WorkerHandler = (payload: any, ctx: OpContext) => Promise<any> | any;

interface CallMessage {
  type: "call";
  id: number;
  op: string;
  payload: any;
}
interface CancelMessage {
  type: "cancel";
  id: number;
}

interface WorkerSink {
  postMessage(message: any, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
}

export class CancelledError extends Error {
  constructor(message = "操作已取消") {
    super(message);
    this.name = "AbortError";
  }
}

export class AppError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "AppError";
    this.code = code;
  }
}

function collectTransferables(value: unknown, found = new Set<ArrayBuffer>()): Transferable[] {
  if (!value || typeof value !== "object") return [];
  if (value instanceof ArrayBuffer) {
    found.add(value);
  } else if (ArrayBuffer.isView(value)) {
    found.add(value.buffer as ArrayBuffer);
  } else if (Array.isArray(value)) {
    for (const item of value) collectTransferables(item, found);
  } else if (value instanceof Blob) {
    // Blobs are cloned cheaply by the structured clone algorithm.
  } else {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      collectTransferables((value as Record<string, unknown>)[key], found);
    }
  }
  return [...found];
}

/** Register handlers inside a dedicated worker. */
export function serveWorker(handlers: Record<string, WorkerHandler>): void {
  const sink = globalThis as unknown as WorkerSink;
  const cancelled = new Set<number>();

  sink.addEventListener("message", (event: MessageEvent) => {
    const msg = event.data as CallMessage | CancelMessage;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "cancel") {
      cancelled.add(msg.id);
      return;
    }
    if (msg.type !== "call") return;

    const { id, op, payload } = msg;
    const handler = handlers[op];
    const progress = (value: number, stage?: string) => {
      sink.postMessage({ type: "progress", id, value, stage });
    };
    const ctx: OpContext = {
      progress,
      isCancelled: () => cancelled.has(id),
      tick: async (value?: number, stage?: string) => {
        if (value !== undefined) progress(value, stage);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (cancelled.has(id)) throw new CancelledError();
      },
    };

    void (async () => {
      try {
        if (!handler) throw new AppError(`未知操作：${op}`, "UNKNOWN_OP");
        const result = await handler(payload, ctx);
        if (cancelled.has(id)) throw new CancelledError();
        const transfer = collectTransferables(result);
        sink.postMessage({ type: "result", id, value: result }, transfer);
      } catch (error) {
        const err = error as Error & { code?: string };
        sink.postMessage({
          type: "error",
          id,
          name: err?.name || "Error",
          message: err?.message || String(error),
          code: err?.code,
          stack: err?.stack,
          cancelled: err?.name === "AbortError" || cancelled.has(id),
        });
      } finally {
        cancelled.delete(id);
      }
    })();
  });
}

interface QueuedTask {
  id: number;
  op: string;
  payload: any;
  transfer?: Transferable[];
  signal?: AbortSignal;
  onProgress?: (value: number, stage?: string) => void;
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  starting?: boolean;
}

export interface CallOptions {
  signal?: AbortSignal;
  onProgress?: (value: number, stage?: string) => void;
  /** Transfer ArrayBuffers found in the payload to the worker (detaches them on this side). */
  transfer?: boolean;
}

export class WorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private queue: QueuedTask[] = [];
  private current: QueuedTask | null = null;
  private dead = false;

  constructor(
    private readonly createWorker: () => Worker,
    private readonly name = "worker",
  ) {}

  private ensureWorker(): Worker {
    if (this.dead) throw new CancelledError("worker closed");
    if (!this.worker) {
      const worker = this.createWorker();
      this.worker = worker;
      worker.addEventListener("message", (event: MessageEvent) => this.handleMessage(event));
      worker.addEventListener("error", (event) => {
        const error = new Error((event as ErrorEvent).message || `${this.name} crashed`);
        this.handleFatal(error);
      });
      worker.addEventListener("messageerror", () => {
        this.handleFatal(new Error(`${this.name} message error`));
      });
    }
    return this.worker;
  }

  private handleMessage(event: MessageEvent): void {
    const msg = event.data;
    const task = this.current;
    if (!task || !msg || msg.id !== task.id) return;
    if (msg.type === "progress") {
      task.onProgress?.(msg.value ?? 0, msg.stage);
      return;
    }
    if (msg.type === "result") {
      this.finishTask();
      task.resolve(msg.value);
      return;
    }
    if (msg.type === "error") {
      this.finishTask();
      const error = msg.cancelled
        ? new CancelledError(msg.message)
        : new AppError(msg.message || "处理失败", msg.code);
      error.name = msg.name || error.name;
      task.reject(error);
    }
  }

  private finishTask(): void {
    if (!this.current) return;
    this.current.signal?.removeEventListener("abort", this.onAbort);
    this.current = null;
    queueMicrotask(() => this.pump());
  }

  private handleFatal(error: Error): void {
    const worker = this.worker;
    this.worker = null;
    worker?.terminate();
    const task = this.current;
    this.current = null;
    if (task) {
      task.signal?.removeEventListener("abort", this.onAbort);
      task.reject(error);
    }
    this.pump();
  }

  private onAbort = (): void => {
    const task = this.current;
    if (!task) return;
    const worker = this.worker;
    this.worker = null;
    task.signal?.removeEventListener("abort", this.onAbort);
    this.current = null;
    try {
      worker?.postMessage({ type: "cancel", id: task.id });
    } catch {
      // ignore
    }
    worker?.terminate();
    task.reject(new CancelledError());
    this.pump();
  };

  private pump(): void {
    if (this.current) return;
    while (this.queue.length > 0) {
      const task = this.queue.shift()!;
      if (task.signal?.aborted) {
        task.reject(new CancelledError());
        continue;
      }
      this.current = task;
      try {
        const worker = this.ensureWorker();
        task.signal?.addEventListener("abort", this.onAbort, { once: true });
        const message = { type: "call", id: task.id, op: task.op, payload: task.payload };
        if (task.transfer && task.transfer.length > 0) {
          worker.postMessage(message, task.transfer);
        } else {
          worker.postMessage(message);
        }
        return;
      } catch (error) {
        this.current = null;
        task.reject(error as Error);
      }
    }
  }

  call<T = unknown>(op: string, payload: unknown, options: CallOptions = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new CancelledError());
        return;
      }
      const task: QueuedTask = {
        id: this.nextId++,
        op,
        payload,
        transfer: options.transfer ? collectTransferables(payload) : undefined,
        signal: options.signal,
        onProgress: options.onProgress,
        resolve,
        reject,
      };
      if (task.signal) {
        const onAbortQueued = () => {
          const idx = this.queue.indexOf(task);
          if (idx >= 0) {
            this.queue.splice(idx, 1);
            task.signal?.removeEventListener("abort", onAbortQueued);
            reject(new CancelledError());
          }
        };
        task.signal.addEventListener("abort", onAbortQueued, { once: true });
        task.resolve = (value) => {
          task.signal?.removeEventListener("abort", onAbortQueued);
          resolve(value);
        };
        task.reject = (error) => {
          task.signal?.removeEventListener("abort", onAbortQueued);
          reject(error);
        };
      }
      this.queue.push(task);
      this.pump();
    });
  }

  terminate(): void {
    this.dead = true;
    const worker = this.worker;
    this.worker = null;
    worker?.terminate();
    const current = this.current;
    this.current = null;
    current?.reject(new CancelledError());
    for (const task of this.queue) task.reject(new CancelledError());
    this.queue = [];
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    ((error as Error).name === "AbortError" || (error as Error).message === "操作已取消")
  );
}
