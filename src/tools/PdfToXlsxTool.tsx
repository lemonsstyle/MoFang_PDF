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

export default function PdfToXlsxTool() {
  const tool = TOOL_BY_ID["pdf-to-xlsx"];
  const { files, addFiles, removeFile, clearFiles } = useStagedFiles("pdf");
  const [textFallback, setTextFallback] = useState(true);
  const [outName, setOutName] = useState("{name}");

  const handleRun = () => {
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files,
      config: { textFallback, outName: outName.trim() || "{name}" },
      run: tool.run,
    });
    clearFiles();
  };

  return (
    <ToolLayout
      tool={tool}
      panel={
        <>
          <ConfigHeading title="表格识别" hint="按文字基线聚类行、按水平间隔聚类单元格，再把列对齐的连续行识别为表格。" />
          <Toggle
            checked={textFallback}
            onChange={setTextFallback}
            label="无表格时导出文本行"
            hint="未检测到表格结构时，按页面视觉行写入单个工作表，避免转换失败。"
          />
          <AdvancedOptions hint="输出文件名">
            <Field label="输出文件名">
              <input className="input" value={outName} onChange={(e) => setOutName(e.target.value)} />
            </Field>
          </AdvancedOptions>
          <div className="rounded-lg border border-line bg-paper2/70 px-3 py-2.5 text-[0.72rem] leading-relaxed text-muted">
            识别结果在任务卡片中提供表格预览。合并单元格、扫描件与多级表头属于启发式的难点，导出后请核对关键数字。
          </div>
          <div className="flex items-start gap-2 text-[0.72rem] leading-relaxed text-muted">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-jade" />
            XLSX 由自研的轻量 OOXML 写入器直接生成：纯文本保留前导零，普通数字自动转为数值单元格。
          </div>
        </>
      }
    >
      <Dropzone kind="pdf" compact onFiles={addFiles} title="添加包含表格的 PDF" />
      {files[0] ? <SingleFileRow file={files[0]} onRemove={() => removeFile(0)} /> : null}
      <RunButton onClick={handleRun} disabled={files.length === 0} label="识别并导出 Excel" />
      <JobResults toolId="pdf-to-xlsx" />
    </ToolLayout>
  );
}
