import { strToU8, zipSync } from "fflate";

export type XlsxCell =
  | string
  | number
  | boolean
  | null
  | undefined
  | {
      value: string | number | boolean | null | undefined;
      bold?: boolean;
      type?: "string" | "number" | "boolean";
    };

export interface XlsxSheet {
  name: string;
  rows: XlsxCell[][];
  freezeHeader?: boolean;
  columnWidths?: number[];
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // strip control chars that are invalid in XML 1.0
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

function columnName(index: number): string {
  let n = index + 1;
  let name = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function sanitizeSheetName(name: string, used: Set<string>): string {
  let base = (name || "Sheet").replace(/[\[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim();
  if (!base) base = "Sheet";
  base = base.slice(0, 31);
  let candidate = base;
  let i = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${i++})`;
    candidate = base.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function looksNumeric(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 15) return false;
  if (/^0\d/.test(t)) return false; // preserve leading zeros
  if (/^[+-]?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(t)) {
    if (/^[+-]?\d{16,}$/.test(t.replace(/,/g, ""))) return false;
    return true;
  }
  return false;
}

interface NormalizedCell {
  value: string | number | boolean | null;
  type: "string" | "number" | "boolean";
  style: number;
}

function normalizeCell(cell: XlsxCell, rowIndex: number, autoNumber: boolean): NormalizedCell {
  let rawValue: string | number | boolean | null | undefined;
  let bold = false;
  let forcedType: "string" | "number" | "boolean" | undefined;
  if (cell && typeof cell === "object") {
    rawValue = cell.value;
    bold = !!cell.bold;
    forcedType = cell.type;
  } else {
    rawValue = cell;
  }
  const isHeader = rowIndex === 0;
  const style = isHeader || bold ? 1 : 2;
  if (rawValue == null || rawValue === "") {
    return { value: null, type: "string", style };
  }
  if (forcedType === "string") {
    return { value: String(rawValue), type: "string", style: 1 };
  }
  if (forcedType === "number" || typeof rawValue === "number") {
    const n = typeof rawValue === "number" ? rawValue : Number(rawValue);
    if (Number.isFinite(n)) return { value: n, type: "number", style };
    return { value: String(rawValue), type: "string", style };
  }
  if (typeof rawValue === "boolean") return { value: rawValue, type: "boolean", style };
  let text = String(rawValue);
  if (autoNumber && !isHeader && looksNumeric(text)) {
    const n = Number(text.replace(/,/g, ""));
    if (Number.isFinite(n)) return { value: n, type: "number", style };
  }
  // Trim huge cells to Excel's limit
  if (text.length > 32767) text = text.slice(0, 32767);
  return { value: text, type: "string", style };
}

function displayWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 0x2e7f ? 2 : 1;
  return w;
}

function buildSheetXml(sheet: XlsxSheet, autoNumber: boolean): string {
  const widths: number[] = [];
  const normalizedRows: NormalizedCell[][] = sheet.rows.map((row, r) =>
    row.map((cell, c) => {
      const normalized = normalizeCell(cell, r, autoNumber);
      const text = normalized.value == null ? "" : String(normalized.value);
      widths[c] = Math.max(widths[c] || 8, Math.min(60, displayWidth(text) + 2));
      return normalized;
    }),
  );

  const colsXml = widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${sheet.columnWidths?.[i] ?? w}" customWidth="1"/>`)
    .join("");

  const rowsXml = normalizedRows
    .map((row, r) => {
      const cellsXml = row
        .map((cell, c) => {
          if (cell.value == null) return "";
          const ref = `${columnName(c)}${r + 1}`;
          if (cell.type === "number") {
            return `<c r="${ref}" s="${cell.style}"><v>${cell.value}</v></c>`;
          }
          if (cell.type === "boolean") {
            return `<c r="${ref}" s="${cell.style}" t="b"><v>${cell.value ? 1 : 0}</v></c>`;
          }
          const text = escapeXml(String(cell.value));
          return `<c r="${ref}" s="${cell.style}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
        })
        .join("");
      return `<row r="${r + 1}">${cellsXml}</row>`;
    })
    .join("");

  const freeze = sheet.freezeHeader && sheet.rows.length > 0
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>`
    : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;

  const lastCol = columnName(Math.max(0, widths.length - 1));
  const dimension = `<dimension ref="A1:${lastCol}${Math.max(1, normalizedRows.length)}"/>`;

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${dimension}${freeze}${colsXml ? `<cols>${colsXml}</cols>` : ""}<sheetData>${rowsXml}</sheetData></worksheet>`;
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2">
<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>
</fonts>
<fills count="3">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF0EBE0"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFC8BDAB"/></left><right style="thin"><color rgb="FFC8BDAB"/></right><top style="thin"><color rgb="FFC8BDAB"/></top><bottom style="thin"><color rgb="FFC8BDAB"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="3">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/** Build a valid .xlsx workbook (minimal OOXML, inline strings, no external deps). */
export function buildXlsx(sheets: XlsxSheet[], options: { autoNumber?: boolean } = {}): Uint8Array {
  if (sheets.length === 0) throw new Error("no sheets");
  const autoNumber = options.autoNumber ?? true;
  const used = new Set<string>();
  const normalized = sheets.map((sheet) => ({ ...sheet, name: sanitizeSheetName(sheet.name, used) }));
  const files: Record<string, Uint8Array> = {};

  files["[Content_Types].xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${normalized.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("\n")}
</Types>`);

  files["_rels/.rels"] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`);

  files["xl/workbook.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${normalized.map((sheet, i) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>
</workbook>`);

  files["xl/_rels/workbook.xml.rels"] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${normalized.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("\n")}
<Relationship Id="rId${normalized.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`);

  files["xl/styles.xml"] = strToU8(STYLES_XML);
  normalized.forEach((sheet, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(buildSheetXml(sheet, autoNumber));
  });

  return zipSync(files, { level: 6, mtime: new Date("2026-01-01T00:00:00Z") });
}
