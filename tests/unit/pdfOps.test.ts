import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import {
  getPageInfos,
  mergePdfs,
  organizePdf,
  parsePageRange,
  parseRangeGroups,
  readMetadata,
  rotatePdf,
  splitPdf,
  writeMetadata,
} from "../../src/engine/pdfOps";
import { makeTextPdf, pdfText } from "./helpers";

describe("page range parsing", () => {
  it("parses ranges, lists and open-ended ranges", () => {
    expect(parsePageRange("", 5)).toEqual([0, 1, 2, 3, 4]);
    expect(parsePageRange("1-3, 5", 5)).toEqual([0, 1, 2, 4]);
    expect(parsePageRange("3-", 5)).toEqual([2, 3, 4]);
    expect(parsePageRange("—", 5)).toBeTruthy();
    expect(parsePageRange("2-4, 2", 5)).toEqual([1, 2, 3]);
  });

  it("rejects invalid or out-of-range specs", () => {
    expect(() => parsePageRange("0", 3)).toThrow();
    expect(() => parsePageRange("2-9", 3)).toThrow();
    expect(() => parsePageRange("abc", 3)).toThrow();
  });

  it("parses groups separated by comma", () => {
    expect(parseRangeGroups("1-2, 4, 5-6", 6)).toEqual([
      [0, 1],
      [3],
      [4, 5],
    ]);
  });
});

describe("merge / split / organize / rotate", () => {
  it("merges PDFs in order and preserves text", async () => {
    const a = await makeTextPdf(["File A page 1", "File A page 2"]);
    const b = await makeTextPdf(["File B page 1"]);
    const result = await mergePdfs([
      { name: "a.pdf", bytes: a },
      { name: "b.pdf", bytes: b, pages: [0] },
    ]);
    expect(result.pages).toBe(3);
    const doc = await PDFDocument.load(result.bytes);
    expect(doc.getPageCount()).toBe(3);
    const texts = await pdfText(result.bytes);
    expect(texts[0]).toContain("File A page 1");
    expect(texts[2]).toContain("File B page 1");
  });

  it("splits every page, chunks, custom ranges and extract", async () => {
    const src = await makeTextPdf(["P1", "P2", "P3", "P4", "P5"]);
    const every = await splitPdf(src, { mode: "every" });
    expect(every).toHaveLength(5);
    expect(every[2].pageIndices).toEqual([2]);

    const chunks = await splitPdf(src, { mode: "chunks", chunkSize: 2 });
    expect(chunks.map((c) => c.pageIndices)).toEqual([
      [0, 1],
      [2, 3],
      [4],
    ]);

    const ranges = await splitPdf(src, { mode: "ranges", rangeSpec: "1-2, 4-5" });
    expect(ranges).toHaveLength(2);
    expect(ranges[1].pageIndices).toEqual([3, 4]);
    expect((await pdfText(ranges[1].bytes))[0]).toContain("P4");

    const extract = await splitPdf(src, { mode: "extract", rangeSpec: "2, 4-5" });
    expect(extract).toHaveLength(1);
    expect((await pdfText(extract[0].bytes)).join("|")).toContain("P5");
  });

  it("reorders, duplicates and rotates pages", async () => {
    const src = await makeTextPdf(["Alpha", "Beta", "Gamma"]);
    const plan = [
      { source: 0, page: 2, rotation: 90 },
      { source: 0, page: 0 },
      { source: 0, page: 2 },
      { source: 0, page: 1, rotation: 180 },
    ];
    const bytes = await organizePdf([{ bytes: src }], plan);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(4);
    expect(doc.getPage(0).getRotation().angle).toBe(90);
    expect(doc.getPage(3).getRotation().angle).toBe(180);
    const texts = await pdfText(bytes);
    expect(texts[0]).toContain("Gamma");
    expect(texts[1]).toContain("Alpha");
    expect(texts[2]).toContain("Gamma");
    expect(texts[3]).toContain("Beta");
  });

  it("rotates pages and reports page info", async () => {
    const src = await makeTextPdf(["Rotate me"], { width: 300, height: 200 });
    const rotated = await rotatePdf(src, 90, [0]);
    const doc = await PDFDocument.load(rotated);
    expect(doc.getPage(0).getRotation().angle).toBe(90);
    const infos = await getPageInfos(src);
    expect(infos[0]).toMatchObject({ width: 300, height: 200, rotation: 0 });
  });
});

describe("metadata", () => {
  it("reads, writes and strips metadata", async () => {
    const src = await makeTextPdf(["Meta"]);
    const before = await readMetadata(src);
    expect(before.pageCount).toBe(1);
    const written = await writeMetadata(src, {
      title: "测试标题",
      author: "墨方",
      keywords: ["pdf", "local"],
      subject: "subject",
    });
    const meta = await readMetadata(written);
    expect(meta.title).toBe("测试标题");
    expect(meta.author).toBe("墨方");
    expect(meta.keywords).toContain("pdf");
    const stripped = await writeMetadata(written, { stripAll: true, stripXmp: true });
    const after = await readMetadata(stripped);
    expect(after.title).toBe("");
    expect(after.author).toBe("");
  });
});
