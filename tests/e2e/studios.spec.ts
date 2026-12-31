import { expect, test } from "@playwright/test";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { downloadFirstJob, exportTextEdit, openTool, uploadFiles, waitForFirstJobDone } from "./utils";

test.describe("交互工作室", () => {
  test("整理页面：旋转、复制、拖拽重排并导出", async ({ page }) => {
    await openTool(page, "organize");
    await uploadFiles(page, ["simple-a.pdf"]);
    await expect(page.getByText("1 个来源 · 2 页输出")).toBeVisible();
    const cards = page.getByTestId("plan-card");
    await expect(cards).toHaveCount(2);

    // rotate page 1 clockwise
    await page.getByRole("button", { name: "顺时针旋转 90°" }).first().click();
    await expect(cards.first()).toHaveAttribute("data-rotation", "90");

    // drag page 2 in front of page 1 using its grip handle
    const firstBox = await cards.nth(0).boundingBox();
    const secondBox = await cards.nth(1).boundingBox();
    const secondGrip = cards.nth(1).getByRole("button", { name: "拖动第 2 页" });
    const gripBox = await secondGrip.boundingBox();
    if (!firstBox || !secondBox || !gripBox) throw new Error("missing card geometry");
    await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(gripBox.x + gripBox.width / 2 - 20, gripBox.y + gripBox.height / 2, { steps: 4 });
    await page.mouse.move(firstBox.x + firstBox.width / 2, firstBox.y + firstBox.height / 2, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    await expect(cards.first()).toHaveAttribute("data-source-page", "2");
    await expect(cards.nth(1)).toHaveAttribute("data-source-page", "1");

    // duplicate the rotated page (now second) and delete nothing
    await page.getByRole("button", { name: "复制此页" }).nth(1).click();
    await expect(page.getByText("1 个来源 · 3 页输出")).toBeVisible();

    await page.getByRole("button", { name: "导出整理后的 PDF" }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已重新整理为 3 页");
    const { filePath } = await downloadFirstJob(page, "single");
    const bytes = new Uint8Array(readFileSync(filePath));
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(3);
    expect(doc.getPage(0).getRotation().angle).toBe(0);
    expect(doc.getPage(1).getRotation().angle).toBe(90);
    expect(doc.getPage(2).getRotation().angle).toBe(90);
    const { pdfText } = await import("../unit/helpers");
    const texts = await pdfText(bytes);
    expect(texts[0]).toContain("Simple A — Page 2");
    expect(texts[1]).toContain("Simple A — Page 1");
    expect(texts[2]).toContain("Simple A — Page 1");
    // close the auto-opened task drawer
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "任务", exact: true })).toBeHidden();

    // destructive reset asks for confirmation and can be cancelled
    await page.getByRole("button", { name: "重新选择", exact: true }).click();
    await expect(page.getByText("放弃当前整理？")).toBeVisible();
    await page.getByRole("button", { name: "取消" }).click();
    await expect(page.getByTestId("plan-card")).toHaveCount(3);
    await page.getByRole("button", { name: "重新选择", exact: true }).click();
    await page.getByRole("button", { name: "放弃并重新选择" }).click();
    await expect(page.locator(".dropzone")).toBeVisible();
  });

  test("编辑文本：对象级移除原文字并重写（含中文）", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openTool(page, "edit-text");
    await uploadFiles(page, ["text-edit.pdf"]);
    const lineButtons = page.locator('button[title^="点击编辑："]');
    await expect(lineButtons.first()).toBeVisible({ timeout: 30_000 });
    await expect(lineButtons).toHaveCount(6);

    await page.locator('button[title*="Invoice Number: INV-2026-001"]').click();
    await expect(page.getByText("编辑第 1 页文字")).toBeVisible();
    const textarea = page.locator("textarea");
    await expect(textarea).toHaveValue("Invoice Number: INV-2026-001");
    // merely selecting a line should not count as an edit yet
    await expect(page.getByText("还没有修改。点击页面文字即可添加第一项。")).toBeVisible();
    await textarea.fill("Invoice Number: INV-2027-999");
    await page.getByRole("button", { name: /完成/ }).click();

    await page.locator('button[title*="客户：墨方科技有限公司"]').click();
    await expect(page.getByText("编辑第 1 页文字")).toBeVisible();
    await expect(textarea).toHaveValue("客户：墨方科技有限公司");
    await expect(page.getByRole("switch", { name: "超出时缩小字号" })).toHaveAttribute("aria-checked", "false");
    const originalBox = await page.locator('button[title*="点击编辑：客户：墨方科技有限公司"]').boundingBox();
    if (!originalBox) throw new Error("original line box not visible");
    await textarea.fill("客户：墨方新科技有限公司");
    const previewButton = page.locator('button[title="正在编辑：客户：墨方科技有限公司"]');
    await expect(previewButton).toBeVisible();
    const previewBox = await previewButton.boundingBox();
    if (!previewBox) throw new Error("preview box not visible");
    expect(previewBox.width).toBeGreaterThan(originalBox.width);
    await page.getByRole("button", { name: /完成/ }).click();

    await expect(page.getByText("修改列表")).toBeVisible();
    await expect(page.getByText("2 项", { exact: true })).toBeVisible();
    const panelSize = await page.locator(".editor-panel").evaluate((el) => ({
      client: el.clientHeight,
      scroll: el.scrollHeight,
      pageClient: document.documentElement.clientHeight,
      pageScroll: document.documentElement.scrollHeight,
    }));
    expect(panelSize.scroll).toBe(panelSize.client);
    expect(panelSize.pageScroll).toBe(panelSize.pageClient);
    await exportTextEdit(page);
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已完成 2 项修改");
    await expect(article).not.toContainText("对象级重写");
    await expect(article).not.toContainText("移除原子算子");
    await expect(page.getByText("输入文件只保留在当前页面内存中，不会写入磁盘；输出结果保存在本机浏览器存储中。")).toHaveCount(0);
    const { filePath, suggestedName } = await downloadFirstJob(page, "single");
    expect(suggestedName).toBe("text-edit-已编辑.pdf");
    const bytes = new Uint8Array(readFileSync(filePath));
    const { pdfText } = await import("../unit/helpers");
    const texts = await pdfText(bytes);
    expect(texts[0]).toContain("Invoice Number: INV-2027-999");
    expect(texts[0]).not.toContain("INV-2026-001");
    expect(texts[0]).toContain("客户：墨方新科技有限公司");
    expect(texts[0]).not.toContain("墨方科技有限公司");
    // untouched line remains
    expect(texts[0]).toContain("Total Due: $1,280.50");
  });

  test("编辑文本：点击插入、拖动并保留原页面内容", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTool(page, "edit-text");
    await uploadFiles(page, ["text-edit.pdf"]);
    await expect(page.locator('button[title^="点击编辑："]').first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole("tab", { name: "插入文字" }).click();
    const pdfPage = page.locator("[data-edit-page]");
    const pageBox = await pdfPage.boundingBox();
    if (!pageBox) throw new Error("PDF page not visible");
    await page.mouse.click(pageBox.x + pageBox.width * 0.58, pageBox.y + pageBox.height * 0.78);
    const textarea = page.locator("textarea");
    await expect(textarea).toBeVisible();
    await textarea.fill("Inserted locally 本地插入");
    const inserted = page.getByTestId("inserted-text");
    await expect(inserted).toContainText("Inserted locally 本地插入");
    const before = await inserted.boundingBox();
    if (!before) throw new Error("inserted text not visible");
    await page.mouse.move(before.x + 12, before.y + 8);
    await page.mouse.down();
    await page.mouse.move(before.x + 42, before.y + 28, { steps: 5 });
    await page.mouse.up();
    await inserted.focus();
    await page.keyboard.press("ArrowRight");
    const after = await inserted.boundingBox();
    if (!after) throw new Error("inserted text moved out of view");
    expect(after.x).toBeGreaterThan(before.x + 20);
    expect(after.y).toBeGreaterThan(before.y + 10);

    const viewport = await page.evaluate(() => ({
      height: innerHeight,
      scrollHeight: document.documentElement.scrollHeight,
      width: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(viewport.scrollHeight).toBe(viewport.height);
    expect(viewport.scrollWidth).toBe(viewport.width);

    await exportTextEdit(page);
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已完成 1 项修改");
    const { filePath } = await downloadFirstJob(page, "single");
    const { pdfText } = await import("../unit/helpers");
    const text = (await pdfText(new Uint8Array(readFileSync(filePath))))[0];
    expect(text).toContain("Inserted locally 本地插入");
    expect(text).toContain("Invoice Number: INV-2026-001");
    expect(text).toContain("Total Due: $1,280.50");
  });

  test("编辑文本：插入图片、拖动缩放并嵌入导出的 PDF", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTool(page, "edit-text");
    await uploadFiles(page, ["text-edit.pdf"]);
    await expect(page.locator('button[title^="点击编辑："]').first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole("tab", { name: "插入图片" }).click();
    await page.locator('input[accept*="image/webp"]').setInputFiles(fileURLToPath(new URL("../fixtures/photo-1.jpg", import.meta.url)));
    const inserted = page.getByTestId("inserted-image");
    await expect(inserted).toBeVisible();

    const before = await inserted.boundingBox();
    if (!before) throw new Error("inserted image not visible");
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width / 2 + 30, before.y + before.height / 2 + 20, { steps: 5 });
    await page.mouse.up();
    const moved = await inserted.boundingBox();
    if (!moved) throw new Error("inserted image moved out of view");
    expect(moved.x).toBeGreaterThan(before.x + 15);
    expect(moved.y).toBeGreaterThan(before.y + 10);

    const handle = inserted.locator("[data-image-resize]");
    const handleBox = await handle.boundingBox();
    if (!handleBox) throw new Error("image resize handle not visible");
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox.x + handleBox.width / 2 + 40, handleBox.y + handleBox.height / 2 + 20, { steps: 5 });
    await page.mouse.up();
    const resized = await inserted.boundingBox();
    if (!resized) throw new Error("resized image not visible");
    expect(resized.width).toBeGreaterThan(moved.width + 20);

    await exportTextEdit(page);
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已完成 1 项修改");
    const { filePath } = await downloadFirstJob(page, "single");
    const bytes = new Uint8Array(readFileSync(filePath));
    const doc = await PDFDocument.load(bytes);
    const embeddedImages = doc.context.enumerateIndirectObjects().filter(([, object]) =>
      object instanceof PDFRawStream && object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")
    );
    expect(embeddedImages).toHaveLength(1);
    const { pdfText } = await import("../unit/helpers");
    const text = (await pdfText(bytes))[0];
    expect(text).toContain("Invoice Number: INV-2026-001");
    expect(text).toContain("Total Due: $1,280.50");
  });

  test("扫描件：当前编辑页直接 OCR，修改识别文字后导出 PDF", async ({ page }) => {
    await openTool(page, "edit-text");
    await uploadFiles(page, ["scanned-en.pdf"]);
    const scanPreview = page.getByRole("img", { name: "scanned-en.pdf 首页预览" });
    await expect(scanPreview).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => scanPreview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await page.getByRole("button", { name: "OCR 识别并编辑", exact: true }).click();
    const recognized = page.locator('button[title*="INVOICE"]');
    await expect(recognized).toBeVisible({ timeout: 140_000 });
    await recognized.click();
    const textarea = page.locator("textarea");
    await textarea.fill("INVOICE — UPDATED");
    await page.getByRole("button", { name: /完成/ }).click();
    await exportTextEdit(page);
    const article = await waitForFirstJobDone(page, 140_000);
    await expect(article).toContainText("已完成 1 项修改");
    const { filePath, suggestedName } = await downloadFirstJob(page, "single");
    expect(suggestedName).toBe("scanned-en-已编辑.pdf");
    const { pdfText } = await import("../unit/helpers");
    const text = (await pdfText(new Uint8Array(readFileSync(filePath))))[0];
    expect(text).toContain("INVOICE — UPDATED");
  });

  test("扫描件：OCR 页保留原文件并自动进入编辑，无需重复导入", async ({ page }) => {
    await openTool(page, "ocr");
    await uploadFiles(page, ["scanned-zh.pdf"]);
    await page.getByRole("button", { name: "OCR 并在 PDF 中编辑" }).click();
    await expect(page).toHaveURL(/\/tool\/edit-text/);
    await expect(page.locator(".dropzone")).toHaveCount(0);
    const recognized = page.locator('button[title*="20261230"]');
    await expect(recognized).toBeVisible({ timeout: 140_000 });
    await recognized.click();
    await page.locator("textarea").fill("发票号码：20261231");
    await page.getByRole("button", { name: /完成/ }).click();
    await exportTextEdit(page);
    const article = await waitForFirstJobDone(page, 140_000);
    await expect(article).toContainText("已完成 1 项修改");
    const { filePath, suggestedName } = await downloadFirstJob(page, "single");
    expect(suggestedName).toBe("scanned-zh-已编辑.pdf");
    const { pdfText } = await import("../unit/helpers");
    const text = (await pdfText(new Uint8Array(readFileSync(filePath))))[0];
    expect(text).toContain("发票号码：20261231");
    expect(text).not.toContain("20261230");
  });

  test("填写与签名：填写表单、手写签名、放置文字并压平", async ({ page }) => {
    await openTool(page, "fill-sign");
    await uploadFiles(page, ["form.pdf"]);
    await expect(page.getByText("7 个字段", { exact: true })).toBeVisible({ timeout: 30_000 });

    await page.locator("#field-input-full_name").fill("张三");
    await page.locator("#field-input-email").fill("zhang@example.com");
    await page.locator("#field-input-company").fill("Mofang Labs");
    await page.locator("#field-input-notes").fill("Please process this agreement quickly.");
    await page.locator("#field-input-agree").check();
    await page.locator("#field-input-plan").selectOption("Pro");
    await page.locator("#field-input-payment").selectOption("card");

    // draw a signature
    await page.getByRole("button", { name: "手写 / 选择签名" }).click();
    const canvas = page.locator("canvas");
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    if (!box) throw new Error("signature canvas not visible");
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.55);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.38, box.y + box.height * 0.3, { steps: 6 });
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.68, { steps: 6 });
    await page.mouse.move(box.x + box.width * 0.66, box.y + box.height * 0.36, { steps: 6 });
    await page.mouse.up();
    await page.getByRole("button", { name: /使用此签名/ }).click();
    await expect(page.getByText("点击页面上的位置放置签名")).toBeVisible();

    const fillPage = page.getByTestId("fill-page");
    const pageBox = await fillPage.boundingBox();
    if (!pageBox) throw new Error("pdf page not visible");
    await page.mouse.click(pageBox.x + pageBox.width * 0.72, pageBox.y + pageBox.height * 0.7);
    await expect(page.getByText("已放置（1）")).toBeVisible();

    await page.getByRole("button", { name: /放置文字到页面/ }).click();
    await expect(page.getByText(/点击页面上的位置放置文字/)).toBeVisible();
    const pageBox2 = await fillPage.boundingBox();
    if (!pageBox2) throw new Error("pdf page no longer visible");
    await page.mouse.click(pageBox2.x + pageBox2.width * 0.5, pageBox2.y + pageBox2.height * 0.84);
    await expect(page.getByText("已放置（2）")).toBeVisible();
    await expect(page.getByText(/已选中：文字/)).toBeVisible();

    await page.getByRole("button", { name: /生成 PDF（7 字段 · 2 签章）/ }).click();
    const article = await waitForFirstJobDone(page);
    await expect(article).toContainText("已填写 7 个字段并放置 2 项签名/文字");
    const { filePath, suggestedName } = await downloadFirstJob(page, "single");
    expect(suggestedName).toBe("form-已填写.pdf");
    const outBytes = new Uint8Array(readFileSync(filePath));
    const doc = await PDFDocument.load(outBytes);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getForm().getFields()).toHaveLength(0);
    expect(statSync(filePath).size).toBeGreaterThan(statSync(new URL("../fixtures/form.pdf", import.meta.url)).size);
    const { pdfText } = await import("../unit/helpers");
    const texts = (await pdfText(outBytes)).join("\n");
    // flattened appearance text should be present on the page
    expect(texts).toContain("zhang@example.com");
    expect(texts).toContain("张三");
  });

  test("编辑文本：草稿取消、清空撤销与重置确认", async ({ page }) => {
    await openTool(page, "edit-text");
    await uploadFiles(page, ["text-edit.pdf"]);
    const lineButtons = page.locator('button[title^="点击编辑："]');
    await expect(lineButtons.first()).toBeVisible({ timeout: 30_000 });

    // selecting without editing keeps the edit list empty and can be cancelled
    await page.locator('button[title*="Payment due within 30 days"]').click();
    const textarea = page.locator("textarea");
    await expect(textarea).toHaveValue("Payment due within 30 days.");
    await expect(page.getByText("还没有修改。点击页面文字即可添加第一项。")).toBeVisible();
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByText("选择要修改的文字")).toBeVisible();

    // materialize one edit
    await page.locator('button[title*="Invoice Number: INV-2026-001"]').click();
    await textarea.fill("Invoice Number: INV-2027-001");
    await page.getByRole("button", { name: /完成/ }).click();
    await expect(page.getByText("1 项", { exact: true })).toBeVisible();

    // clear all → undo restores the edit
    await page.getByRole("button", { name: "清空全部修改" }).click();
    await expect(page.getByText("还没有修改。点击页面文字即可添加第一项。")).toBeVisible();
    await page.getByRole("button", { name: "撤销" }).click();
    await expect(page.getByText("1 项", { exact: true })).toBeVisible();
    await expect(
      page.locator(".panel", { hasText: "修改列表" }).getByText("Invoice Number: INV-2027-001"),
    ).toBeVisible();

    // reset asks for confirmation; cancel keeps work, confirm clears it
    await page.getByRole("button", { name: "重新选择", exact: true }).click();
    await expect(page.getByText("放弃当前修改？")).toBeVisible();
    await page.getByRole("button", { name: "取消" }).click();
    await expect(page.getByText("1 项", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "重新选择", exact: true }).click();
    await page.getByRole("button", { name: "放弃并重新选择" }).click();
    await expect(page.locator(".dropzone")).toBeVisible();
  });
});
