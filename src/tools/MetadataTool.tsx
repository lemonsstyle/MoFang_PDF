import { useEffect, useState } from "react";
import { FileText, Lock, LoaderCircle } from "lucide-react";
import { Dropzone } from "../components/Dropzone";
import { SingleFileRow } from "../components/FileList";
import { JobResults } from "../components/JobResults";
import { AdvancedOptions, ConfigHeading, RunButton, SectionCard, ToolLayout } from "../components/ToolLayout";
import { Field, Toggle } from "../components/ui";
import { convertCall } from "../lib/backends";
import { formatBytes } from "../lib/format";
import { submitTool } from "../store/jobs";
import { TOOL_BY_ID } from "./registry";
import { useStagedFiles } from "./useStagedFiles";

interface MetaInfo {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
  creationDate: string;
  modificationDate: string;
  pageCount: number;
  fileSize: number;
}

export default function MetadataTool() {
  const tool = TOOL_BY_ID.metadata;
  const { files, addFiles, removeFile, clearFiles } = useStagedFiles("pdf");
  const [meta, setMeta] = useState<MetaInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [stripAll, setStripAll] = useState(false);
  const [stripXmp, setStripXmp] = useState(true);
  const [outName, setOutName] = useState("{name}-元数据");

  const file = files[0];

  useEffect(() => {
    if (!file) {
      setMeta(null);
      setLoadError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setMeta(null);
    (async () => {
      try {
        const bytes = await file.arrayBuffer();
        const info = await convertCall<MetaInfo>("pdf.metadata.read", { bytes: new Uint8Array(bytes) });
        if (!cancelled) setMeta(info);
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : "读取元数据失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file]);

  const update = (key: keyof MetaInfo, value: string) => {
    setMeta((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const handleRun = () => {
    if (!meta) return;
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files,
      config: {
        title: meta.title,
        author: meta.author,
        subject: meta.subject,
        keywords: meta.keywords,
        creator: meta.creator,
        producer: meta.producer,
        stripAll,
        stripXmp,
        outName: outName.trim() || "{name}-元数据",
      },
      run: tool.run,
    });
    clearFiles();
  };

  return (
    <ToolLayout
      tool={tool}
      panel={
        <>
          <ConfigHeading title="元数据说明" hint="PDF 元数据分为两处：Info 字典（标题、作者等）与 XMP 元数据流。" />
          <Toggle
            checked={stripXmp}
            onChange={setStripXmp}
            label="同时移除 XMP 流"
            hint="XMP 中可能保留历史作者与编辑软件信息；移除不影响页面内容。"
          />
          <AdvancedOptions hint="输出文件名">
            <Field label="输出文件名">
              <input className="input" value={outName} onChange={(e) => setOutName(e.target.value)} />
            </Field>
          </AdvancedOptions>
          <div className="flex items-start gap-2 text-[0.72rem] leading-relaxed text-muted">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-jade" />
            读取与写入都在本机 Worker 内完成，空字段将原样保留。
          </div>
        </>
      }
    >
      <Dropzone kind="pdf" compact onFiles={addFiles} title="添加要查看或编辑元数据的 PDF" />
      {file ? <SingleFileRow file={file} onRemove={() => removeFile(0)} /> : null}

      {loading ? (
        <div className="card flex items-center justify-center gap-2 px-4 py-10 text-[0.82rem] text-muted">
          <LoaderCircle className="h-4 w-4 animate-spin-slow" />
          正在读取文档信息…
        </div>
      ) : null}

      {loadError ? (
        <div className="rounded-xl border border-danger/25 bg-dangersoft px-4 py-3 text-[0.82rem] text-danger">{loadError}</div>
      ) : null}

      {meta ? (
        <SectionCard
          title={
            <span className="flex items-center gap-2">
              <FileText className="h-3.5 w-3.5 text-accent" />
              文档信息
            </span>
          }
          right={
            <span className="font-mono text-[0.66rem] text-muted">
              {meta.pageCount} 页 · {formatBytes(meta.fileSize)}
            </span>
          }
        >
          <div className="space-y-4">
            <div className="rounded-xl border border-line bg-paper2/60 p-3">
              <Toggle
                checked={stripAll}
                onChange={setStripAll}
                label="清除全部元数据"
                hint="移除标题、作者、主题、关键词、创建/修改日期等全部 Info 条目；导出后只保留页面内容。"
              />
            </div>
            <div className={stripAll ? "grid gap-4 opacity-45 sm:grid-cols-2 pointer-events-none" : "grid gap-4 sm:grid-cols-2"}>
              <Field label="标题 Title" className="sm:col-span-2">
                <input aria-label="标题 Title" className="input" value={meta.title} onChange={(e) => update("title", e.target.value)} placeholder="未设置" disabled={stripAll} />
              </Field>
              <Field label="作者 Author">
                <input aria-label="作者 Author" className="input" value={meta.author} onChange={(e) => update("author", e.target.value)} placeholder="未设置" disabled={stripAll} />
              </Field>
              <Field label="主题 Subject">
                <input aria-label="主题 Subject" className="input" value={meta.subject} onChange={(e) => update("subject", e.target.value)} placeholder="未设置" disabled={stripAll} />
              </Field>
              <Field label="关键词 Keywords" hint="用逗号分隔多个关键词。" className="sm:col-span-2">
                <input aria-label="关键词 Keywords" className="input" value={meta.keywords} onChange={(e) => update("keywords", e.target.value)} placeholder="例如：合同, 2026, 归档" disabled={stripAll} />
              </Field>
              <Field label="创建工具 Creator">
                <input aria-label="创建工具 Creator" className="input" value={meta.creator} onChange={(e) => update("creator", e.target.value)} placeholder="未设置" disabled={stripAll} />
              </Field>
              <Field label="生成工具 Producer">
                <input aria-label="生成工具 Producer" className="input" value={meta.producer} onChange={(e) => update("producer", e.target.value)} placeholder="未设置" disabled={stripAll} />
              </Field>
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-line pt-3 text-[0.7rem] text-muted">
              <span>创建时间：{meta.creationDate || "未记录"}</span>
              <span>修改时间：{meta.modificationDate || "未记录"}</span>
            </div>
          </div>
        </SectionCard>
      ) : null}

      <RunButton onClick={handleRun} disabled={!meta || loading} label="保存修改后的 PDF" />
      <JobResults toolId="metadata" />
    </ToolLayout>
  );
}
