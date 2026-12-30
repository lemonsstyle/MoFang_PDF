import { useState } from "react";
import { Lock } from "lucide-react";
import { Dropzone } from "../components/Dropzone";
import { SingleFileRow } from "../components/FileList";
import { JobResults } from "../components/JobResults";
import { AdvancedOptions, ConfigHeading, RunButton, ToolLayout } from "../components/ToolLayout";
import { Field, RangeField, Segmented } from "../components/ui";
import { submitTool } from "../store/jobs";
import { TOOL_BY_ID } from "./registry";
import { useStagedFiles } from "./useStagedFiles";

export default function PdfToImagesTool() {
  const tool = TOOL_BY_ID["pdf-to-images"];
  const { files, addFiles, removeFile, clearFiles } = useStagedFiles("pdf");
  const [format, setFormat] = useState<"png" | "jpeg">("png");
  const [dpi, setDpi] = useState(150);
  const [quality, setQuality] = useState(0.92);
  const [pages, setPages] = useState("");
  const [outName, setOutName] = useState("{name}-p{page}");

  const handleRun = () => {
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files,
      config: { format, dpi, quality, pages: pages.trim(), outName: outName.trim() || "{name}-p{page}" },
      run: tool.run,
    });
    clearFiles();
  };

  return (
    <ToolLayout
      tool={tool}
      panel={
        <>
          <ConfigHeading title="导出设置" hint="页面由 PDFium WASM 引擎直接渲染，不经过截图或打印。" />
          <Field label="图片格式">
            <Segmented
              block
              value={format}
              onChange={setFormat}
              options={[
                { value: "png", label: "PNG · 无损" },
                { value: "jpeg", label: "JPG · 更小" },
              ]}
            />
          </Field>
          <RangeField
            label="分辨率"
            value={dpi}
            min={72}
            max={600}
            step={6}
            onChange={setDpi}
            display={(v) => `${v} DPI`}
            hint={dpi <= 96 ? "适合屏幕预览与网页使用。" : dpi <= 200 ? "适合日常分享与打印。" : "适合印刷与高清归档，渲染更慢、文件更大。"}
          />
          {format === "jpeg" ? (
            <RangeField
              label="JPG 质量"
              value={quality}
              min={0.5}
              max={1}
              step={0.01}
              onChange={setQuality}
              display={(v) => `${Math.round(v * 100)}%`}
            />
          ) : null}
          <AdvancedOptions hint="页码与命名">
            <Field label="页码范围" hint="留空导出全部页面；支持 1-3, 5, 8-。">
              <input
                className="input font-mono"
                value={pages}
                onChange={(e) => setPages(e.target.value)}
                placeholder="全部"
              />
            </Field>
            <Field label="文件命名" hint="可用 {name}、{page}、{index}；未包含页码占位符时会自动追加 -pNN。">
              <input
                className="input font-mono !text-[0.76rem]"
                value={outName}
                onChange={(e) => setOutName(e.target.value)}
              />
            </Field>
          </AdvancedOptions>
          <div className="flex items-start gap-2 text-[0.72rem] leading-relaxed text-muted">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-jade" />
            每页独立渲染并直接编码为图片，结果可单张下载或打包 ZIP。
          </div>
        </>
      }
    >
      <Dropzone kind="pdf" compact onFiles={addFiles} title="添加要转换为图片的 PDF" />
      {files[0] ? <SingleFileRow file={files[0]} onRemove={() => removeFile(0)} /> : null}
      <RunButton onClick={handleRun} disabled={files.length === 0} label="渲染为图片" />
      <JobResults toolId="pdf-to-images" />
    </ToolLayout>
  );
}
