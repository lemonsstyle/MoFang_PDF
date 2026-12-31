import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Lock, Sparkles } from "lucide-react";
import { Dropzone } from "../components/Dropzone";
import { SingleFileRow } from "../components/FileList";
import { JobResults } from "../components/JobResults";
import { AdvancedOptions, ConfigHeading, RunButton, ToolLayout } from "../components/ToolLayout";
import { Field, RangeField, Segmented, Toggle } from "../components/ui";
import { submitTool } from "../store/jobs";
import { usePendingStore } from "../store/pending";
import { TOOL_BY_ID } from "./registry";
import { useStagedFiles } from "./useStagedFiles";

export default function OcrTool() {
  const navigate = useNavigate();
  const tool = TOOL_BY_ID.ocr;
  const { files, addFiles, removeFile, clearFiles } = useStagedFiles("pdf");
  const [langs, setLangs] = useState<"chi_sim+eng" | "eng" | "chi_sim">("chi_sim+eng");
  const [dpi, setDpi] = useState(200);
  const [outputFormat, setOutputFormat] = useState<"txt" | "docx">("txt");
  const [pageMarkers, setPageMarkers] = useState(true);
  const [pages, setPages] = useState("");
  const [outName, setOutName] = useState("{name}-OCR");

  const handleRun = () => {
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files,
      config: {
        langs,
        dpi,
        outputFormat,
        pageMarkers,
        pages: pages.trim(),
        outName: outName.trim() || "{name}-OCR",
      },
      run: tool.run,
    });
    clearFiles();
  };

  const editRecognizedPdf = () => {
    if (files.length === 0) return;
    usePendingStore.getState().setFiles(files);
    clearFiles();
    navigate("/tool/edit-text", { state: { autoOcr: true } });
  };

  return (
    <ToolLayout
      tool={tool}
      panel={
        <>
          <ConfigHeading title="识别设置" hint="页面先由 PDFium 渲染为高分辨率位图，再交给本机 Tesseract 引擎识别。" />
          <Field label="识别语言">
            <Segmented
              block
              value={langs}
              onChange={setLangs}
              options={[
                { value: "chi_sim+eng", label: "中英" },
                { value: "eng", label: "英文" },
                { value: "chi_sim", label: "中文" },
              ]}
            />
          </Field>
          <RangeField
            label="渲染分辨率"
            value={dpi}
            min={120}
            max={400}
            step={10}
            onChange={setDpi}
            display={(v) => `${v} DPI`}
            hint={dpi < 180 ? "较快；小字可能识别不准。" : dpi > 280 ? "更准，但每页耗时明显增加。" : "兼顾速度与精度。"}
          />
          <Field label="输出格式">
            <Segmented
              block
              value={outputFormat}
              onChange={setOutputFormat}
              options={[
                { value: "txt", label: "TXT 文本" },
                { value: "docx", label: "Word 文档" },
              ]}
            />
          </Field>
          {outputFormat === "txt" ? (
            <Toggle checked={pageMarkers} onChange={setPageMarkers} label="标记分页" hint="在识别结果中插入页码分隔行。" />
          ) : null}
          <AdvancedOptions hint="页码与文件名">
            <Field label="页码范围" hint="大型扫描件可分批识别，例如 1-5。">
              <input
                className="input font-mono"
                value={pages}
                onChange={(e) => setPages(e.target.value)}
                placeholder="全部"
              />
            </Field>
            <Field label="输出文件名">
              <input className="input" value={outName} onChange={(e) => setOutName(e.target.value)} />
            </Field>
          </AdvancedOptions>
        </>
      }
    >
      <Dropzone kind="pdf" compact onFiles={addFiles} title="添加扫描件 PDF" />
      {files[0] ? <SingleFileRow file={files[0]} onRemove={() => removeFile(0)} /> : null}
      <button type="button" className="btn btn-primary btn-lg btn-block" onClick={editRecognizedPdf} disabled={files.length === 0}>
        <Sparkles className="h-4 w-4" /> OCR 并在 PDF 中编辑
      </button>
      <div className="text-center text-[0.7rem] text-muted">保留当前文件，识别后直接点选扫描文字修改</div>
      <RunButton onClick={handleRun} disabled={files.length === 0} label="开始 OCR 识别" hint="仅在需要 TXT / Word 文件时使用" variant="quiet" />
      <JobResults toolId="ocr" />
    </ToolLayout>
  );
}
