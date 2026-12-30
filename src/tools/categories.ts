import type { ToolCategory } from "../lib/types";

export const CATEGORIES: { id: ToolCategory; label: string; en: string; description: string }[] = [
  { id: "organize", label: "整理", en: "ARRANGE", description: "合并、拆分与重排页面" },
  { id: "convert", label: "转换", en: "CONVERT", description: "图片、文本、Word、Excel 与 OCR" },
  { id: "enhance", label: "增强", en: "ENHANCE", description: "压缩、水印、页码与元数据" },
  { id: "edit", label: "编辑", en: "EDIT", description: "直接改写文字、填写表单与签名" },
];

export const CATEGORY_LABELS: Record<ToolCategory, string> = {
  organize: "整理",
  convert: "转换",
  enhance: "增强",
  edit: "编辑",
};
