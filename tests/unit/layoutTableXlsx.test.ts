import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import type { PageTextData, PageTextItem, TextRunStyleInfo } from "../../src/lib/types";
import {
  buildLineSegments,
  detectColumnSplit,
  extractPlainText,
  orderSegments,
  pageToText,
  segmentsToParagraphs,
  splitSegmentByRunStyles,
} from "../../src/engine/textLayout";
import { extractTablesFromPage, textRowsFromPages } from "../../src/engine/tableExtract";
import { buildXlsx } from "../../src/engine/xlsxWriter";

function item(
  str: string,
  x: number,
  baseline: number,
  fontSize = 12,
  width?: number,
  fontName = "g_f1",
): PageTextItem {
  return {
    str,
    x,
    y: baseline,
    width: width ?? str.length * fontSize * 0.55,
    height: fontSize,
    fontSize,
    fontName,
  };
}

const styles = {
  g_f1: { fontFamily: "sans-serif" },
  g_bold: { fontFamily: "sans-serif-bold" },
};

describe("text layout", () => {
  it("merges items on the same baseline and splits wide gaps", () => {
    const page: PageTextData = {
      pageNumber: 0,
      width: 600,
      height: 800,
      rotation: 0,
      styles,
      viewportTransform: [1, 0, 0, -1, 0, 800],
      items: [
        item("Hello", 50, 100, 12),
        item("World", 50 + 12 * 0.55 * 5 + 3, 100, 12),
        item("Right column", 360, 100, 12),
        item("Second line", 50, 118, 12),
      ],
    };
    const segments = buildLineSegments(page);
    expect(segments).toHaveLength(3);
    expect(segments[0].text).toBe("Hello World");
    expect(segments.some((s) => s.text === "Right column")).toBe(true);
  });

  it("splits adjacent fields at real colour boundaries without splitting same-style text", () => {
    const page: PageTextData = {
      pageNumber: 0,
      width: 300,
      height: 200,
      rotation: 0,
      styles,
      viewportTransform: [1, 0, 0, -1, 0, 200],
      items: [item("A", 50, 100, 12, 10), item("B", 60, 100, 12, 10)],
    };
    const merged = buildLineSegments(page)[0];
    const run = (id: string, text: string, x0: number, color: { r: number; g: number; b: number }): TextRunStyleInfo => ({
      id,
      text,
      baseFont: "SameFont",
      flags: 0,
      bold: false,
      italic: false,
      serif: false,
      color,
      fontSize: 12,
      angle: 0,
      bounds: { x0, y0: 90, x1: x0 + 10, y1: 102 },
      baseline: { x: x0, y: 100 },
    });
    const red = { r: 1, g: 0, b: 0 };
    const blue = { r: 0, g: 0, b: 1 };
    const parts = splitSegmentByRunStyles(merged, [run("a", "A", 50, red), run("b", "B", 60, blue)]);
    expect(parts.map((part) => part.segment.text)).toEqual(["A", "B"]);
    expect(parts.map((part) => part.style?.color)).toEqual([red, blue]);
    expect(parts.map((part) => part.style?.runIds)).toEqual([["a"], ["b"]]);
    expect(splitSegmentByRunStyles(merged, [run("a", "A", 50, blue), run("b", "B", 60, blue)])).toHaveLength(1);
  });

  it("preserves explicit whitespace without adding duplicate spaces", () => {
    const page: PageTextData = {
      pageNumber: 0,
      width: 600,
      height: 800,
      rotation: 0,
      styles,
      viewportTransform: [1, 0, 0, -1, 0, 800],
      items: [
        item("Hello", 50, 100, 12, 32),
        item(" ", 82, 100, 12, 3),
        item(" World", 85, 100, 12, 38),
        item("again", 130, 100, 12, 30),
      ],
    };
    expect(buildLineSegments(page)[0].text).toBe("Hello World again");
  });

  it("orders two-column text left before right", () => {
    const items: PageTextItem[] = [];
    for (let i = 0; i < 5; i++) {
      items.push(item(`Left ${i}`, 40, 80 + i * 18, 12, 80));
      items.push(item(`Right ${i}`, 330, 80 + i * 18, 12, 90));
    }
    const page: PageTextData = {
      pageNumber: 0,
      width: 600,
      height: 800,
      rotation: 0,
      styles,
      viewportTransform: [1, 0, 0, -1, 0, 800],
      items,
    };
    const segments = buildLineSegments(page);
    expect(detectColumnSplit(segments, 600).hasColumns).toBe(true);
    const { ordered, columns } = orderSegments(segments, 600);
    expect(columns).toBe(2);
    expect(ordered.slice(0, 5).every((s) => s.text.startsWith("Left"))).toBe(true);
    expect(ordered.slice(5).every((s) => s.text.startsWith("Right"))).toBe(true);
  });

  it("merges paragraph lines and joins hyphenation/CJK", () => {
    const page: PageTextData = {
      pageNumber: 0,
      width: 600,
      height: 800,
      rotation: 0,
      styles,
      viewportTransform: [1, 0, 0, -1, 0, 800],
      items: [
        item("This is a para-", 50, 100, 12, 120),
        item("graph split across lines.", 50, 116, 12, 170),
        item("中文第一行", 50, 134, 12, 60),
        item("中文第二行", 50, 150, 12, 60),
        item("Second paragraph.", 50, 190, 12, 120),
      ],
    };
    const summary = pageToText(page);
    expect(summary.paragraphs).toHaveLength(2);
    expect(summary.paragraphs[0]).toContain("This is a paragraph split across lines.");
    expect(summary.paragraphs[0]).toContain("中文第一行中文第二行");
    expect(summary.paragraphs[1]).toBe("Second paragraph.");
    expect(extractPlainText([page])).toContain("Second paragraph.");
  });
});

describe("table extraction", () => {
  it("reconstructs a 3-column table and ignores surrounding prose", () => {
    const items: PageTextItem[] = [
      item("Quarterly report", 50, 40, 18, 150, "g_bold"),
      item("Region", 50, 90, 12, 45, "g_bold"),
      item("Revenue", 220, 90, 12, 50, "g_bold"),
      item("Growth", 360, 90, 12, 45, "g_bold"),
      item("North", 50, 112, 12, 35),
      item("1,240.50", 220, 112, 12, 55),
      item("12.5%", 360, 112, 12, 38),
      item("South", 50, 134, 12, 35),
      item("980", 220, 134, 12, 25),
      item("-3.2%", 360, 134, 12, 38),
      item("East", 50, 156, 12, 30),
      item("2,310", 220, 156, 12, 35),
      item("8.0%", 360, 156, 12, 35),
      item("Notes: figures are provisional.", 50, 200, 12, 190),
    ];
    const page: PageTextData = {
      pageNumber: 0,
      width: 600,
      height: 800,
      rotation: 0,
      styles,
      viewportTransform: [1, 0, 0, -1, 0, 800],
      items,
    };
    const tables = extractTablesFromPage(page);
    expect(tables).toHaveLength(1);
    expect(tables[0].columns).toBe(3);
    expect(tables[0].rows).toEqual([
      ["Region", "Revenue", "Growth"],
      ["North", "1,240.50", "12.5%"],
      ["South", "980", "-3.2%"],
      ["East", "2,310", "8.0%"],
    ]);
    const fallback = textRowsFromPages([page]);
    expect(fallback.some((row) => row[0].includes("Quarterly report"))).toBe(true);
  });

  it("returns nothing for plain prose", () => {
    const page: PageTextData = {
      pageNumber: 0,
      width: 600,
      height: 800,
      rotation: 0,
      styles,
      viewportTransform: [1, 0, 0, -1, 0, 800],
      items: [
        item("A single paragraph sentence that spans the page width and has no columns.", 40, 100, 12, 400),
        item("Another plain line without tabular structure at all.", 40, 120, 12, 300),
      ],
    };
    expect(extractTablesFromPage(page)).toEqual([]);
  });
});

describe("xlsx writer", () => {
  it("creates a valid OOXML zip with inline strings and numbers", () => {
    const bytes = buildXlsx([
      {
        name: "表格 1",
        freezeHeader: true,
        rows: [
          ["名称", "数量", "编号"],
          ["Alpha", "1234.5", "00123"],
          ["<b>&\"x\"</b>", "42", "1234567890123456"],
        ],
      },
      { name: "表格 2", rows: [["A", "B"], ["1", "2"]] },
    ]);
    const files = unzipSync(bytes);
    const names = Object.keys(files);
    expect(names).toContain("xl/workbook.xml");
    expect(names).toContain("xl/worksheets/sheet1.xml");
    expect(names).toContain("xl/worksheets/sheet2.xml");
    expect(names).toContain("xl/styles.xml");
    const workbook = strFromU8(files["xl/workbook.xml"]);
    expect(workbook).toContain('name="表格 1"');
    expect(workbook).toContain('name="表格 2"');
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
    expect(sheet).toContain("&lt;b&gt;&amp;&quot;x&quot;&lt;/b&gt;");
    expect(sheet).toContain('<c r="B2" s="2"><v>1234.5</v></c>');
    // leading zeros and 16+ digit IDs stay as text
    expect(sheet).toContain('t="inlineStr"');
    expect(sheet).toContain(">00123<");
    expect(sheet).toContain(">1234567890123456<");
    expect(sheet).toContain('state="frozen"');
  });
});
