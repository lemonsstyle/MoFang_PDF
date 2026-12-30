import { useState } from "react";
import { Lock } from "lucide-react";
import { Dropzone } from "../components/Dropzone";
import { SingleFileRow } from "../components/FileList";
import { JobResults } from "../components/JobResults";
import { AdvancedOptions, ConfigHeading, RunButton, ToolLayout } from "../components/ToolLayout";
import { ColorField, Field, NumberInput, Toggle, cn } from "../components/ui";
import { submitTool } from "../store/jobs";
import { TOOL_BY_ID } from "./registry";
import { useStagedFiles } from "./useStagedFiles";

type Position = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";

const PRESETS = [
  { label: "1 / N", value: "{n} / {total}" },
  { label: "仅数字", value: "{n}" },
  { label: "第 N 页", value: "第 {n} 页" },
  { label: "第 N 页 / 共 M 页", value: "第 {n} 页 / 共 {total} 页" },
  { label: "Page N of M", value: "Page {n} of {total}" },
];

const POSITIONS: { value: Position; label: string; dot: string }[] = [
  { value: "top-left", label: "左上", dot: "left-1 top-1" },
  { value: "top-center", label: "上中", dot: "left-1/2 top-1 -translate-x-1/2" },
  { value: "top-right", label: "右上", dot: "right-1 top-1" },
  { value: "bottom-left", label: "左下", dot: "left-1 bottom-1" },
  { value: "bottom-center", label: "下中", dot: "left-1/2 bottom-1 -translate-x-1/2" },
  { value: "bottom-right", label: "右下", dot: "right-1 bottom-1" },
];

function PagePreview({ position, format, fontSize, skipFirst }: { position: Position; format: string; fontSize: number; skipFirst: boolean }) {
  const sample = format.replace(/\{n\}|\{page\}/g, skipFirst ? "2" : "1").replace(/\{total\}|\{pages\}/g, "8");
  const posClass: Record<Position, string> = {
    "top-left": "left-3 top-3",
    "top-center": "left-1/2 -translate-x-1/2 top-3",
    "top-right": "right-3 top-3",
    "bottom-left": "left-3 bottom-3",
    "bottom-center": "left-1/2 -translate-x-1/2 bottom-3",
    "bottom-right": "right-3 bottom-3",
  };
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <span className="text-[0.78rem] font-medium text-ink">页码位置预览</span>
        <span className="font-mono text-[0.6rem] tracking-wider text-faint">APPROXIMATE</span>
      </div>
      <div className="flex justify-center bg-paper2/60 px-4 py-5">
        <div className="relative aspect-[1/1.35] w-[190px] overflow-hidden rounded-md border border-line bg-panel shadow-[0_14px_30px_-18px_rgba(0,0,0,0.35)]">
          <div className="space-y-1.5 p-4">
            <div className="h-2 w-1/2 rounded bg-ink/70" />
            <div className="h-1.5 w-full rounded bg-line" />
            <div className="h-1.5 w-11/12 rounded bg-line" />
            <div className="h-1.5 w-4/5 rounded bg-line" />
            <div className="mt-3 h-1.5 w-full rounded bg-line" />
            <div className="h-1.5 w-10/12 rounded bg-line" />
          </div>
          <div
            className={cn("absolute whitespace-nowrap text-ink2", posClass[position])}
            style={{ fontSize: `${Math.max(7, fontSize * 0.62)}px` }}
          >
            {sample}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function PageNumbersTool() {
  const tool = TOOL_BY_ID["page-numbers"];
  const { files, addFiles, removeFile, clearFiles } = useStagedFiles("pdf");
  const [format, setFormat] = useState("{n} / {total}");
  const [position, setPosition] = useState<Position>("bottom-center");
  const [fontSize, setFontSize] = useState(10);
  const [margin, setMargin] = useState(28);
  const [startNumber, setStartNumber] = useState(1);
  const [skipFirst, setSkipFirst] = useState(false);
  const [color, setColor] = useState("#404040");
  const [outName, setOutName] = useState("{name}-页码");

  const presetValue = PRESETS.some((p) => p.value === format) ? format : "";

  const handleRun = () => {
    submitTool({
      toolId: tool.id,
      toolName: tool.name,
      files,
      config: {
        format: format || "{n} / {total}",
        position,
        fontSize,
        margin,
        startNumber: Math.max(1, Math.floor(startNumber || 1)),
        skipFirst,
        color,
        outName: outName.trim() || "{name}-页码",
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
          <ConfigHeading title="编号规则" hint="页码写入原页面内容之上，支持旋转页面与原页面尺寸。" />
          <Field label="格式预设">
            <select className="select" value={presetValue} onChange={(e) => setFormat(e.target.value)}>
              {presetValue === "" ? <option value="" disabled>自定义格式</option> : null}
              {PRESETS.map((preset) => (
                <option key={preset.value} value={preset.value}>
                  {preset.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="格式模板" hint="可用占位符：{n} 当前页码，{total} 总页数；也支持中文与自定义文字。">
            <input className="input font-mono !text-[0.78rem]" value={format} onChange={(e) => setFormat(e.target.value)} />
          </Field>
          <Field label="位置">
            <div className="grid grid-cols-3 gap-1.5">
              {POSITIONS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => setPosition(p.value)}
                  className={cn(
                    "flex flex-col items-center gap-1.5 rounded-lg border px-1.5 py-2 text-[0.68rem] transition",
                    position === p.value
                      ? "border-accent bg-accent/5 text-ink"
                      : "border-line bg-panel text-muted hover:border-linestrong hover:text-ink",
                  )}
                >
                  <span className="relative block h-6 w-5 rounded-sm border border-current/40">
                    <span className={cn("absolute h-1 w-1 rounded-[1px] bg-current", p.dot)} />
                  </span>
                  {p.label}
                </button>
              ))}
            </div>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="字号">
              <NumberInput value={fontSize} onChange={setFontSize} min={6} max={36} suffix="pt" />
            </Field>
            <Field label="边距">
              <NumberInput value={margin} onChange={setMargin} min={6} max={100} suffix="pt" />
            </Field>
          </div>
          <Field label="起始编号">
            <NumberInput value={startNumber} onChange={setStartNumber} min={1} max={9999} />
          </Field>
          <Toggle checked={skipFirst} onChange={setSkipFirst} label="跳过第一页" hint="首页作为封面不显示页码，第二页显示起始编号。" />
          <ColorField label="文字颜色" value={color} onChange={setColor} />
          <AdvancedOptions hint="输出文件名">
            <Field label="输出文件名">
              <input className="input" value={outName} onChange={(e) => setOutName(e.target.value)} />
            </Field>
          </AdvancedOptions>
          <div className="flex items-start gap-2 text-[0.72rem] leading-relaxed text-muted">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-jade" />
            使用内嵌字体写入数字与中文，导出后不依赖阅读器本地字体。
          </div>
        </>
      }
    >
      <Dropzone kind="pdf" compact onFiles={addFiles} title="添加需要加页码的 PDF" />
      {files[0] ? <SingleFileRow file={files[0]} onRemove={() => removeFile(0)} /> : null}
      {files[0] ? (
        <PagePreview position={position} format={format || "{n} / {total}"} fontSize={fontSize} skipFirst={skipFirst} />
      ) : null}
      <RunButton onClick={handleRun} disabled={files.length === 0} label="添加页码" />
      <JobResults toolId="page-numbers" />
    </ToolLayout>
  );
}
