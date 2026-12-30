import { useState } from "react";
import { Lock } from "lucide-react";
import { Dropzone } from "../components/Dropzone";
import { SingleFileRow } from "../components/FileList";
import { JobResults } from "../components/JobResults";
import { AdvancedOptions, ConfigHeading, RunButton, ToolLayout } from "../components/ToolLayout";
import { Field, Toggle } from "../components/ui";
import { submitTool } from "../store/jobs";
import { TOOL_BY_ID } from "./registry";
import { useStagedFiles } from "./useStagedFiles";

export default function PdfToTxtTool() {
  const tool = TOOL_BY_ID["pdf-to-txt"];
  const { files, addFiles, removeFile, clearFiles } = useStagedFiles("pdf");
  const [pageMarkers, setPageMarkers] = useState(true);
  const [outName, setOutName] = useState("{name}");

  const handleRun = () => {
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files,
      config: { pageMarkers, outName: outName.trim() || "{name}" },
      run: tool.run,
    });
    clearFiles();
  };

  return (
    <ToolLayout
      tool={tool}
      panel={
        <>
          <ConfigHeading title="文本提取" hint="使用 PDF.js 读取每段文字的坐标，再重建行、段落与双栏阅读顺序。" />
          <Toggle
            checked={pageMarkers}
            onChange={setPageMarkers}
            label="标记分页"
            hint="多页文档中插入「── 第 N 页 ──」分隔行，便于定位。"
          />
          <AdvancedOptions hint="输出文件名">
            <Field label="输出文件名" hint="导出的为 UTF-8 文本（含 BOM，Windows 记事本可直接打开）。">
              <input className="input" value={outName} onChange={(e) => setOutName(e.target.value)} />
            </Field>
          </AdvancedOptions>
          <div className="flex items-start gap-2 text-[0.72rem] leading-relaxed text-muted">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-jade" />
            没有文字层的扫描页会如实提示，不会假装提取成功。
          </div>
        </>
      }
    >
      <Dropzone kind="pdf" compact onFiles={addFiles} title="添加要提取文本的 PDF" />
      {files[0] ? <SingleFileRow file={files[0]} onRemove={() => removeFile(0)} /> : null}
      <RunButton onClick={handleRun} disabled={files.length === 0} label="提取为 TXT" />
      <JobResults toolId="pdf-to-txt" />
    </ToolLayout>
  );
}
