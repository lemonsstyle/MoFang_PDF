import { useState } from "react";
import { Lock } from "lucide-react";
import { Dropzone } from "../components/Dropzone";
import { SingleFileRow } from "../components/FileList";
import { JobResults } from "../components/JobResults";
import { AdvancedOptions, ConfigHeading, RunButton, ToolLayout } from "../components/ToolLayout";
import { Field, Segmented, Toggle } from "../components/ui";
import { submitTool } from "../store/jobs";
import { TOOL_BY_ID } from "./registry";
import { useStagedFiles } from "./useStagedFiles";

export default function PdfToDocxTool() {
  const tool = TOOL_BY_ID["pdf-to-docx"];
  const { files, addFiles, removeFile, clearFiles } = useStagedFiles("pdf");
  const [mode, setMode] = useState<"layout" | "plain">("layout");
  const [images, setImages] = useState(true);
  const [headersFooters, setHeadersFooters] = useState<"word" | "text" | "remove">("word");
  const [pageBreaks, setPageBreaks] = useState<"auto" | "all" | "none">("auto");
  const [ocrScanned, setOcrScanned] = useState(false);
  const [pages, setPages] = useState("");
  const [password, setPassword] = useState("");
  const [outName, setOutName] = useState("{name}");

  const handleRun = () => {
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files,
      config: {
        mode,
        images,
        headersFooters,
        pageBreaks,
        ocrScanned,
        pages: pages.trim(),
        password: password || undefined,
        outName: outName.trim() || "{name}",
      },
      run: tool.run,
    });
    clearFiles();
    setPassword("");
  };

  return (
    <ToolLayout
      tool={tool}
      panel={
        <>
          <ConfigHeading title="版式选项" hint="根据文字坐标、字体与间距重建段落、标题与表格；转换后在结果卡片中查看详细报告。" />
          <Field label="转换模式">
            <Segmented
              block
              value={mode}
              onChange={setMode}
              options={[
                { value: "layout", label: "版式还原" },
                { value: "plain", label: "纯段落" },
              ]}
            />
          </Field>
          <Toggle
            checked={images}
            onChange={setImages}
            label="保留图片"
            hint="将 PDF 中的位图重新嵌入 Word；关闭可让文档更小。"
          />
          <Field label="页眉与页脚">
            <Segmented
              block
              value={headersFooters}
              onChange={setHeadersFooters}
              options={[
                { value: "word", label: "Word 页眉" },
                { value: "text", label: "保留正文" },
                { value: "remove", label: "移除" },
              ]}
            />
          </Field>
          <Field label="分页方式">
            <Segmented
              block
              value={pageBreaks}
              onChange={setPageBreaks}
              options={[
                { value: "auto", label: "自动" },
                { value: "all", label: "每页分页" },
                { value: "none", label: "不分页" },
              ]}
            />
          </Field>
          <div className="rounded-xl border border-line bg-paper2/70 p-3">
            <Toggle
              checked={ocrScanned}
              onChange={setOcrScanned}
              label="扫描页自动 OCR"
              hint="检测到没有文字层的页面时，在本机做中英文识别后再写入 Word。首次使用需要加载语言包。"
            />
          </div>
          <AdvancedOptions hint="页码、密码与文件名">
            <Field label="仅转换页码" hint="留空转换全部；支持 1-3, 5。">
              <input
                className="input font-mono"
                value={pages}
                onChange={(e) => setPages(e.target.value)}
                placeholder="全部"
              />
            </Field>
            <Field label="打开密码" hint="仅用于加密 PDF，密码只传给本机 Worker。">
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="可选"
                autoComplete="off"
              />
            </Field>
            <Field label="输出文件名">
              <input className="input" value={outName} onChange={(e) => setOutName(e.target.value)} />
            </Field>
          </AdvancedOptions>
          <div className="flex items-start gap-2 text-[0.72rem] leading-relaxed text-muted">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-jade" />
            DOCX 是 ZIP + XML 结构，完全在浏览器 Worker 内生成，不依赖 LibreOffice 或云端服务。
          </div>
        </>
      }
    >
      <Dropzone kind="pdf" compact onFiles={addFiles} title="添加要转换为 Word 的 PDF" />
      {files[0] ? <SingleFileRow file={files[0]} onRemove={() => removeFile(0)} /> : null}
      <RunButton onClick={handleRun} disabled={files.length === 0} label="转换为 Word 文档" />
      <JobResults toolId="pdf-to-docx" />
    </ToolLayout>
  );
}
