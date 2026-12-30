import { useState } from "react";
import { Lock } from "lucide-react";
import { Dropzone } from "../components/Dropzone";
import { SortableFileList } from "../components/FileList";
import { JobResults } from "../components/JobResults";
import { AdvancedOptions, ConfigHeading, RunButton, ToolLayout } from "../components/ToolLayout";
import { Field, NumberInput, Segmented } from "../components/ui";
import { formatBytes } from "../lib/format";
import { submitTool } from "../store/jobs";
import { toast } from "../store/toasts";
import { TOOL_BY_ID } from "./registry";
import { useStagedFiles } from "./useStagedFiles";

export default function ImagesToPdfTool() {
  const tool = TOOL_BY_ID["images-to-pdf"];
  const { files, addFiles, removeFile, moveFile, clearFiles, replaceFiles } = useStagedFiles("images", { multiple: true });
  const [pageSize, setPageSize] = useState<"auto" | "a4" | "letter">("a4");
  const [orientation, setOrientation] = useState<"auto" | "portrait" | "landscape">("auto");
  const [margin, setMargin] = useState(24);
  const [fit, setFit] = useState<"contain" | "cover" | "stretch">("contain");
  const [outName, setOutName] = useState("{name}-图片合并");

  const totalSize = files.reduce((s, f) => s + f.size, 0);

  const handleClear = () => {
    if (files.length === 0) return;
    const snapshot = [...files];
    clearFiles();
    toast({
      kind: "info",
      title: `已清空 ${snapshot.length} 张图片`,
      action: { label: "撤销", onClick: () => replaceFiles(snapshot) },
    });
  };

  const handleRun = () => {
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files,
      multiFile: true,
      config: { pageSize, orientation, margin, fit, outName: outName.trim() || "{name}-图片合并" },
      run: tool.run,
    });
    clearFiles();
  };

  return (
    <ToolLayout
      tool={tool}
      panel={
        <>
          <ConfigHeading title="版面设置" hint="按列表顺序每张图片生成一页；手机照片的 EXIF 方向会自动校正。" />
          <Field label="纸张尺寸">
            <Segmented
              block
              value={pageSize}
              onChange={setPageSize}
              options={[
                { value: "a4", label: "A4" },
                { value: "letter", label: "Letter" },
                { value: "auto", label: "跟随图片" },
              ]}
            />
          </Field>
          {pageSize !== "auto" ? (
            <>
              <Field label="纸张方向">
                <Segmented
                  block
                  value={orientation}
                  onChange={setOrientation}
                  options={[
                    { value: "auto", label: "自动" },
                    { value: "portrait", label: "竖版" },
                    { value: "landscape", label: "横版" },
                  ]}
                />
              </Field>
              <Field label="边距" hint="页边留白，单位为点（1 英寸 = 72 点）。">
                <NumberInput value={margin} onChange={setMargin} min={0} max={144} suffix="pt" />
              </Field>
              <Field label="缩放方式">
                <Segmented
                  block
                  value={fit}
                  onChange={setFit}
                  options={[
                    { value: "contain", label: "完整显示" },
                    { value: "cover", label: "铺满裁切" },
                    { value: "stretch", label: "拉伸" },
                  ]}
                />
              </Field>
            </>
          ) : (
            <div className="rounded-lg border border-line bg-paper2/70 px-3 py-2.5 text-[0.72rem] leading-relaxed text-muted">
              跟随图片时，页面按 150 DPI 对应图片像素尺寸，并保留 {margin} pt 边距。
            </div>
          )}
          <AdvancedOptions hint="输出文件名">
            <Field label="输出文件名" hint="支持 {name}（取第一张图片的文件名）与 {date}。">
              <input
                className="input"
                value={outName}
                onChange={(e) => setOutName(e.target.value)}
              />
            </Field>
          </AdvancedOptions>
          <div className="flex items-start gap-2 text-[0.72rem] leading-relaxed text-muted">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-jade" />
            JPG 直接无损嵌入；WebP / GIF 与旋转过的照片会在本机重编码为标准格式。
          </div>
        </>
      }
    >
      <Dropzone
        kind="images"
        multiple
        compact
        onFiles={addFiles}
        title="添加图片"
        hint="支持 JPG · PNG · WebP · GIF · BMP，可多选"
      />
      {files.length > 0 ? (
        <>
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[0.76rem] text-muted">
              共 {files.length} 张 · {formatBytes(totalSize)}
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
        disabled={files.length === 0}
        label={files.length > 0 ? `合成 PDF（${files.length} 张图片）` : "合成 PDF"}
      />
      <JobResults toolId="images-to-pdf" />
    </ToolLayout>
  );
}
