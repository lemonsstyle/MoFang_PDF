import { useMemo, useRef, useState } from "react";
import { Image as ImageIcon, Lock, X } from "lucide-react";
import { Dropzone } from "../components/Dropzone";
import { SingleFileRow } from "../components/FileList";
import { JobResults } from "../components/JobResults";
import { AdvancedOptions, ConfigHeading, RunButton, ToolLayout } from "../components/ToolLayout";
import { ColorField, Field, NumberInput, RangeField, Segmented } from "../components/ui";
import { toast } from "../store/toasts";
import { submitTool } from "../store/jobs";
import { TOOL_BY_ID } from "./registry";
import { useStagedFiles } from "./useStagedFiles";

function WatermarkPreview({
  type,
  text,
  color,
  fontSize,
  opacity,
  rotation,
  layout,
  scale,
  imageUrl,
}: {
  type: "text" | "image";
  text: string;
  color: string;
  fontSize: number;
  opacity: number;
  rotation: number;
  layout: "center" | "tile";
  scale: number;
  imageUrl: string | null;
}) {
  const items = useMemo(() => {
    if (layout === "center") return [{ x: 50, y: 50 }];
    const list: { x: number; y: number }[] = [];
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        list.push({ x: 18 + col * 32 + (row % 2 ? 12 : 0), y: 18 + row * 30 });
      }
    }
    return list;
  }, [layout]);

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <span className="text-[0.78rem] font-medium text-ink">效果预览</span>
        <span className="font-mono text-[0.6rem] tracking-wider text-faint">APPROXIMATE · 最终效果以导出为准</span>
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
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            {items.map((item, i) => (
              <div
                key={i}
                className="absolute select-none whitespace-nowrap"
                style={{
                  left: `${item.x}%`,
                  top: `${item.y}%`,
                  transform: `translate(-50%, -50%) rotate(${-rotation}deg)`,
                  opacity,
                }}
              >
                {type === "text" ? (
                  <span
                    className="font-semibold whitespace-nowrap"
                    style={{ color, fontSize: `${Math.max(9, fontSize * 0.34)}px` }}
                  >
                    {text || "水印"}
                  </span>
                ) : imageUrl ? (
                  <img src={imageUrl} alt="" style={{ width: `${scale * 150}px` }} className="max-w-none" />
                ) : (
                  <span className="text-[0.62rem] text-muted">图片</span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function WatermarkTool() {
  const tool = TOOL_BY_ID.watermark;
  const { files, addFiles, removeFile, clearFiles } = useStagedFiles("pdf");
  const [type, setType] = useState<"text" | "image">("text");
  const [text, setText] = useState("机密 · CONFIDENTIAL");
  const [color, setColor] = useState("#808080");
  const [fontSize, setFontSize] = useState(46);
  const [opacity, setOpacity] = useState(0.16);
  const [rotation, setRotation] = useState(30);
  const [layout, setLayout] = useState<"center" | "tile">("tile");
  const [tileGapX, setTileGapX] = useState(220);
  const [tileGapY, setTileGapY] = useState(160);
  const [scale, setScale] = useState(0.35);
  const [imgFile, setImgFile] = useState<File | null>(null);
  const [outName, setOutName] = useState("{name}-水印");
  const imgInputRef = useRef<HTMLInputElement>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const chooseImage = (file: File | null) => {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    if (!file) {
      setImgFile(null);
      setImageUrl(null);
      return;
    }
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      toast({ kind: "info", title: "水印图片仅支持 PNG 或 JPG" });
      return;
    }
    setImgFile(file);
    setImageUrl(URL.createObjectURL(file));
  };

  const handleRun = async () => {
    if (type === "text" && !text.trim()) {
      toast({ kind: "info", title: "请输入水印文字" });
      return;
    }
    if (type === "image" && !imgFile) {
      toast({ kind: "info", title: "请先选择一张 PNG / JPG 水印图片" });
      return;
    }
    setBusy(true);
    try {
      const imageBytes = type === "image" && imgFile ? await imgFile.arrayBuffer() : undefined;
      submitTool({
        toolId: tool.id,
        toolName: tool.name,
        files,
        config: {
          watermarkType: type,
          text: text.trim(),
          imageBytes,
          imageMime: imgFile?.type,
          color,
          fontSize,
          opacity,
          rotation,
          layout,
          tileGapX,
          tileGapY,
          scale,
          outName: outName.trim() || "{name}-水印",
        },
        run: tool.run,
      });
      clearFiles();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ToolLayout
      tool={tool}
      panel={
        <>
          <ConfigHeading title="水印内容" hint="文字水印使用内嵌的 Noto 中文字体子集，导出时按需嵌入实际用到的字形。" />
          <Segmented
            block
            value={type}
            onChange={setType}
            options={[
              { value: "text", label: "文字水印" },
              { value: "image", label: "图片水印" },
            ]}
          />
          {type === "text" ? (
            <>
              <Field label="水印文字">
                <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="例如：机密 / DRAFT" />
              </Field>
              <ColorField label="文字颜色" value={color} onChange={setColor} />
              <RangeField
                label="字号"
                value={fontSize}
                min={12}
                max={160}
                step={2}
                onChange={setFontSize}
                display={(v) => `${v} pt`}
              />
            </>
          ) : (
            <>
              <div>
                <div className="field-label">
                  <span>水印图片</span>
                </div>
                <input
                  ref={imgInputRef}
                  type="file"
                  accept="image/png,image/jpeg"
                  className="hidden"
                  onChange={(e) => chooseImage(e.target.files?.[0] || null)}
                />
                {imgFile ? (
                  <div className="flex items-center gap-2.5 rounded-lg border border-line bg-paper2 px-3 py-2">
                    {imageUrl ? <img src={imageUrl} alt="" className="h-8 w-8 rounded border border-line object-contain bg-panel" /> : null}
                    <span className="min-w-0 flex-1 truncate text-[0.76rem] text-ink2">{imgFile.name}</span>
                    <button type="button" className="text-faint hover:text-danger" onClick={() => chooseImage(null)} aria-label="移除水印图片">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => imgInputRef.current?.click()}
                    className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-linestrong bg-paper px-3 py-3 text-[0.76rem] text-muted transition hover:border-accent hover:text-accent"
                  >
                    <ImageIcon className="h-3.5 w-3.5" />
                    选择 PNG / JPG 图片
                  </button>
                )}
              </div>
              <RangeField
                label="图片宽度占比"
                value={scale}
                min={0.05}
                max={1}
                step={0.01}
                onChange={setScale}
                display={(v) => `${Math.round(v * 100)}%`}
                hint="相对页面较短边的宽度比例。"
              />
            </>
          )}

          <div className="divider" />
          <ConfigHeading title="布局与透明度" />
          <Field label="排布方式">
            <Segmented
              block
              value={layout}
              onChange={setLayout}
              options={[
                { value: "center", label: "居中单个" },
                { value: "tile", label: "平铺" },
              ]}
            />
          </Field>
          <RangeField
            label="不透明度"
            value={opacity}
            min={0.02}
            max={0.8}
            step={0.01}
            onChange={setOpacity}
            display={(v) => `${Math.round(v * 100)}%`}
          />
          <RangeField
            label="旋转角度"
            value={rotation}
            min={-90}
            max={90}
            step={5}
            onChange={setRotation}
            display={(v) => `${v}°`}
            hint="正值向上倾斜（逆时针），与常见斜向水印一致。"
          />
          {layout === "tile" ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="横向间距">
                <NumberInput value={tileGapX} onChange={setTileGapX} min={80} max={800} step={10} suffix="pt" />
              </Field>
              <Field label="纵向间距">
                <NumberInput value={tileGapY} onChange={setTileGapY} min={60} max={800} step={10} suffix="pt" />
              </Field>
            </div>
          ) : null}
          <AdvancedOptions hint="输出文件名">
            <Field label="输出文件名">
              <input className="input" value={outName} onChange={(e) => setOutName(e.target.value)} />
            </Field>
          </AdvancedOptions>
          <div className="flex items-start gap-2 text-[0.72rem] leading-relaxed text-muted">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-jade" />
            水印以矢量文字与图片形式写入，不降低原文档清晰度。
          </div>
        </>
      }
    >
      <Dropzone kind="pdf" compact onFiles={addFiles} title="添加需要加水印的 PDF" />
      {files[0] ? <SingleFileRow file={files[0]} onRemove={() => removeFile(0)} /> : null}
      {files[0] ? (
        <WatermarkPreview
          type={type}
          text={text}
          color={color}
          fontSize={fontSize}
          opacity={opacity}
          rotation={rotation}
          layout={layout}
          scale={scale}
          imageUrl={imageUrl}
        />
      ) : null}
      <RunButton onClick={() => void handleRun()} disabled={files.length === 0 || busy} running={busy} label="添加水印" />
      <JobResults toolId="watermark" />
    </ToolLayout>
  );
}
