import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, FileText, X } from "lucide-react";
import { formatBytes } from "../lib/format";
import { acceptsFile, isImageFile, quickToolsFor } from "../lib/fileKinds";
import { usePendingStore } from "../store/pending";
import { toast } from "../store/toasts";
import { CATEGORIES } from "../tools/categories";
import { TOOL_BY_ID, TOOLS, type ToolDef } from "../tools/registry";
import { Dropzone } from "../components/Dropzone";
import { cn } from "../components/ui";

function ToolRow({ tool }: { tool: ToolDef }) {
  const navigate = useNavigate();
  const Icon = tool.icon;
  return (
    <button
      type="button"
      onClick={() => navigate(`/tool/${tool.id}`)}
      className="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[0.86rem] text-ink2 transition-colors hover:bg-panel hover:text-ink"
    >
      <Icon className="h-[16px] w-[16px] shrink-0 text-muted transition-colors group-hover:text-accent" />
      <span className="truncate">{tool.name}</span>
    </button>
  );
}

export default function HomePage() {
  const navigate = useNavigate();
  const [dropped, setDropped] = useState<File[]>([]);
  const quickIds = useMemo(() => quickToolsFor(dropped), [dropped]);

  const handleInboxFiles = (files: File[]) => {
    setDropped((prev) => {
      const next = [...prev];
      const seen = new Set(prev.map((f) => `${f.name}:${f.size}:${f.lastModified}`));
      for (const file of files) {
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        if (!seen.has(key)) {
          seen.add(key);
          next.push(file);
        }
      }
      return next.slice(0, 24);
    });
  };

  const openQuickTool = (id: string) => {
    if (dropped.length === 0) return;
    const tool = TOOL_BY_ID[id as keyof typeof TOOL_BY_ID];
    if (!tool) return;
    const accepted = dropped.filter((file) => acceptsFile(file, tool.accept));
    if (accepted.length === 0) {
      toast({ kind: "info", title: `「${tool.name}」需要${tool.accept === "pdf" ? " PDF 文件" : "图片文件"}` });
      return;
    }
    usePendingStore.getState().setFiles(accepted);
    setDropped([]);
    navigate(`/tool/${tool.id}`);
  };

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[1280px] flex-col px-5 py-6 sm:px-8 lg:h-full lg:min-h-0 lg:px-10 lg:py-8">
      <div>
        <h1 className="text-[1.5rem] font-semibold tracking-tight text-ink">工作台</h1>
        <p className="mt-1 text-[0.82rem] text-muted">选择文件开始，或直接使用下方工具。文件只在本机处理。</p>
      </div>

      <section aria-label="文件入口" className="mt-6 lg:mt-8">
        {dropped.length === 0 ? (
          <Dropzone
            kind="pdf-images"
            multiple
            inputId="hero-file-input"
            onFiles={handleInboxFiles}
            title="拖入 PDF 或图片"
            hint="也可以点击选择文件 · 支持多选"
            className="!rounded-xl !py-8 sm:!py-10"
          />
        ) : (
          <div className="panel p-4 sm:p-5">
            <div className="flex items-start gap-4">
              <div className="min-h-0 min-w-0 flex-1 space-y-1 overflow-y-auto" style={{ maxHeight: 96 }}>
                {dropped.map((file, i) => (
                  <div key={`${file.name}-${i}`} className="flex items-center gap-2 text-[0.8rem]">
                    <FileText className={cn("h-3.5 w-3.5 shrink-0", isImageFile(file) ? "text-accent" : "text-muted")} />
                    <span className="min-w-0 flex-1 truncate text-ink2">{file.name}</span>
                    <span className="shrink-0 font-mono text-[0.68rem] tabular-nums text-faint">{formatBytes(file.size)}</span>
                    <button
                      type="button"
                      className="rounded p-0.5 text-faint transition-colors hover:text-danger"
                      onClick={() => setDropped((prev) => prev.filter((_, idx) => idx !== i))}
                      aria-label={`移除 ${file.name}`}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="btn btn-sm btn-ghost shrink-0"
                onClick={() => setDropped([])}
              >
                清空
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
              <span className="mr-1 text-[0.74rem] text-muted">接下来</span>
              {quickIds.map((id) => {
                const tool = TOOL_BY_ID[id as keyof typeof TOOL_BY_ID];
                if (!tool) return null;
                const Icon = tool.icon;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => openQuickTool(id)}
                    className="btn btn-sm btn-quiet text-ink2"
                  >
                    <Icon className="h-3.5 w-3.5 text-accent" />
                    {tool.name}
                    <ArrowRight className="h-3 w-3 text-faint" />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      <section aria-label="全部工具" className="mt-8 grid grid-cols-1 gap-x-10 gap-y-7 sm:grid-cols-2 lg:mt-10 lg:grid-cols-4">
        {CATEGORIES.map((category) => {
          const tools = TOOLS.filter((tool) => tool.category === category.id);
          return (
            <div key={category.id}>
              <h2 className="px-2.5 pb-2 text-[0.72rem] font-medium text-faint">{category.label}</h2>
              <div className="space-y-1">
                {tools.map((tool) => (
                  <ToolRow key={tool.id} tool={tool} />
                ))}
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
