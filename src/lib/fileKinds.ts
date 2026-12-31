export type FileKind = "pdf" | "images" | "pdf-images" | "any";

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp"]);

export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function isImageFile(file: File): boolean {
  return (file.type || "").startsWith("image/") || IMAGE_EXT.has(extOf(file.name));
}

export function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || extOf(file.name) === "pdf";
}

export function acceptsFile(file: File, kind: FileKind): boolean {
  if (kind === "any") return true;
  if (kind === "pdf") return isPdfFile(file);
  if (kind === "images") return isImageFile(file);
  return isPdfFile(file) || isImageFile(file);
}

export function acceptAttr(kind: FileKind): string {
  switch (kind) {
    case "pdf":
      return ".pdf,application/pdf";
    case "images":
      return "image/png,image/jpeg,image/webp,image/gif,image/bmp,.png,.jpg,.jpeg,.webp,.gif,.bmp";
    case "pdf-images":
      return ".pdf,application/pdf,image/png,image/jpeg,image/webp,image/gif,image/bmp";
    default:
      return "";
  }
}

export function kindLabel(kind: FileKind): string {
  switch (kind) {
    case "pdf":
      return "PDF 文件";
    case "images":
      return "图片（JPG / PNG / WebP / GIF）";
    case "pdf-images":
      return "PDF 或图片";
    default:
      return "文件";
  }
}

export function quickToolsFor(files: File[]): string[] {
  if (files.length === 0) return [];
  const pdfs = files.filter(isPdfFile).length;
  const images = files.filter(isImageFile).length;
  if (pdfs > 0 && images === 0) {
    if (pdfs === 1) return ["edit-text", "fill-sign", "pdf-to-docx", "pdf-to-images", "organize", "compress"];
    return ["edit-text", "merge", "pdf-to-images", "compress"];
  }
  if (images > 0 && pdfs === 0) return ["images-to-pdf"];
  if (pdfs > 1) return ["edit-text", "merge", "pdf-to-docx"];
  return ["edit-text", "pdf-to-images", "images-to-pdf"];
}
