import {
  PDFButton,
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFOptionList,
  PDFRadioGroup,
  PDFSignature,
  PDFTextField,
  rgb,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { AppError } from "../lib/rpc";
import type { TextBounds } from "../lib/types";
import { loadPdf, savePdf } from "./pdfOps";
import {
  drawViewText,
  getPageGeometry,
  userToViewport,
  viewToUser,
  viewportToUser,
  type PageGeometry,
} from "./pageGeometry";
import type { TextEditFontKey } from "./textEdit";

export type FormFieldType =
  | "text"
  | "checkbox"
  | "dropdown"
  | "optionlist"
  | "radio"
  | "button"
  | "signature"
  | "unknown";

export interface FormFieldInfo {
  name: string;
  type: FormFieldType;
  pageIndex: number;
  /** Bounds in PDF.js viewport coordinates (scale 1, y down). */
  rect: TextBounds;
  options?: string[];
  value?: string | boolean | string[];
  readOnly: boolean;
  required: boolean;
  multiline?: boolean;
  maxLength?: number;
}

export interface FormPageInfo {
  width: number; // viewport width (scale 1)
  height: number;
  rotation: number;
  userWidth: number;
  userHeight: number;
}

export interface FormInspection {
  fields: FormFieldInfo[];
  pages: FormPageInfo[];
  hasForm: boolean;
}

function geometryToInfo(g: PageGeometry): FormPageInfo {
  return {
    width: g.viewWidth,
    height: g.viewHeight,
    rotation: g.rotation,
    userWidth: g.userWidth,
    userHeight: g.userHeight,
  };
}

function widgetToViewportRect(g: PageGeometry, rect: { x: number; y: number; width: number; height: number }): TextBounds {
  const pts = [
    userToViewport(g, rect.x, rect.y),
    userToViewport(g, rect.x + rect.width, rect.y),
    userToViewport(g, rect.x + rect.width, rect.y + rect.height),
    userToViewport(g, rect.x, rect.y + rect.height),
  ];
  return {
    x0: Math.min(...pts.map((p) => p.x)),
    y0: Math.min(...pts.map((p) => p.y)),
    x1: Math.max(...pts.map((p) => p.x)),
    y1: Math.max(...pts.map((p) => p.y)),
  };
}

function viewportRectToUserRect(g: PageGeometry, rect: TextBounds): { x: number; y: number; width: number; height: number } {
  const pts = [
    viewportToUser(g, rect.x0, rect.y0),
    viewportToUser(g, rect.x1, rect.y0),
    viewportToUser(g, rect.x1, rect.y1),
    viewportToUser(g, rect.x0, rect.y1),
  ];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function fieldTypeOf(field: unknown): FormFieldType {
  if (field instanceof PDFTextField) return "text";
  if (field instanceof PDFCheckBox) return "checkbox";
  if (field instanceof PDFDropdown) return "dropdown";
  if (field instanceof PDFOptionList) return "optionlist";
  if (field instanceof PDFRadioGroup) return "radio";
  if (field instanceof PDFButton) return "button";
  if (field instanceof PDFSignature) return "signature";
  return "unknown";
}

export async function inspectForm(bytes: Uint8Array): Promise<FormInspection> {
  const doc = await loadPdf(bytes);
  const pages = doc.getPages();
  const geometries = pages.map((p) => getPageGeometry(p));
  const form = doc.getForm();
  let fields: any[] = [];
  try {
    fields = form.getFields();
  } catch {
    fields = [];
  }
  const result: FormFieldInfo[] = [];

  for (const field of fields) {
    const type = fieldTypeOf(field);
    const widgets = field.acroField.getWidgets();
    let value: string | boolean | string[] | undefined;
    let options: string[] | undefined;
    try {
      if (type === "text") {
        value = field.getText() ?? "";
      } else if (type === "checkbox") {
        value = field.isChecked();
      } else if (type === "dropdown") {
        options = field.getOptions();
        const selected = field.getSelected();
        value = selected?.[0] ?? "";
      } else if (type === "optionlist") {
        options = field.getOptions();
        value = field.getSelected();
      } else if (type === "radio") {
        options = field.getOptions();
        value = field.getSelected() ?? "";
      }
    } catch {
      // ignore malformed field values
    }
    for (const widget of widgets) {
      const pageRef = (widget as any).P?.();
      const pageIndex = pageRef ? pages.findIndex((p) => p.ref === pageRef) : -1;
      if (pageIndex < 0) continue;
      const rect = widget.getRectangle();
      const g = geometries[pageIndex];
      result.push({
        name: field.getName(),
        type,
        pageIndex,
        rect: widgetToViewportRect(g, rect),
        options,
        value,
        readOnly: typeof field.isReadOnly === "function" ? field.isReadOnly() : false,
        required: typeof field.isRequired === "function" ? field.isRequired() : false,
        multiline: type === "text" ? field.isMultiline?.() : undefined,
        maxLength: type === "text" ? field.getMaxLength?.() ?? undefined : undefined,
      });
    }
  }

  return {
    fields: result,
    pages: geometries.map(geometryToInfo),
    hasForm: result.length > 0,
  };
}

export type FieldValue = string | boolean | string[];

export interface StampItem {
  id: string;
  pageIndex: number;
  type: "signature" | "text";
  /** Bounds in PDF.js viewport coordinates. */
  rect: TextBounds;
  imageBytes?: Uint8Array;
  imageMime?: string;
  text?: string;
  fontKey?: TextEditFontKey;
  fontSize?: number;
  color?: { r: number; g: number; b: number };
}

export interface FillAndSignOptions {
  fieldValues?: Record<string, FieldValue>;
  flatten?: boolean;
  stamps?: StampItem[];
  fontBytes?: Partial<Record<TextEditFontKey, Uint8Array>>;
}

export async function applyFillAndSign(
  pdfBytes: Uint8Array,
  options: FillAndSignOptions,
): Promise<{ bytes: Uint8Array; filled: number; stamped: number }> {
  const doc = await loadPdf(pdfBytes);
  doc.registerFontkit(fontkit);
  const form = doc.getForm();
  let filled = 0;
  let customFont: PDFFont | undefined;
  const fontBytes = options.fontBytes || {};
  const embeddedFonts = new Map<TextEditFontKey, PDFFont>();
  const getFont = async (key: TextEditFontKey): Promise<PDFFont> => {
    if (embeddedFonts.has(key)) return embeddedFonts.get(key)!;
    const bytes = fontBytes[key] || fontBytes.sans || fontBytes["sans-bold"];
    if (!bytes) throw new AppError("缺少可嵌入的字体资源。", "FONT_MISSING");
    const font = await doc.embedFont(bytes, { subset: false });
    embeddedFonts.set(key, font);
    return font;
  };

  const values = options.fieldValues || {};
  for (const [name, value] of Object.entries(values)) {
    let field: any;
    try {
      field = form.getField(name);
    } catch {
      continue;
    }
    try {
      if (field instanceof PDFTextField) {
        const text = typeof value === "string" ? value : Array.isArray(value) ? value.join(" ") : "";
        if (text) field.setText(text);
        else field.setText(undefined);
        filled++;
      } else if (field instanceof PDFCheckBox) {
        if (value === true || value === "true" || value === "on") field.check();
        else field.uncheck();
        filled++;
      } else if (field instanceof PDFDropdown) {
        const v = Array.isArray(value) ? value[0] : typeof value === "string" ? value : "";
        const current = field.getSelected();
        if (v) field.select(v);
        else if (current?.length) field.clear();
        filled++;
      } else if (field instanceof PDFRadioGroup) {
        if (typeof value === "string" && value) field.select(value);
        filled++;
      } else if (field instanceof PDFOptionList) {
        const selected = Array.isArray(value) ? value : typeof value === "string" && value ? [value] : [];
        if (selected.length) field.select(selected);
        else field.clear();
        filled++;
      }
    } catch (error) {
      throw new AppError(`无法填写「${name}」：${error instanceof Error ? error.message : "字段值无效"}`, "FORM_FILL");
    }
  }

  // Update appearances with a CJK-capable font when fields were filled.
  if (filled > 0) {
    try {
      if (fontBytes.sans || fontBytes["sans-bold"]) {
        customFont = await getFont(fontBytes.sans ? "sans" : "sans-bold");
        form.updateFieldAppearances(customFont);
      } else {
        form.updateFieldAppearances();
      }
    } catch {
      // Some forms have broken fields; keep whatever appearances were updated.
    }
  }

  // Stamp signatures / text
  let stamped = 0;
  const pages = doc.getPages();
  const geometries = pages.map((p) => getPageGeometry(p));
  const embeddedImages = new Map<string, any>();

  for (const stamp of options.stamps || []) {
    const page = pages[stamp.pageIndex];
    if (!page) continue;
    const g = geometries[stamp.pageIndex];
    if (stamp.type === "signature" && stamp.imageBytes) {
      const cacheKey = `${stamp.imageMime || "image/png"}:${stamp.imageBytes.byteLength}`;
      let image = embeddedImages.get(cacheKey);
      if (!image) {
        if (stamp.imageMime === "image/jpeg") image = await doc.embedJpg(stamp.imageBytes);
        else image = await doc.embedPng(stamp.imageBytes);
        embeddedImages.set(cacheKey, image);
      }
      const r = viewportRectToUserRect(g, stamp.rect);
      page.drawImage(image, { x: r.x, y: r.y, width: r.width, height: r.height, opacity: 1 });
      stamped++;
    } else if (stamp.type === "text" && stamp.text) {
      const key = stamp.fontKey || "sans";
      const font = await getFont(key);
      const fontSize = stamp.fontSize || Math.max(6, (stamp.rect.y1 - stamp.rect.y0) * 0.72);
      const color = stamp.color || { r: 0.1, g: 0.1, b: 0.1 };
      // Fit text to box width if needed
      let size = fontSize;
      const boxWidth = stamp.rect.x1 - stamp.rect.x0;
      const width = font.widthOfTextAtSize(stamp.text, size);
      if (width > boxWidth && width > 0) size = Math.max(4, (size * boxWidth) / width);
      const baselineViewY = stamp.rect.y1 - size * 0.85;
      drawViewText(page, g, {
        text: stamp.text,
        font,
        size,
        color,
        opacity: 1,
        x: stamp.rect.x0,
        y: g.viewHeight - baselineViewY,
      });
      stamped++;
    }
  }

  if (options.flatten) {
    try {
      form.flatten({ updateFieldAppearances: !customFont });
    } catch {
      try {
        form.flatten();
      } catch {
        // ignore
      }
    }
  }

  return { bytes: await savePdf(doc), filled, stamped };
}
