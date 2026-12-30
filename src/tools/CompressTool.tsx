import { useState } from "react";
import { Lock, TriangleAlert } from "lucide-react";
import { Dropzone } from "../components/Dropzone";
import { SingleFileRow } from "../components/FileList";
import { JobResults } from "../components/JobResults";
import { AdvancedOptions, ConfigHeading, RunButton, ToolLayout } from "../components/ToolLayout";
import { Field, RangeField, Segmented, Toggle } from "../components/ui";
import { submitTool } from "../store/jobs";
import { TOOL_BY_ID } from "./registry";
import { useStagedFiles } from "./useStagedFiles";

type CompressMode = "lossless" | "smart" | "raster";

export default function CompressTool() {
  const tool = TOOL_BY_ID.compress;
  const { files, addFiles, removeFile, clearFiles } = useStagedFiles("pdf");
  const [mode, setMode] = useState<CompressMode>("smart");
  const [quality, setQuality] = useState(0.72);
  const [maxEdge, setMaxEdge] = useState("2000");
  const [dpi, setDpi] = useState(120);
  const [stripMetadata, setStripMetadata] = useState(false);
  const [outName, setOutName] = useState("{name}-压缩");

  const handleRun = () => {
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files,
      config: {
        mode,
        quality,
        maxEdge: Number(maxEdge),
        dpi,
        stripMetadata,
        outName: outName.trim() || "{name}-压缩",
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
          <ConfigHeading title="压缩策略" hint="结果会与原文件比较，若没有变小则保留原文件并如实说明。" />
          <Segmented
            block
            value={mode}
            onChange={setMode}
            options={[
              { value: "lossless", label: "无损" },
              { value: "smart", label: "智能" },
              { value: "raster", label: "极限" },
            ]}
          />
          <div className="rounded-lg border border-line bg-paper2/70 px-3 py-2.5 text-[0.72rem] leading-relaxed text-muted">
            {mode === "lossless" && "重新打包对象流、移除页面缩略图，不改变任何像素与文字。体积通常小幅下降。"}
            {mode === "smart" && "把位图 XObject 重新编码为优化后的 JPEG，保留文字与矢量内容，适合扫描件与图片型 PDF。"}
            {mode === "raster" && "把每一页渲染为 JPEG 再封装成 PDF。体积最小，但文字会变成图片，不可选择与搜索。"}
          </div>

          {mode === "smart" ? (
            <>
              <RangeField
                label="图片质量"
                value={quality}
                min={0.3}
                max={0.95}
                step={0.01}
                onChange={setQuality}
                display={(v) => `${Math.round(v * 100)}%`}
              />
              <Field label="图片最大长边" hint="超过该像素尺寸的图片会被等比缩小，较小的图片只重编码。">
                <Segmented
                  block
                  value={maxEdge}
                  onChange={setMaxEdge}
                  options={[
                    { value: "1200", label: "1200" },
                    { value: "1600", label: "1600" },
                    { value: "2400", label: "2400" },
                    { value: "3200", label: "3200" },
                  ]}
                />
              </Field>
            </>
          ) : null}

          {mode === "raster" ? (
            <>
              <RangeField
                label="栅格化 DPI"
                value={dpi}
                min={72}
                max={300}
                step={6}
                onChange={setDpi}
                display={(v) => `${v} DPI`}
              />
              <RangeField
                label="JPEG 质量"
                value={quality}
                min={0.3}
                max={0.95}
                step={0.01}
                onChange={setQuality}
                display={(v) => `${Math.round(v * 100)}%`}
              />
              <div className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warnsoft px-3 py-2.5 text-[0.72rem] leading-relaxed text-warn">
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                极限模式会丢失文字层与矢量；需要可搜索文字时可再用 OCR 工具处理。
              </div>
            </>
          ) : null}

          <AdvancedOptions hint="元数据与文件名">
            {mode !== "raster" ? (
              <Toggle
                checked={stripMetadata}
                onChange={setStripMetadata}
                label="同时清除元数据"
                hint="移除 Title / Author 等信息与 XMP 流。"
              />
            ) : null}
            <Field label="输出文件名">
              <input className="input" value={outName} onChange={(e) => setOutName(e.target.value)} />
            </Field>
          </AdvancedOptions>
          <div className="flex items-start gap-2 text-[0.72rem] leading-relaxed text-muted">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-jade" />
            图片重编码在 Worker 内通过 OffscreenCanvas 完成，逐图报告可在任务卡片中查看。
          </div>
        </>
      }
    >
      <Dropzone kind="pdf" compact onFiles={addFiles} title="添加要压缩的 PDF" />
      {files[0] ? <SingleFileRow file={files[0]} onRemove={() => removeFile(0)} /> : null}
      <RunButton onClick={handleRun} disabled={files.length === 0} label="开始压缩" />
      <JobResults toolId="compress" />
    </ToolLayout>
  );
}
