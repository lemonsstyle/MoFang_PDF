import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, FileText, X } from "lucide-react";
import { formatBytes } from "../lib/format";
import { acceptsFile, isImageFile, isPdfFile, quickToolsFor } from "../lib/fileKinds";
import { usePendingStore } from "../store/pending";
import { toast } from "../store/toasts";
import { CATEGORIES } from "../tools/categories";
import { TOOL_BY_ID, TOOLS, type ToolDef } from "../tools/registry";
import type { ToolCategory } from "../lib/types";
import { Dropzone } from "../components/Dropzone";
import { PageThumb, SessionPageImage, usePdfSession } from "../components/PdfPreview";
import { cn } from "../components/ui";

const CATEGORY_COLORS: Record<ToolCategory, string> = {
  organize: "#3d7be8",
  convert: "#8b63d8",
  enhance: "#c98a24",
  edit: "#d65e44",
};

const POPULAR_TOOLS = new Set(["edit-text", "ocr", "merge", "pdf-to-docx", "pdf-to-images", "compress"]);

const HERO_PILLS = [
  { label: "合并拆分与整理", color: "#3d7be8" },
  { label: "转 Word / 图片", color: "#8b63d8" },
  { label: "OCR 文字识别", color: "#c98a24" },
  { label: "直接改 PDF 字", color: "#d65e44" },
];

function HomePdfPreview({ file }: { file: File }) {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const { session, info, error: sessionError } = usePdfSession(bytes);

  useEffect(() => {
    let cancelled = false;
    setBytes(null);
    setReadError(null);
    setPageIndex(0);
    setExpanded(false);
    file.arrayBuffer()
      .then((buffer) => {
        if (!cancelled) setBytes(new Uint8Array(buffer));
      })
      .catch((error) => {
        if (!cancelled) setReadError(error instanceof Error ? error.message : "无法读取 PDF");
      });
    return () => {
      cancelled = true;
    };
  }, [file]);

  const size = info?.sizes[pageIndex] ?? info?.sizes[0];
  const width = size ? Math.round(Math.min(300, (220 * size.width) / size.height)) : 156;
  const error = readError || sessionError;
  const pageCount = info?.pageCount ?? 0;
  return (
    <div className="mx-auto flex w-full max-w-[380px] flex-col items-center" data-testid="home-pdf-preview">
      <div className="mb-1.5 text-center text-[0.68rem] font-medium text-muted">
        PDF 预览{pageCount > 0 ? ` · 第 ${pageIndex + 1} / ${pageCount} 页` : ""}
      </div>
      <div className="flex min-h-[224px] items-center justify-center rounded-lg border border-line bg-paper2 p-1 shadow-sm">
        {size ? (
          <SessionPageImage
            session={session}
            pageIndex={pageIndex}
            pageWidth={size.width}
            pageHeight={size.height}
            width={width}
            format="jpeg"
            quality={0.88}
            alt={pageIndex === 0 ? `${file.name} 首页预览` : `${file.name} 第 ${pageIndex + 1} 页预览`}
            className="rounded bg-white shadow-sm"
          />
        ) : (
          <span className={cn("px-2 text-center text-[0.7rem]", error ? "text-danger" : "animate-pulse text-faint")} role="status">
            {error ? "预览生成失败" : "正在生成预览…"}
          </span>
        )}
      </div>
      {pageCount > 1 ? (
        <button type="button" className="btn btn-sm btn-ghost mt-1.5" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}>
          {expanded ? "收起页面缩略图" : "展开页面缩略图"}
        </button>
      ) : null}
      {expanded && info ? (
        <div className="mt-2 flex max-h-48 flex-wrap justify-center gap-2 overflow-y-auto rounded-lg border border-line bg-paper2/60 p-2">
          {info.sizes.slice(0, 12).map((page, index) => (
            <PageThumb
              key={index}
              session={session}
              pageIndex={index}
              pageWidth={page.width}
              pageHeight={page.height}
              width={64}
              active={index === pageIndex}
              onClick={() => setPageIndex(index)}
            />
          ))}
          {pageCount > 12 ? <div className="w-full text-center text-[0.66rem] text-muted">仅显示前 12 页，共 {pageCount} 页</div> : null}
        </div>
      ) : null}
    </div>
  );
}

function ToolRow({ tool, color }: { tool: ToolDef; color: string }) {
  const navigate = useNavigate();
  const Icon = tool.icon;
  return (
    <button
      type="button"
      onClick={() => navigate(`/tool/${tool.id}`)}
      style={{ "--cat-color": color } as CSSProperties}
      className="home-tool-row group flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-ink transition-colors"
    >
      <span className="home-tool-icon flex h-7 w-7 shrink-0 items-center justify-center rounded-md">
        <Icon className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1 truncate text-[0.84rem] font-medium text-ink2 group-hover:text-ink">{tool.name}</span>
      {POPULAR_TOOLS.has(tool.id) ? (
        <span className="home-tool-badge shrink-0 rounded-full px-1.5 py-0.5 text-[0.6rem] font-medium leading-none">常用</span>
      ) : null}
    </button>
  );
}

export default function HomePage() {
  const navigate = useNavigate();
  const [dropped, setDropped] = useState<File[]>([]);
  const quickIds = useMemo(() => quickToolsFor(dropped), [dropped]);
  const previewPdf = dropped.find(isPdfFile);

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
    <div className="mx-auto flex min-h-full w-full max-w-[1360px] flex-col px-5 py-5 sm:px-8 lg:h-full lg:min-h-0 lg:px-8">
      <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-[1.45rem] font-semibold tracking-tight text-ink">工作台</h1>
        <p className="text-[0.78rem] text-muted">本地离线处理 · 文件不上传</p>
      </div>

      <section aria-label="文件入口" className="mt-4 flex min-h-[190px] flex-1 flex-col">
        {dropped.length === 0 ? (
          <Dropzone
            kind="pdf-images"
            multiple
            large
            inputId="hero-file-input"
            onFiles={handleInboxFiles}
            title="把 PDF 或图片拖到这里"
            hint="支持 PDF、JPG、PNG、WebP · 点击也可选择文件（可多选）"
            className="hero-dropzone w-full flex-1 !rounded-2xl"
          >
            <div className="flex flex-wrap items-center justify-center gap-2">
              {HERO_PILLS.map((p) => (
                <span
                  key={p.label}
                  className="hero-cap-pill"
                  style={{ "--pill-color": p.color } as CSSProperties}
                >
                  {p.label}
                </span>
              ))}
            </div>
          </Dropzone>
        ) : (
          <div className="panel flex flex-1 flex-col justify-between overflow-y-auto p-4">
            <div className="flex flex-1 flex-col items-center gap-3">
              {previewPdf ? (
                <HomePdfPreview key={`${previewPdf.name}:${previewPdf.size}:${previewPdf.lastModified}`} file={previewPdf} />
              ) : null}
              <div className="flex w-full max-w-3xl items-start justify-center gap-3">
                <div className="min-h-0 min-w-0 flex-1 space-y-1 overflow-y-auto" style={{ maxHeight: 72 }}>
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
                <button type="button" className="btn btn-sm btn-ghost shrink-0" onClick={() => setDropped([])}>
                  清空
                </button>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2 border-t border-line pt-3">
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
                    className={cn("btn btn-sm", id === "edit-text" ? "btn-primary" : "btn-quiet home-quick-tool")}
                    style={{ "--cat-color": CATEGORY_COLORS[tool.category] } as CSSProperties}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {id === "edit-text" ? "编辑 PDF" : tool.name}
                    <ArrowRight className="h-3 w-3 opacity-60" />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      <section aria-label="全部工具" className="mt-4 grid shrink-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {CATEGORIES.map((category) => {
          const tools = TOOLS.filter((tool) => tool.category === category.id);
          const color = CATEGORY_COLORS[category.id];
          return (
            <div
              key={category.id}
              style={{ "--cat-color": color } as CSSProperties}
              className="home-cat-card rounded-xl border border-line bg-panel p-2.5"
            >
              <div className="flex items-center justify-between px-1.5 pb-1.5">
                <div className="flex items-center gap-1.5">
                  <span className="home-cat-dot h-2 w-2 rounded-full" />
                  <h2 className="home-cat-title text-[0.84rem] font-semibold">{category.label}</h2>
                </div>
                <span className="text-[0.68rem] text-muted">{category.description}</span>
              </div>
              <div className="space-y-0.5">
                {tools.map((tool) => (
                  <ToolRow key={tool.id} tool={tool} color={color} />
                ))}
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
