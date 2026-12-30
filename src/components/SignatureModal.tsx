import { useEffect, useRef, useState } from "react";
import { Eraser, Lock, PenTool, Trash2, Upload, X } from "lucide-react";
import { deleteSignature, listSignatures, saveSignature, type StoredSignature } from "../lib/idb";
import { formatDate } from "../lib/format";
import { toast } from "../store/toasts";
import { Spinner, cn } from "./ui";

export interface SignatureAsset {
  bytes: ArrayBuffer;
  mime: string;
  dataUrl: string;
  width: number;
  height: number;
  name: string;
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function imageRatio(blob: Blob): Promise<{ width: number; height: number }> {
  try {
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return { width: 3, height: 1 };
  }
}

export function SignatureModal({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (asset: SignatureAsset) => void;
}) {
  const [tab, setTab] = useState<"draw" | "saved" | "upload">("draw");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const [hasInk, setHasInk] = useState(false);
  const [saveToLibrary, setSaveToLibrary] = useState(true);
  const [saved, setSaved] = useState<StoredSignature[]>([]);
  const [savedUrls, setSavedUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setTab("draw");
    setError(null);
    setBusy(false);
    setHasInk(false);
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
    void reloadSaved();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const reloadSaved = async () => {
    const items = await listSignatures();
    setSaved(items);
    const urls: Record<string, string> = {};
    for (const item of items) {
      try {
        urls[item.id] = await blobToDataUrl(item.blob);
      } catch {
        // ignore
      }
    }
    setSavedUrls(urls);
  };

  if (!open) return null;

  const pointerPos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const startDraw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const p = pointerPos(e);
    ctx.strokeStyle = "#141210";
    ctx.lineWidth = 3.4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x + 0.1, p.y + 0.1);
    ctx.stroke();
    drawingRef.current = true;
    setHasInk(true);
  };

  const moveDraw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    e.preventDefault();
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const p = pointerPos(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  };

  const endDraw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    drawingRef.current = false;
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const clearPad = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    setHasInk(false);
  };

  const finishDrawn = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !hasInk) return;
    setBusy(true);
    setError(null);
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("无法读取签名画布");
      const { width, height } = canvas;
      const image = ctx.getImageData(0, 0, width, height);
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      const data = image.data;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (data[(y * width + x) * 4 + 3] > 20) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX || maxY < minY) throw new Error("签名内容为空");
      const pad = 8;
      const sx = Math.max(0, minX - pad);
      const sy = Math.max(0, minY - pad);
      const sw = Math.min(width - sx, maxX - minX + 1 + pad * 2);
      const sh = Math.min(height - sy, maxY - minY + 1 + pad * 2);
      const cropped = document.createElement("canvas");
      cropped.width = sw;
      cropped.height = sh;
      cropped.getContext("2d")?.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
      const blob = await new Promise<Blob>((resolve, reject) => {
        cropped.toBlob((b) => (b ? resolve(b) : reject(new Error("无法生成签名图片"))), "image/png");
      });
      const bytes = await blob.arrayBuffer();
      const dataUrl = cropped.toDataURL("image/png");
      if (saveToLibrary) {
        const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `sig-${Date.now()}`;
        await saveSignature({
          id,
          name: `手写签名 ${formatDate(Date.now())}`,
          blob,
          width: sw,
          height: sh,
          createdAt: Date.now(),
        });
      }
      onPick({ bytes, mime: "image/png", dataUrl, width: sw, height: sh, name: "手写签名" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存签名失败");
    } finally {
      setBusy(false);
    }
  };

  const pickSaved = async (item: StoredSignature) => {
    setBusy(true);
    try {
      const bytes = await item.blob.arrayBuffer();
      const dataUrl = savedUrls[item.id] || (await blobToDataUrl(item.blob));
      onPick({ bytes, mime: item.blob.type || "image/png", dataUrl, width: item.width, height: item.height, name: item.name });
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取签名失败");
    } finally {
      setBusy(false);
    }
  };

  const removeSaved = async (item: StoredSignature) => {
    await deleteSignature(item.id);
    await reloadSaved();
    toast({
      kind: "info",
      title: "已删除签名",
      message: item.name,
      action: {
        label: "撤销",
        onClick: () => {
          void saveSignature(item).then(() => reloadSaved());
        },
      },
    });
  };

  const handleUpload = async (file: File | null) => {
    if (!file) return;
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      setError("请选择 PNG 或 JPG 图片");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setError("签名图片请控制在 8 MB 以内");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const bytes = await file.arrayBuffer();
      const dataUrl = await blobToDataUrl(file);
      const size = await imageRatio(file);
      onPick({ bytes, mime: file.type, dataUrl, width: size.width, height: size.height, name: file.name });
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取图片失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[65] flex items-center justify-center px-4">
      <div className="absolute inset-0 bg-[var(--c-overlay)] backdrop-blur-sm animate-fade-in" onClick={onClose} />
      <div
        className="animate-scale-in relative w-full max-w-[640px] overflow-hidden rounded-2xl border border-line bg-panel shadow-[0_30px_90px_-30px_rgba(0,0,0,0.65)]"
        role="dialog"
        aria-modal="true"
        aria-label="添加签名"
      >
        <div className="flex items-center gap-3 border-b border-line px-5 py-4">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/10 text-accent">
            <PenTool className="h-4 w-4" />
          </span>
          <div className="flex-1">
            <h3 className="font-display text-xl leading-none text-ink">添加签名</h3>
            <p className="mt-1.5 text-[0.68rem] text-muted">手写或选择签名后，点击页面上的位置放置</p>
          </div>
          <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={onClose} aria-label="关闭签名窗口">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-1 border-b border-line px-5 py-2.5">
          {(
            [
              { id: "draw", label: "手写签名", icon: PenTool },
              { id: "saved", label: `已保存（${saved.length}）`, icon: Lock },
              { id: "upload", label: "上传图片", icon: Upload },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setError(null);
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[0.76rem] transition",
                  tab === item.id ? "bg-paper2 font-medium text-ink" : "text-muted hover:text-ink",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="p-5">
          {error ? (
            <div className="mb-3 rounded-lg border border-danger/25 bg-dangersoft px-3 py-2 text-[0.76rem] text-danger">{error}</div>
          ) : null}

          {tab === "draw" ? (
            <div>
              <div className="relative overflow-hidden rounded-xl border border-line bg-paper">
                <div className="pointer-events-none absolute inset-x-6 bottom-12 border-b border-dashed border-line" />
                <canvas
                  ref={canvasRef}
                  width={640}
                  height={220}
                  className="block w-full touch-none cursor-crosshair"
                  style={{ aspectRatio: "640 / 220" }}
                  onPointerDown={startDraw}
                  onPointerMove={moveDraw}
                  onPointerUp={endDraw}
                  onPointerCancel={endDraw}
                />
                {!hasInk ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[0.78rem] text-faint">
                    在此处用鼠标或手指书写签名
                  </div>
                ) : null}
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-[0.74rem] text-muted">
                  <input
                    type="checkbox"
                    checked={saveToLibrary}
                    onChange={(e) => setSaveToLibrary(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--c-accent)]"
                  />
                  同时保存到本机签名库
                </label>
                <div className="flex items-center gap-2">
                  <button type="button" className="btn btn-sm btn-quiet" onClick={clearPad} disabled={!hasInk}>
                    <Eraser className="h-3.5 w-3.5" /> 清空
                  </button>
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => void finishDrawn()} disabled={!hasInk || busy}>
                    {busy ? <Spinner className="h-3.5 w-3.5" /> : <PenTool className="h-3.5 w-3.5" />}
                    使用此签名
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {tab === "saved" ? (
            <div>
              {saved.length === 0 ? (
                <div className="rounded-xl border border-dashed border-line px-4 py-12 text-center text-[0.8rem] text-muted">
                  还没有保存过签名。切到「手写签名」，勾选「保存到本机签名库」即可复用。
                </div>
              ) : (
                <div className="grid max-h-[300px] grid-cols-2 gap-2.5 overflow-y-auto">
                  {saved.map((item) => (
                    <div key={item.id} className="group relative overflow-hidden rounded-xl border border-line bg-paper">
                      <button type="button" className="block w-full p-3" onClick={() => void pickSaved(item)} title="点击使用此签名">
                        {savedUrls[item.id] ? (
                          <img src={savedUrls[item.id]} alt={item.name} className="mx-auto h-20 w-full object-contain" />
                        ) : (
                          <div className="flex h-20 items-center justify-center text-[0.7rem] text-faint">加载中…</div>
                        )}
                        <div className="mt-2 truncate text-center text-[0.68rem] text-muted">{item.name}</div>
                      </button>
                      <button
                        type="button"
                        className="absolute right-1.5 top-1.5 rounded-md border border-line bg-panel p-1 text-faint opacity-0 transition hover:text-danger group-hover:opacity-100"
                        onClick={() => void removeSaved(item)}
                        aria-label="删除已保存的签名"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {tab === "upload" ? (
            <div>
              <input
                ref={uploadRef}
                type="file"
                accept="image/png,image/jpeg"
                className="hidden"
                onChange={(e) => {
                  void handleUpload(e.target.files?.[0] || null);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => uploadRef.current?.click()}
                disabled={busy}
                className="flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-linestrong bg-paper px-4 py-10 text-[0.82rem] text-muted transition hover:border-accent hover:text-accent"
              >
                {busy ? <Spinner className="h-5 w-5" /> : <Upload className="h-5 w-5" />}
                选择签名图片（PNG / JPG，建议透明背景）
              </button>
              <p className="mt-3 text-center text-[0.7rem] text-muted">图片只在本机内存中用于盖印，不会上传。</p>
            </div>
          ) : null}
        </div>

        <div className="flex items-center gap-2 border-t border-line bg-paper2/60 px-5 py-3 text-[0.68rem] text-muted">
          <Lock className="h-3 w-3 text-jade" />
          签名库保存在本机 IndexedDB，可随时删除；关闭页面后不会同步到任何账号。
        </div>
      </div>
    </div>
  );
}
