import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  ArrowUpRight,
  Cpu,
  FileText,
  ImageDown,
  Lock,
  ShieldCheck,
  Sparkles,
  WifiOff,
  X,
} from "lucide-react";
import { formatBytes } from "../lib/format";
import { isMacPlatform } from "../lib/platform";
import { acceptsFile, isImageFile, quickToolsFor, type FileKind } from "../lib/fileKinds";
import { useOfflineStore } from "../store/offline";
import { usePendingStore } from "../store/pending";
import { usePrivacyStore } from "../lib/privacy";
import { useUiStore } from "../store/ui";
import { CATEGORIES } from "../tools/categories";
import { TOOL_BY_ID, TOOLS, type ToolDef } from "../tools/registry";
import { Dropzone } from "../components/Dropzone";
import { cn } from "../components/ui";
import { toast } from "../store/toasts";

const TOOL_NOTES: Partial<Record<string, string>> = {
  "edit-text": "对象级重写",
  organize: "交互工作台",
  ocr: "中英双语",
  "pdf-to-docx": "OCR 桥接",
  compress: "三档压缩",
  "pdf-to-xlsx": "表格预览",
};

function ToolCard({ tool }: { tool: ToolDef }) {
  const navigate = useNavigate();
  const Icon = tool.icon;
  const note = TOOL_NOTES[tool.id];
  return (
    <button
      type="button"
      onClick={() => navigate(`/tool/${tool.id}`)}
      className="group card hover-lift relative flex flex-col items-start gap-3.5 p-4.5 text-left sm:p-5"
    >
      <div className="flex w-full items-start justify-between gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-[0.65rem] border border-line bg-paper2 text-ink2 transition-colors group-hover:border-accent/40 group-hover:bg-accent/10 group-hover:text-accent">
          <Icon className="h-[18px] w-[18px]" />
        </span>
        <ArrowUpRight className="h-4 w-4 text-faint transition-all group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-accent" />
      </div>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[0.92rem] font-semibold text-ink">{tool.name}</span>
          <span className="font-mono text-[0.58rem] tracking-[0.12em] text-faint">{tool.en}</span>
        </div>
        <p className="mt-1.5 text-[0.76rem] leading-relaxed text-muted">{tool.tagline}</p>
      </div>
      {note ? (
        <span className="chip !h-5 !px-2 !text-[0.62rem]">{note}</span>
      ) : null}
    </button>
  );
}

function ArchitectureDiagram() {
  return (
    <div className="rounded-2xl border border-line bg-panel p-4 shadow-[0_24px_60px_-40px_rgba(0,0,0,0.45)] sm:p-5">
      <div className="flex items-center justify-between border-b border-line pb-3">
        <span className="font-mono text-[0.62rem] tracking-[0.16em] text-faint">MOFANG ARCHITECTURE</span>
        <span className="chip chip-jade !h-5 !text-[0.6rem]">
          <Lock className="h-2.5 w-2.5" /> LOCAL ONLY
        </span>
      </div>

      <div className="mt-4 space-y-2.5">
        <div className="flex items-center gap-2.5 rounded-xl border border-line bg-paper px-3.5 py-2.5">
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-accent/10 text-accent">
            <FileText className="h-3.5 w-3.5" />
          </span>
          <div>
            <div className="text-[0.76rem] font-medium text-ink">你的本地 PDF</div>
            <div className="font-mono text-[0.6rem] text-faint">File API · 读入内存</div>
          </div>
          <span className="ml-auto font-mono text-[0.6rem] text-faint">①</span>
        </div>

        <div className="mx-auto flex h-4 w-px bg-line" />

        <div className="rounded-xl border border-line bg-paper px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-paper2 text-ink2">
              <Sparkles className="h-3.5 w-3.5" />
            </span>
            <div>
              <div className="text-[0.76rem] font-medium text-ink">浏览器前端 · React / TypeScript</div>
              <div className="font-mono text-[0.6rem] text-faint">界面、任务队列、交互工作室</div>
            </div>
            <span className="ml-auto font-mono text-[0.6rem] text-faint">②</span>
          </div>
        </div>

        <div className="mx-auto flex h-4 w-px bg-line" />

        <div className="rounded-xl border border-jade/30 bg-jadesoft/70 p-3">
          <div className="flex items-center gap-2 px-1 pb-2.5">
            <Cpu className="h-3.5 w-3.5 text-jade" />
            <span className="text-[0.76rem] font-semibold text-jade">Web Workers + WebAssembly</span>
            <span className="ml-auto font-mono text-[0.58rem] text-jade/80">本机 CPU</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {[
              ["PDFium WASM", "页面渲染与位图"],
              ["pdf-lib", "结构编辑与写入"],
              ["版面分析", "文本坐标与表格"],
              ["Tesseract.js", "本地 OCR 引擎"],
            ].map(([name, desc]) => (
              <div key={name} className="rounded-lg border border-jade/15 bg-panel px-2.5 py-2">
                <div className="text-[0.7rem] font-medium text-ink">{name}</div>
                <div className="mt-0.5 text-[0.6rem] text-muted">{desc}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="mx-auto flex h-4 w-px bg-line" />

        <div className="flex items-center gap-2.5 rounded-xl border border-line bg-paper px-3.5 py-2.5">
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-jade/10 text-jade">
            <ImageDown className="h-3.5 w-3.5" />
          </span>
          <div>
            <div className="text-[0.76rem] font-medium text-ink">本地导出</div>
            <div className="font-mono text-[0.6rem] text-faint">PDF · PNG · DOCX · XLSX · TXT</div>
          </div>
          <span className="ml-auto font-mono text-[0.6rem] text-faint">③</span>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-2 border-t border-line pt-3">
        <span className="text-[0.68rem] text-muted">服务器只分发静态文件，文档从不进入网络层。</span>
        <span className="font-mono text-[0.6rem] tracking-wider text-jade">UPLOAD = 0 B</span>
      </div>
    </div>
  );
}

export default function HomePage() {
  const navigate = useNavigate();
  const [dropped, setDropped] = useState<File[]>([]);
  const privacy = usePrivacyStore();
  const offline = useOfflineStore();
  const setPrivacyOpen = useUiStore((s) => s.setPrivacyOpen);
  const setCommandOpen = useUiStore((s) => s.setCommandOpen);

  const quickIds = useMemo(() => quickToolsFor(dropped), [dropped]);
  const clean = privacy.uploadedBytes === 0 && privacy.externalRequests === 0;
  const isMac = isMacPlatform();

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
      const pdfs = next.filter((f) => acceptsFile(f, "pdf"));
      const images = next.filter((f) => isImageFile(f));
      if (pdfs.length > 0 && images.length > 0) {
        toast({ kind: "info", title: "提示", message: "PDF 与图片会按各自类型进入对应工具，请先选择要使用的工具。" });
      }
      return next.slice(0, 12);
    });
  };

  const openQuickTool = (id: string) => {
    if (dropped.length === 0) return;
    const tool = TOOL_BY_ID[id as keyof typeof TOOL_BY_ID];
    if (!tool) return;
    const kind: FileKind = tool.accept;
    const accepted = dropped.filter((f) => acceptsFile(f, kind));
    if (accepted.length === 0) {
      toast({ kind: "info", title: "文件类型不匹配", message: `「${tool.name}」需要${tool.accept === "pdf" ? " PDF 文件" : "图片文件"}` });
      return;
    }
    usePendingStore.getState().setFiles(accepted);
    setDropped([]);
    navigate(`/tool/${tool.id}`);
  };

  return (
    <div className="relative overflow-hidden">
      {/* decorative background */}
      <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[620px]">
        <div className="absolute -right-40 top-10 h-[420px] w-[420px] rounded-full border border-line opacity-60" />
        <div className="absolute -right-16 top-36 h-[260px] w-[260px] rounded-full border border-line opacity-50" />
        <div className="absolute left-[8%] top-[460px] hidden h-px w-[84%] bg-line lg:block" />
        <div
          className="absolute inset-0 opacity-[0.35]"
          style={{
            backgroundImage:
              "radial-gradient(circle at 1px 1px, var(--c-line-strong) 0.8px, transparent 0)",
            backgroundSize: "26px 26px",
            maskImage: "linear-gradient(to bottom, black, transparent 78%)",
            WebkitMaskImage: "linear-gradient(to bottom, black, transparent 78%)",
          }}
        />
      </div>

      <div className="mx-auto w-full max-w-[1240px] px-5 pb-10 pt-10 sm:px-8 lg:px-12 lg:pt-16">
        {/* HERO */}
        <section className="grid items-center gap-12 lg:grid-cols-[1.12fr_0.88fr] lg:gap-14">
          <div className="animate-fade-up">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="eyebrow">MOFANG PDF · LOCAL WORKBENCH</span>
              <span className="h-px w-8 bg-line" />
              <span className="font-mono text-[0.64rem] tracking-wider text-muted">EST. 2026</span>
            </div>
            <h1 className="font-display mt-5 text-[2.7rem] leading-[1.08] tracking-[-0.03em] text-ink sm:text-[3.6rem] lg:text-[4.15rem]">
              把 PDF 的事，
              <br />
              <span className="relative inline-block">
                留在本机。
                <svg
                  viewBox="0 0 320 18"
                  preserveAspectRatio="none"
                  className="absolute -bottom-2 left-0 h-3 w-full text-accent/35"
                  aria-hidden
                >
                  <path d="M4 12 C 70 4, 170 4, 316 10" fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round" />
                </svg>
              </span>
            </h1>
            <p className="mt-7 max-w-[520px] text-[0.95rem] leading-[1.9] text-ink2">
              一个运行在浏览器里的 PDF 工作台。整理、转换、压缩、OCR、直接改字与签名——
              全部由本机 CPU 与 WebAssembly 完成。文件不上传，断网也能用。
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <button
                type="button"
                className="btn btn-primary btn-lg"
                onClick={() => document.getElementById("hero-file-input")?.click()}
              >
                <Sparkles className="h-4 w-4" />
                选择文件开始
              </button>
              <a href="#tools" className="btn btn-lg btn-quiet">
                浏览 15 个工具
                <ArrowRight className="h-4 w-4" />
              </a>
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                className="hidden items-center gap-1.5 px-2 text-[0.75rem] text-muted transition-colors hover:text-ink sm:inline-flex"
              >
                <span className="kbd">{isMac ? "⌘" : "Ctrl"}</span>
                <span className="kbd">K</span>
                快速搜索
              </button>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2.5 text-[0.74rem] text-muted">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-jade" /> 0 字节上传
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Cpu className="h-3.5 w-3.5 text-gold" /> 本机 WASM 引擎
              </span>
              <span className="inline-flex items-center gap-1.5">
                <WifiOff className="h-3.5 w-3.5 text-ink2" /> 断网可用
              </span>
            </div>
          </div>

          {/* Inbox card */}
          <div id="inbox" className="animate-fade-up relative [animation-delay:80ms]">
            <div className="absolute -right-5 -top-6 z-10 hidden rotate-[7deg] select-none rounded-lg border-2 border-accent/65 bg-paper/80 px-3 py-2 font-serif text-[0.82rem] font-semibold leading-tight tracking-[0.18em] text-accent/80 shadow-sm backdrop-blur sm:block">
              本机
              <br />
              处理
            </div>
            <div className="relative rounded-[1.35rem] border border-line bg-panel p-3 shadow-[0_34px_80px_-46px_rgba(0,0,0,0.55)] sm:p-4">
              <div className="flex items-center justify-between px-2 pb-3 pt-1">
                <span className="font-mono text-[0.6rem] tracking-[0.18em] text-faint">LOCAL INBOX · 文件收件箱</span>
                <span className="inline-flex items-center gap-1.5 text-[0.64rem] text-jade">
                  <span className="h-1.5 w-1.5 rounded-full bg-jade" /> 无网络接口
                </span>
              </div>
              {dropped.length === 0 ? (
                <Dropzone
                  kind="pdf-images"
                  multiple
                  inputId="hero-file-input"
                  onFiles={handleInboxFiles}
                  title="拖入 PDF 或图片"
                  hint="也可以点击这里选择文件 · 支持多选"
                  className="!rounded-2xl !border-linestrong/80 !bg-paper"
                >
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {["PDF", "PNG", "JPG", "WebP"].map((t) => (
                      <span key={t} className="rounded-md border border-line bg-panel px-2 py-0.5 font-mono text-[0.62rem] tracking-wider text-muted">
                        {t}
                      </span>
                    ))}
                  </div>
                </Dropzone>
              ) : (
                <div className="rounded-2xl border border-line bg-paper p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-[0.78rem] font-medium text-ink">
                      已选择 {dropped.length} 个文件
                    </span>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-[0.7rem] text-muted hover:text-danger"
                      onClick={() => setDropped([])}
                    >
                      <X className="h-3 w-3" /> 清空
                    </button>
                  </div>
                  <div className="mb-4 max-h-[132px] space-y-1.5 overflow-y-auto">
                    {dropped.map((file, i) => (
                      <div key={`${file.name}-${i}`} className="flex items-center gap-2 rounded-lg border border-line bg-panel px-2.5 py-2">
                        <FileText className={cn("h-3.5 w-3.5 shrink-0", isImageFile(file) ? "text-jade" : "text-accent")} />
                        <span className="min-w-0 flex-1 truncate text-[0.74rem] text-ink2">{file.name}</span>
                        <span className="font-mono text-[0.62rem] text-faint tabular-nums">{formatBytes(file.size)}</span>
                        <button
                          type="button"
                          className="text-faint hover:text-danger"
                          onClick={() => setDropped((prev) => prev.filter((_, idx) => idx !== i))}
                          aria-label={`移除 ${file.name}`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="mb-2 font-mono text-[0.6rem] tracking-[0.14em] text-faint">选择一个动作</div>
                  <div className="grid grid-cols-2 gap-2">
                    {quickIds.map((id) => {
                      const tool = TOOL_BY_ID[id as keyof typeof TOOL_BY_ID];
                      if (!tool) return null;
                      const Icon = tool.icon;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => openQuickTool(id)}
                          className="group flex items-center gap-2 rounded-lg border border-line bg-panel px-3 py-2.5 text-left text-[0.76rem] font-medium text-ink transition hover:border-accent/50 hover:bg-accent/5"
                        >
                          <Icon className="h-3.5 w-3.5 text-accent" />
                          <span className="truncate">{tool.name}</span>
                          <ArrowRight className="ml-auto h-3 w-3 text-faint transition-transform group-hover:translate-x-0.5" />
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => navigate("/tool/organize")}
                      className="col-span-2 flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-line px-3 py-2 text-[0.72rem] text-muted transition hover:border-linestrong hover:text-ink"
                    >
                      去工具页选择其他工具 <ArrowRight className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              )}
              <div className="mt-3 flex items-center justify-between px-2 pb-1">
                <span className="inline-flex items-center gap-1.5 text-[0.68rem] text-muted">
                  <Lock className="h-3 w-3 text-jade" />
                  文件不会离开这台设备
                </span>
                <span className="font-mono text-[0.6rem] tracking-wider text-faint">NO UPLOAD ENDPOINT</span>
              </div>
            </div>
          </div>
        </section>

        {/* LIVE METRICS BAND */}
        <section className="mt-16 grid grid-cols-2 border-y border-line sm:grid-cols-4">
          {[
            {
              value: privacy.uploadedBytes === 0 ? "0 B" : formatBytes(privacy.uploadedBytes),
              label: "本次会话上传字节",
              hint: "实时监测 fetch / XHR / beacon",
              accent: clean ? "text-jade" : "text-danger",
            },
            {
              value: String(privacy.externalRequests),
              label: "跨域请求",
              hint: "CSP connect-src 'self' 兜底",
              accent: privacy.externalRequests === 0 ? "text-jade" : "text-danger",
            },
            {
              value: String(TOOLS.length),
              label: "本机工具",
              hint: "整理 · 转换 · 增强 · 编辑",
              accent: "text-ink",
            },
            {
              value: offline.ready ? "就绪" : offline.online ? "缓存中" : "离线",
              label: "离线状态",
              hint: offline.ready
                ? offline.builtIn
                  ? "资源随扩展内置，安装即可离线使用"
                  : `${offline.cachedFiles || "全部"} 个资源已在本机缓存`
                : "首次访问会在后台缓存引擎",
              accent: offline.ready ? "text-jade" : "text-ink",
            },
          ].map((item, i) => (
            <button
              key={item.label}
              type="button"
              title={i < 2 ? "打开隐私与网络面板" : undefined}
              aria-label={i < 2 ? `${item.label}：${item.value}，打开隐私与网络面板` : undefined}
              onClick={() => (i < 2 ? setPrivacyOpen(true) : undefined)}
              className={cn(
                "group px-4 py-5 text-left transition-colors sm:px-6",
                i % 2 === 1 && "border-l border-line",
                i >= 2 && "border-t border-line sm:border-t-0 sm:border-l",
                i < 2 && "hover:bg-panel/60",
              )}
            >
              <div className={cn("font-display text-[1.8rem] leading-none tabular-nums", item.accent)}>{item.value}</div>
              <div className="mt-2 text-[0.74rem] font-medium text-ink2">{item.label}</div>
              <div className="mt-0.5 text-[0.66rem] text-muted">{item.hint}</div>
            </button>
          ))}
        </section>

        {/* TOOLS */}
        <section id="tools" className="scroll-mt-20 pt-16">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <span className="eyebrow">TOOLBOX · 15 TOOLS</span>
              <h2 className="font-display mt-2 text-[2rem] leading-tight text-ink sm:text-[2.4rem]">十五件趁手工具</h2>
            </div>
            <p className="max-w-md text-[0.8rem] leading-relaxed text-muted">
              每一个工具都只依赖浏览器能力与随应用打包的引擎。没有排队、没有上传进度条，只有你和你自己的 CPU。
            </p>
          </div>

          <div className="mt-10 space-y-10">
            {CATEGORIES.map((category, ci) => {
              const tools = TOOLS.filter((t) => t.category === category.id);
              return (
                <div key={category.id}>
                  <div className="mb-4 flex items-center gap-3">
                    <span className="font-mono text-[0.68rem] tracking-[0.14em] text-accent">0{ci + 1}</span>
                    <h3 className="text-[0.92rem] font-semibold text-ink">{category.label}</h3>
                    <span className="font-mono text-[0.6rem] tracking-[0.16em] text-faint">{category.en}</span>
                    <span className="text-[0.72rem] text-muted">— {category.description}</span>
                    <span className="ml-auto h-px flex-1 bg-line" />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {tools.map((tool) => (
                      <ToolCard key={tool.id} tool={tool} />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* HOW IT WORKS */}
        <section className="mt-20 border-t border-line pt-16">
          <div className="grid gap-10 lg:grid-cols-[1.05fr_0.95fr] lg:gap-14">
            <div className="editorial">
              <span className="eyebrow">HOW IT WORKS</span>
              <h2 className="font-display mt-2 text-[2rem] leading-tight text-ink sm:text-[2.4rem]">
                为什么能不上传？
              </h2>
              <p className="mt-4 max-w-xl">
                传统在线 PDF 工具把文件发给服务器、在云端计算、再传回给你。墨方 PDF 把同样的桌面级引擎编译成
                WebAssembly，交给你的浏览器执行：计算发生在设备内，文件从未进入网络层。
              </p>
              <div className="mt-7 space-y-4">
                {[
                  ["01", "引擎随应用下载到本机", "PDFium WASM 负责高保真渲染；pdf-lib 负责结构编辑；PDF.js 提供文字坐标；Tesseract.js 完成本地 OCR。"],
                  ["02", "File API 直接读入内存", "选择或拖入文件后，浏览器把二进制内容直接交给页面与 Worker，不经过任何上传接口。"],
                  ["03", "Worker 内完成解析、渲染与转换", "后台线程池执行计算，界面保持流畅；进度、取消与处理报告全部来自本机。"],
                  ["04", "Blob 生成下载", "处理结果保存在内存或本机 IndexedDB，通过浏览器下载；断网后依然可用。"],
                ].map(([num, title, desc]) => (
                  <div key={num} className="flex gap-3.5">
                    <span className="mt-0.5 font-mono text-[0.7rem] tracking-wider text-accent">{num}</span>
                    <div>
                      <div className="text-[0.88rem] font-medium text-ink">{title}</div>
                      <p className="!mt-0.5 !text-[0.78rem] !leading-relaxed">{desc}</p>
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-7 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => setPrivacyOpen(true)}
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  打开实时网络面板
                </button>
                <span className="text-[0.7rem] text-muted">
                  当前会话：上传 {formatBytes(privacy.uploadedBytes)} · 跨域请求 {privacy.externalRequests} · 同源资源 {privacy.localRequests}
                </span>
              </div>
            </div>
            <div className="lg:pt-10">
              <ArchitectureDiagram />
              <div className="mt-4 grid gap-2.5 sm:grid-cols-3">
                {[
                  { icon: <ShieldCheck className="h-3.5 w-3.5 text-jade" />, title: "看得见的 0 B", desc: "应用内实时记录每次请求" },
                  { icon: <WifiOff className="h-3.5 w-3.5 text-ink2" />, title: "断网可用", desc: "Service Worker 预缓存引擎" },
                  { icon: <Cpu className="h-3.5 w-3.5 text-gold" />, title: "浏览器级约束", desc: "CSP 只允许同源连接" },
                ].map((item) => (
                  <div key={item.title} className="rounded-xl border border-line bg-panel px-3 py-2.5">
                    <div className="flex items-center gap-1.5 text-[0.74rem] font-medium text-ink">
                      {item.icon}
                      {item.title}
                    </div>
                    <div className="mt-0.5 text-[0.66rem] text-muted">{item.desc}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* FOOTER */}
        <footer className="mt-20 flex flex-col gap-5 border-t border-line pt-7 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <img src="/icon.svg" alt="" className="h-7 w-7 rounded-lg" />
              <span className="font-display text-lg text-ink">墨方 PDF</span>
              <span className="font-mono text-[0.6rem] tracking-[0.16em] text-faint">LOCAL STUDIO</span>
            </div>
            <p className="mt-2 max-w-md text-[0.7rem] leading-relaxed text-muted">
              纯前端本地 PDF 工作台 · 无账号 · 无遥测 · 无服务器计算。文档只在你的设备上被处理。
            </p>
          </div>
          <div className="text-[0.64rem] leading-relaxed text-faint sm:text-right">
            <div>PDFium (BSD-3) · pdf-lib (MIT) · PDF.js (Apache-2.0) · Tesseract.js (Apache-2.0)</div>
            <div>pdf-to-docx-browser (MIT) · Noto Sans/Serif CJK (OFL-1.1) · fflate (MIT)</div>
            <div className="mt-1 font-mono tracking-wider">© 2026 MOFANG PDF · NO UPLOAD ENDPOINT</div>
          </div>
        </footer>
      </div>
    </div>
  );
}
