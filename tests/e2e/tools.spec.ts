import { expect, test } from "@playwright/test";
import { readFileSync, statSync } from "node:fs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { unzipSync, strFromU8 } from "fflate";
import {
  downloadFirstJob,
  fixture,
  openTool,
  pngSize,
  uploadFiles,
  waitForFirstJobDone,
} from "./utils";

test.describe("整理与转换工具", () => {
  test("合并 PDF：按顺序拼装并保留文本", async ({ page }) => {
    await openTool(page, "merge");
    await uploadFiles(page, ["simple-a.pdf", "simple-b.pdf"]);
    await expect(page.getByText("共 2 份")).toBeVisible();
    await page.getByRole("button", { name: /合并 2 份 PDF/ }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已合并 2 份文档，共 3 页");
    const { filePath, suggestedName } = await downloadFirstJob(page, "single");
    expect(suggestedName).toBe("合并文档.pdf");
    const bytes = new Uint8Array(readFileSync(filePath));
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(3);
    const { pdfText } = await import("../unit/helpers");
    const texts = await pdfText(bytes);
    expect(texts[0]).toContain("Simple A — Page 1");
    expect(texts[1]).toContain("Simple A — Page 2");
    expect(texts[2]).toContain("Simple B — Only Page");
  });

  test("拆分 PDF：按组拆分并打包下载", async ({ page }) => {
    await openTool(page, "split");
    await uploadFiles(page, ["report-en.pdf"]);
    await page.getByRole("tab", { name: "按组" }).click();
    await page.getByPlaceholder("1-3, 4, 5-8").fill("1-2, 3");
    await page.getByRole("button", { name: "开始拆分" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已拆分为 2 个 PDF 文件");
    const { filePath } = await downloadFirstJob(page, "zip");
    const files = unzipSync(new Uint8Array(readFileSync(filePath)));
    const names = Object.keys(files).sort();
    expect(names).toEqual(["report-en-p1-2.pdf", "report-en-p3.pdf"]);
    const first = await PDFDocument.load(files["report-en-p1-2.pdf"]);
    const second = await PDFDocument.load(files["report-en-p3.pdf"]);
    expect(first.getPageCount()).toBe(2);
    expect(second.getPageCount()).toBe(1);
  });

  test("PDF 转 PNG：按 DPI 渲染并显示缩略图", async ({ page }) => {
    await openTool(page, "pdf-to-images");
    await uploadFiles(page, ["simple-a.pdf"]);
    await page.getByRole("button", { name: "渲染为图片" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已导出 2 张 PNG 图片");
    await expect(article.locator("img").first()).toBeVisible();
    const { filePath } = await downloadFirstJob(page, "zip");
    const files = unzipSync(new Uint8Array(readFileSync(filePath)));
    const names = Object.keys(files).sort();
    expect(names).toEqual(["simple-a-p1.png", "simple-a-p2.png"]);
    const size = pngSize(files["simple-a-p1.png"]);
    expect(size.width).toBeGreaterThan(850);
    expect(size.width).toBeLessThan(900);
    expect(size.height).toBeGreaterThan(640);
    expect(size.height).toBeLessThan(690);
  });

  test("图片转 PDF：A4 页面与两页输出", async ({ page }) => {
    await openTool(page, "images-to-pdf");
    await uploadFiles(page, ["photo-1.jpg", "photo-2.png"]);
    await expect(page.getByText("共 2 张")).toBeVisible();
    await page.getByRole("button", { name: /合成 PDF（2 张图片）/ }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已将 2 张图片合成 2 页 PDF");
    const { filePath, suggestedName } = await downloadFirstJob(page, "single");
    expect(suggestedName).toBe("photo-1-图片合并.pdf");
    const doc = await PDFDocument.load(new Uint8Array(readFileSync(filePath)));
    expect(doc.getPageCount()).toBe(2);
    const first = doc.getPage(0).getSize();
    const second = doc.getPage(1).getSize();
    // landscape photo → landscape page, portrait PNG → portrait page
    expect(first.width).toBeCloseTo(841.89, 0);
    expect(first.height).toBeCloseTo(595.28, 0);
    expect(second.width).toBeCloseTo(595.28, 0);
    expect(second.height).toBeCloseTo(841.89, 0);
  });

  test("PDF 转文本：保留分栏顺序与页码标记", async ({ page }) => {
    await openTool(page, "pdf-to-txt");
    await uploadFiles(page, ["report-en.pdf"]);
    await page.getByRole("button", { name: "提取为 TXT" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已提取 3 页文本");
    const { filePath } = await downloadFirstJob(page, "single");
    const text = readFileSync(filePath, "utf8");
    expect(text).toContain("── 第 1 页 ──");
    expect(text).toContain("Quarterly Operations Report");
    expect(text).toContain("North America");
    const leftIndex = text.indexOf("The operations team");
    const rightIndex = text.indexOf("Looking ahead");
    expect(leftIndex).toBeGreaterThan(0);
    expect(rightIndex).toBeGreaterThan(leftIndex);
  });

  test("PDF 转 Word：重建表格结构", async ({ page }) => {
    await openTool(page, "pdf-to-docx");
    await uploadFiles(page, ["report-en.pdf"]);
    await page.getByRole("button", { name: "转换为 Word 文档" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已重建为 Word 文档");
    await expect(article).toContainText("表格");
    const { filePath, suggestedName } = await downloadFirstJob(page, "single");
    expect(suggestedName).toBe("report-en.docx");
    const files = unzipSync(new Uint8Array(readFileSync(filePath)));
    const xml = strFromU8(files["word/document.xml"]);
    expect(xml).toContain("Quarterly Operations Report");
    expect(xml).toContain("North America");
    expect(xml).toContain("<w:tbl");
  });

  test("PDF 转 Excel：识别表格并导出数值单元格", async ({ page }) => {
    await openTool(page, "pdf-to-xlsx");
    await uploadFiles(page, ["report-en.pdf"]);
    await page.getByRole("button", { name: "识别并导出 Excel" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已识别并重建");
    await expect(article).toContainText("North America");
    const { filePath, suggestedName } = await downloadFirstJob(page, "single");
    expect(suggestedName).toBe("report-en.xlsx");
    const files = unzipSync(new Uint8Array(readFileSync(filePath)));
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
    expect(sheet).toContain("Region");
    expect(sheet).toContain("North America");
    expect(sheet).toContain("<v>1240.5</v>");
    const workbook = strFromU8(files["xl/workbook.xml"]);
    expect(workbook).toContain("P1 表1");
  });

  test("压缩 PDF：智能重编码图片并保留文字", async ({ page }) => {
    await openTool(page, "compress");
    await uploadFiles(page, ["image-heavy.pdf"]);
    const before = statSync(fixture("image-heavy.pdf")).size;
    await page.getByRole("button", { name: "开始压缩" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("智能压缩");
    await expect(article).toContainText("重新编码");
    const { filePath } = await downloadFirstJob(page, "single");
    const after = statSync(filePath).size;
    expect(after).toBeLessThan(before * 0.5);
    const bytes = new Uint8Array(readFileSync(filePath));
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(2);
    const { pdfText } = await import("../unit/helpers");
    const texts = await pdfText(bytes);
    expect(texts[0]).toContain("Image Heavy Report");
  });

  test("压缩 PDF：极限栅格化并如实提示文字丢失", async ({ page }) => {
    await openTool(page, "compress");
    await uploadFiles(page, ["image-heavy.pdf"]);
    await page.getByRole("tab", { name: "极限" }).click();
    await page.getByRole("button", { name: "开始压缩" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("栅格化");
    await expect(article).toContainText("文字将不可选择");
    const { filePath } = await downloadFirstJob(page, "single");
    const bytes = new Uint8Array(readFileSync(filePath));
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(statSync(filePath).size).toBeLessThan(statSync(fixture("image-heavy.pdf")).size * 0.5);
  });

  test("添加水印：中文与英文平铺水印", async ({ page }) => {
    await openTool(page, "watermark");
    await uploadFiles(page, ["report-en.pdf"]);
    await expect(page.getByText("效果预览")).toBeVisible();
    await page.getByRole("button", { name: "添加水印" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已为 3 页添加水印");
    const { filePath, suggestedName } = await downloadFirstJob(page, "single");
    expect(suggestedName).toBe("report-en-水印.pdf");
    const bytes = new Uint8Array(readFileSync(filePath));
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(3);
    const { pdfText } = await import("../unit/helpers");
    const texts = await pdfText(bytes);
    expect(texts[0]).toContain("CONFIDENTIAL");
    expect(texts[0]).toContain("机密");
  });

  test("添加页码：中文格式并跳过首页", async ({ page }) => {
    await openTool(page, "page-numbers");
    await uploadFiles(page, ["report-en.pdf"]);
    await page.locator("select").selectOption({ label: "第 N 页 / 共 M 页" });
    await page.getByRole("switch").click();
    await expect(page.getByText("页码位置预览")).toBeVisible();
    await page.getByRole("button", { name: "添加页码" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已为 2 页添加页码");
    const { filePath } = await downloadFirstJob(page, "single");
    const bytes = new Uint8Array(readFileSync(filePath));
    const { pdfText } = await import("../unit/helpers");
    const texts = await pdfText(bytes);
    expect(texts[0]).not.toContain("第 1 页");
    expect(texts[1]).toContain("第 1 页 / 共 3 页");
    expect(texts[2]).toContain("第 2 页 / 共 3 页");
  });

  test("元数据：读取并修改标题与作者", async ({ page }) => {
    await openTool(page, "metadata");
    await uploadFiles(page, ["metadata-rich.pdf"]);
    const titleInput = page.getByLabel("标题 Title");
    await expect(titleInput).toHaveValue("年度归档文件");
    await titleInput.fill("新标题 2027");
    await page.getByLabel("作者 Author").fill("新作者");
    await page.getByRole("button", { name: "保存修改后的 PDF" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已更新文档元数据");
    const { filePath } = await downloadFirstJob(page, "single");
    const doc = await PDFDocument.load(new Uint8Array(readFileSync(filePath)));
    expect(doc.getTitle()).toBe("新标题 2027");
    expect(doc.getAuthor()).toBe("新作者");
    expect(doc.getKeywords()).toContain("archive");
  });

  test("OCR：本机识别扫描件为文本", async ({ page }) => {
    await openTool(page, "ocr");
    await uploadFiles(page, ["scanned-en.pdf"]);
    await page.getByRole("tab", { name: "英文" }).click();
    await page.getByRole("button", { name: "开始 OCR 识别" }).click();
    const article = await waitForFirstJobDone(page, 140_000);
    await expect(article).toContainText("本机 OCR 完成");
    const { filePath, suggestedName } = await downloadFirstJob(page, "single");
    expect(suggestedName).toBe("scanned-en-OCR.txt");
    const text = readFileSync(filePath, "utf8").toUpperCase();
    expect(text).toContain("INVOICE");
    expect(text).toContain("1280.50");
    expect(text).toContain("PAID IN FULL");
  });

  test("历史记录：刷新页面后仍可离线重新下载结果", async ({ page }) => {
    await openTool(page, "pdf-to-txt");
    await uploadFiles(page, ["simple-a.pdf"]);
    await page.getByRole("button", { name: "提取为 TXT" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已提取 2 页文本");

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("h1")).toContainText("PDF 转文本");
    const historyArticle = page.locator("article").first();
    await expect(historyArticle).toContainText("历史");
    await expect(historyArticle).toContainText("已提取 2 页文本");
    const { filePath } = await downloadFirstJob(page, "single");
    const text = readFileSync(filePath, "utf8");
    expect(text).toContain("Simple A — Page 1");
  });

  test("PDF 转 Word：勾选扫描页自动 OCR 后重建可编辑文字", async ({ page }) => {
    await openTool(page, "pdf-to-docx");
    await uploadFiles(page, ["scanned-en.pdf"]);
    await page.getByRole("switch", { name: /扫描页自动 OCR/ }).click();
    await page.getByRole("button", { name: "转换为 Word 文档" }).click();
    const article = await waitForFirstJobDone(page, 140_000);
    await expect(article).toContainText("已重建为 Word 文档");
    await expect(article).toContainText("OCR 识别");
    const { filePath } = await downloadFirstJob(page, "single");
    const files = unzipSync(new Uint8Array(readFileSync(filePath)));
    const xml = strFromU8(files["word/document.xml"]).toUpperCase();
    expect(xml).toContain("INVOICE");
    expect(xml).toContain("PAID IN FULL");
  });

  test("OCR：中英双语模式识别中文扫描件", async ({ page }) => {
    await openTool(page, "ocr");
    await uploadFiles(page, ["scanned-zh.pdf"]);
    await page.getByRole("button", { name: "开始 OCR 识别" }).click();
    const article = await waitForFirstJobDone(page, 140_000);
    await expect(article).toContainText("中文 + 英文");
    const { filePath } = await downloadFirstJob(page, "single");
    const text = readFileSync(filePath, "utf8");
    expect(text).toContain("20261230");
    expect(text).toContain("1280.50");
    expect(text).toMatch(/已\s*付款/);
  });

  test("任务记录：删除后可撤销恢复", async ({ page }) => {
    await openTool(page, "pdf-to-txt");
    await uploadFiles(page, ["simple-a.pdf"]);
    await page.getByRole("button", { name: "提取为 TXT" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已提取 2 页文本");
    await article.getByRole("button", { name: "删除任务" }).click();
    await expect(page.locator("article")).toHaveCount(0);
    await expect(page.getByText("已删除任务记录")).toBeVisible();
    await page.getByRole("button", { name: "撤销" }).click();
    const restored = page.locator("article").first();
    await expect(restored).toContainText("已提取 2 页文本");
    await expect(restored.getByRole("button", { name: /下载结果/ })).toBeVisible();
  });
});
