import { useState } from "react";
import { Lock } from "lucide-react";
import { Dropzone } from "../components/Dropzone";
import { SortableFileList } from "../components/FileList";
import { JobResults } from "../components/JobResults";
import { AdvancedOptions, ConfigHeading, RunButton, ToolLayout } from "../components/ToolLayout";
import { Field } from "../components/ui";
import { formatBytes } from "../lib/format";
import { submitTool } from "../store/jobs";
import { toast } from "../store/toasts";
import { TOOL_BY_ID } from "./registry";
import { useStagedFiles } from "./useStagedFiles";

export default function MergeTool() {
  const tool = TOOL_BY_ID.merge;
  const { files, addFiles, removeFile, moveFile, clearFiles, replaceFiles } = useStagedFiles("pdf", { multiple: true });
  const [outName, setOutName] = useState("合并文档");

  const totalSize = files.reduce((s, f) => s + f.size, 0);
  const canRun = files.length >= 2;

  const handleRun = () => {
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files,
      multiFile: true,
      config: { outName: outName.trim() || "合并文档" },
      run: tool.run,
    });
    clearFiles();
  };

  const handleClear = () => {
    if (files.length === 0) return;
    const snapshot = [...files];
    clearFiles();
    toast({
      kind: "info",
      title: `已清空 ${snapshot.length} 个文件`,
      action: { label: "撤销", onClick: () => replaceFiles(snapshot) },
    });
  };

  return (
    <ToolLayout
      tool={tool}
      panel={
        <>
          <ConfigHeading title="合并设置" hint="按列表从上到下的顺序拼装页面，可在右侧拖拽调整。" />
          <AdvancedOptions hint="输出文件名">
            <Field label="输出文件名" hint="无需填写 .pdf 扩展名，支持 {date} 日期占位符。">
              <input
                className="input"
                value={outName}
                onChange={(e) => setOutName(e.target.value)}
                placeholder="合并文档"
              />
            </Field>
          </AdvancedOptions>
          <div className="flex items-start gap-2 text-[0.72rem] leading-relaxed text-muted">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-jade" />
            页面在本机内存中直接复制拼装，不重新压缩图片，也不上传任何内容。
          </div>
        </>
      }
    >
      <Dropzone
        kind="pdf"
        multiple
        compact
        onFiles={addFiles}
        title="添加 PDF 文件"
        hint="可一次选择多份，或继续拖入追加"
      />
      {files.length > 0 ? (
        <>
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[0.76rem] text-muted">
              共 {files.length} 份 · {formatBytes(totalSize)}
            </span>
            <button type="button" className="text-[0.72rem] text-muted hover:text-danger" onClick={handleClear}>
              清空列表
            </button>
          </div>
          <SortableFileList files={files} onRemove={removeFile} onReorder={moveFile} />
        </>
      ) : null}
      <RunButton
        onClick={handleRun}
        disabled={!canRun}
        label={canRun ? `合并 ${files.length} 份 PDF` : "至少添加两份 PDF"}
      />
      <JobResults toolId="merge" />
    </ToolLayout>
  );
}
