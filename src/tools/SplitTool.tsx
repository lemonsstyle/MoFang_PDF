import { useState } from "react";
import { Lock } from "lucide-react";
import { Dropzone } from "../components/Dropzone";
import { SingleFileRow } from "../components/FileList";
import { JobResults } from "../components/JobResults";
import { AdvancedOptions, ConfigHeading, RunButton, ToolLayout } from "../components/ToolLayout";
import { Field, NumberInput, Segmented } from "../components/ui";
import { toast } from "../store/toasts";
import { submitTool } from "../store/jobs";
import { TOOL_BY_ID } from "./registry";
import { useStagedFiles } from "./useStagedFiles";

type SplitMode = "every" | "chunks" | "ranges" | "extract";

export default function SplitTool() {
  const tool = TOOL_BY_ID.split;
  const { files, addFiles, removeFile, clearFiles } = useStagedFiles("pdf");
  const [mode, setMode] = useState<SplitMode>("every");
  const [chunkSize, setChunkSize] = useState(2);
  const [rangeSpec, setRangeSpec] = useState("");
  const [outName, setOutName] = useState("{name}");

  const needsRange = mode === "ranges" || mode === "extract";
  const canRun = files.length > 0 && (!needsRange || rangeSpec.trim().length > 0);

  const handleRun = () => {
    if (needsRange && !rangeSpec.trim()) {
      toast({ kind: "info", title: "请填写页码范围", message: "例如：1-3, 4, 5-8" });
      return;
    }
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files,
      config: {
        mode,
        chunkSize: Math.max(1, Math.floor(chunkSize || 1)),
        rangeSpec: rangeSpec.trim(),
        outName: outName.trim() || "{name}",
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
          <ConfigHeading title="拆分方式" />
          <Segmented
            block
            ariaLabel="拆分方式"
            value={mode}
            onChange={setMode}
            options={[
              { value: "every", label: "逐页" },
              { value: "chunks", label: "每 N 页" },
              { value: "ranges", label: "按组" },
              { value: "extract", label: "提取" },
            ]}
          />
          <div className="rounded-lg border border-line bg-paper2/70 px-3 py-2.5 text-[0.72rem] leading-relaxed text-muted">
            {mode === "every" && "每一页保存为独立的 PDF 文件。"}
            {mode === "chunks" && "从第一页开始，每 N 页合并为一个 PDF。"}
            {mode === "ranges" && "用逗号分隔每组页码，每组导出一个 PDF。例如 1-3, 4, 5-8。"}
            {mode === "extract" && "按给定顺序提取页面并合并为一个 PDF。例如 1, 3-5。"}
          </div>
          {mode === "chunks" ? (
            <Field label="每份页数">
              <NumberInput value={chunkSize} onChange={setChunkSize} min={1} max={2000} suffix="页" />
            </Field>
          ) : null}
          {needsRange ? (
            <Field
              label={mode === "ranges" ? "分组页码" : "要提取的页码"}
              hint={mode === "ranges" ? "逗号或分号分隔，每组生成一个文件。" : "留空表示全部页面；支持 1-3, 5, 8- 写法。"}
            >
              <input
                className="input font-mono"
                value={rangeSpec}
                onChange={(e) => setRangeSpec(e.target.value)}
                placeholder={mode === "ranges" ? "1-3, 4, 5-8" : "1, 3-5"}
              />
            </Field>
          ) : null}
          <AdvancedOptions hint="输出前缀">
            <Field label="输出前缀" hint="结果命名为「前缀-页码.pdf」，支持 {name} 与 {date}。">
              <input
                className="input"
                value={outName}
                onChange={(e) => setOutName(e.target.value)}
                placeholder="{name}"
              />
            </Field>
          </AdvancedOptions>
          <div className="flex items-start gap-2 text-[0.72rem] leading-relaxed text-muted">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-jade" />
            每个输出文件独立生成，多文件可在结果卡片中一键打包为 ZIP。
          </div>
        </>
      }
    >
      <Dropzone kind="pdf" compact onFiles={addFiles} title="添加要拆分的 PDF" />
      {files[0] ? <SingleFileRow file={files[0]} onRemove={() => removeFile(0)} /> : null}
      <RunButton onClick={handleRun} disabled={!canRun} label="开始拆分" />
      <JobResults toolId="split" />
    </ToolLayout>
  );
}
