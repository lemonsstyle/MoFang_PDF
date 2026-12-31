import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, PDFName, decodePDFRawStream } from "pdf-lib";
import { downloadFirstJob, exportTextEdit, fixture, openTool, uploadFiles, waitForFirstJobDone } from "./utils";
import { getPdfium, pdfText } from "../unit/helpers";

test.describe("编辑文本回归：单标题行、单键数字即时真实预览、导入字体", () => {
  test("顶部不再重复第二行标题与描述，且预览区位置上移", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openTool(page, "edit-text");
    await uploadFiles(page, ["text-edit.pdf"]);
    await page.locator('button[title^="点击编辑："]').first().waitFor({ timeout: 30_000 });

    await expect(page.locator(".studio-header")).toHaveCount(0);
    await expect(page.getByText("点选文字修改，或插入文字与图片。")).toHaveCount(0);
    await expect(page.locator("header").first()).toContainText("工作台");
    await expect(page.locator("header").first()).toContainText("编辑文本");
    // sr-only accessible heading remains for a11y without occupying vertical layout space
    const h1Box = await page.locator("h1").boundingBox();
    expect(h1Box && h1Box.height <= 2).toBeTruthy();
  });

  test("单键输入数字立即保持透明热区，并用真实渲染结果刷新预览", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openTool(page, "edit-text");
    await uploadFiles(page, ["text-edit.pdf"]);
    await page.locator('button[title*="Invoice Number: INV-2026-001"]').waitFor({ timeout: 30_000 });

    await page.locator("[data-edit-page] img").waitFor({ timeout: 30_000 });
    const beforeSrc = await page.evaluate(() => (document.querySelector("[data-edit-page] img") as HTMLImageElement).src);
    await page.locator('button[title*="Invoice Number: INV-2026-001"]').click();
    const ta = page.locator("textarea");
    await ta.click();
    await ta.press("ControlOrMeta+a");
    await page.keyboard.press("7");

    // Immediately after 1 keystroke: committed edit uses transparent hitbox, never an opaque HTML cover block.
    const hitbox = page.getByTestId("committed-edit-hitbox");
    await expect(hitbox).toBeVisible();
    const bg = await hitbox.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg === "rgba(0, 0, 0, 0)" || bg === "transparent").toBeTruthy();

    await page.waitForFunction(
      (oldSrc) => {
        const img = document.querySelector("[data-edit-page] img") as HTMLImageElement | null;
        const busy = Array.from(document.querySelectorAll("div")).some((d) => d.textContent === "正在更新真实字体预览…");
        return !!img && img.src !== oldSrc && !busy;
      },
      beforeSrc,
      { timeout: 30_000 },
    );

    await exportTextEdit(page);
    const article = await waitForFirstJobDone(page);
    const { filePath } = await downloadFirstJob(page, "single");
    const bytes = new Uint8Array(readFileSync(filePath));
    const text = (await pdfText(bytes))[0];
    expect(text).toContain("7");
    expect(text).not.toContain("INV-2026-001");
  });

  test("导入 .ttf 字体文件后新文字整段使用该字体并嵌入导出", async ({ page }) => {
    await openTool(page, "edit-text");
    await uploadFiles(page, ["text-edit.pdf"]);
    await page.locator('button[title*="Invoice Number: INV-2026-001"]').waitFor({ timeout: 30_000 });
    await page.locator('button[title*="Invoice Number: INV-2026-001"]').click();

    const ttfPath = path.resolve(process.cwd(), "node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf");
    await page.locator('input[type="file"][accept=".ttf,.otf"]').setInputFiles(ttfPath);
    await expect(page.getByText("新文字整段使用：LiberationSans-Regular.ttf")).toBeVisible();

    const ta = page.locator("textarea");
    await ta.fill("Invoice Number: ZZ-8888");
    await page.getByRole("button", { name: /完成/ }).click();
    await exportTextEdit(page);
    await waitForFirstJobDone(page);
    const { filePath } = await downloadFirstJob(page, "single");
    const text = (await pdfText(new Uint8Array(readFileSync(filePath))))[0];
    expect(text).toContain("ZZ-8888");
  });

  test("字体下拉只保留字族并用各款真实字体显示", async ({ page }) => {
    await openTool(page, "edit-text");
    await uploadFiles(page, ["text-edit.pdf"]);
    await page.locator('button[title*="Invoice Number: INV-2026-001"]').waitFor({ timeout: 30_000 });
    await page.locator('button[title*="Invoice Number: INV-2026-001"]').click();
    await page.evaluate(() => document.fonts.ready);
    await page.getByRole("combobox", { name: "字体", exact: true }).click();
    await expect(page.getByRole("option", { name: /加粗/ })).toHaveCount(0);
    for (const [name, family] of [
      ["黑体 · 常规", "Mofang Sans"],
      ["宋体 · 常规", "Mofang Serif"],
      ["楷体 · 文楷", "Mofang Kai"],
      ["仿宋 · 朱雀", "Mofang Fangsong"],
    ]) {
      const option = page.getByRole("option", { name, exact: true });
      await expect(option).toBeVisible();
      expect(await option.evaluate((el) => getComputedStyle(el.querySelector("span")!).fontFamily)).toContain(family);
      expect(await page.evaluate((font) => document.fonts.check(`400 16px "${font}"`, "字体预览"), family)).toBe(true);
    }
  });

  test("选区局部颜色与加粗不影响整段，已修改文字可直接拖动", async ({ page }) => {
    await openTool(page, "edit-text");
    await uploadFiles(page, ["text-edit.pdf"]);
    await page.locator('button[title*="Invoice Number: INV-2026-001"]').waitFor({ timeout: 30_000 });
    await page.locator('button[title*="Invoice Number: INV-2026-001"]').click();
    const ta = page.locator("textarea");
    await ta.click();
    await ta.press("End");
    await ta.press("Shift+ArrowLeft");
    await ta.press("Shift+ArrowLeft");
    await expect(page.getByText("已选中 2 个字符，字体、加粗和文字颜色只调整选区。")).toBeVisible();
    await page.getByLabel("文字颜色十六进制色值").fill("#FF0000");
    const boldButton = page.getByRole("button", { name: "加粗", exact: true });
    await boldButton.click();
    await expect(boldButton).toHaveAttribute("aria-pressed", "true");
    await boldButton.click();
    await expect(boldButton).toHaveAttribute("aria-pressed", "false");
    await boldButton.click();
    await expect(boldButton).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: /完成/ }).click();

    const hitbox = page.getByTestId("committed-edit-hitbox");
    const before = await hitbox.boundingBox();
    if (!before) throw new Error("missing committed hitbox");
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width / 2 + 40, before.y + before.height / 2 + 20, { steps: 6 });
    await page.mouse.up();
    const after = await hitbox.boundingBox();
    expect(after!.x - before.x).toBeCloseTo(40, 0);
    expect(after!.y - before.y).toBeCloseTo(20, 0);

    await exportTextEdit(page);
    await waitForFirstJobDone(page);
    const { filePath } = await downloadFirstJob(page, "single");
    const bytes = new Uint8Array(readFileSync(filePath));
    expect((await pdfText(bytes))[0]).toContain("Invoice Number: INV-2026-001");
    const doc = await PDFDocument.load(bytes);
    const stream: any = doc.getPage(0).node.lookup(PDFName.of("Contents"));
    const raw = Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
    expect(raw).toContain("1 0 0 rg");
  });

  test("紧邻的不同颜色字段分别编辑，B 的颜色不会继承 A", async ({ page }) => {
    await openTool(page, "edit-text");
    await uploadFiles(page, ["color-fields.pdf"]);
    const fieldA = page.locator('button[title="点击编辑：Field A"]');
    const fieldB = page.locator('button[title="点击编辑：Field B"]');
    await fieldA.waitFor({ timeout: 30_000 });
    await fieldB.waitFor({ timeout: 30_000 });
    await fieldB.click();
    const textarea = page.locator("textarea");
    await expect(textarea).toHaveValue("Field B");
    expect((await page.getByLabel("文字颜色十六进制色值").inputValue()).toLowerCase()).toBe("#0d26d9");
    await textarea.fill("Field B updated");
    await page.getByRole("button", { name: /完成/ }).click();
    await exportTextEdit(page);
    await waitForFirstJobDone(page);
    const { filePath } = await downloadFirstJob(page, "single");
    const bytes = new Uint8Array(readFileSync(filePath));
    const text = (await pdfText(bytes))[0];
    expect(text).toContain("Field A");
    expect(text).toContain("Field B updated");

    const lib = await getPdfium();
    const doc = await lib.loadDocument(bytes);
    const pdfPage = doc.getPage(0);
    const image = await pdfPage.render({ scale: 2 });
    let red = 0;
    let blue = 0;
    for (let i = 0; i < image.data.length; i += 4) {
      if (image.data[i] > 180 && image.data[i + 1] < 80 && image.data[i + 2] < 80) red++;
      if (image.data[i + 2] > 150 && image.data[i] < 80 && image.data[i + 1] < 100) blue++;
    }
    expect(red).toBeGreaterThan(30);
    expect(blue).toBeGreaterThan(30);
    pdfPage.close();
    doc.destroy();
  });

  test("导入 PDF 后编辑入口优先且与转换工具视觉区分", async ({ page }) => {
    await page.goto("/");
    await page.locator("#hero-file-input").setInputFiles(fixture("text-edit.pdf"));
    const preview = page.getByRole("img", { name: "text-edit.pdf 首页预览" });
    await expect(preview).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    const actions = page.getByText("接下来", { exact: true }).locator("..").getByRole("button");
    await expect(actions.first()).toHaveText("编辑 PDF");
    await expect(actions.first()).toHaveClass(/btn-primary/);
    await expect(actions.nth(1)).toHaveText("填写与签名");
    await expect(actions.nth(1)).toHaveClass(/home-quick-tool/);
    await expect(page.locator(".home-cat-card h2").first()).toHaveText("编辑");
  });

  test("多页 PDF 导入预览居中，展开缩略图后可切换页面", async ({ page }) => {
    await page.goto("/");
    await page.locator("#hero-file-input").setInputFiles(fixture("simple-a.pdf"));
    const preview = page.getByTestId("home-pdf-preview");
    await page.getByRole("img", { name: "simple-a.pdf 首页预览" }).waitFor({ timeout: 30_000 });
    const previewBox = await preview.boundingBox();
    const sectionBox = await page.getByLabel("文件入口").boundingBox();
    expect(Math.abs((previewBox!.x + previewBox!.width / 2) - (sectionBox!.x + sectionBox!.width / 2))).toBeLessThan(2);
    await page.getByRole("button", { name: "展开页面缩略图" }).click();
    await page.getByRole("button", { name: "第 2 页", exact: true }).click();
    await expect(page.getByRole("img", { name: "simple-a.pdf 第 2 页预览" })).toBeVisible();
  });

  test("首页：大号宽拖拽区、彩色分类卡片，桌面下一屏完整显示无溢出", async ({ page }) => {
    for (const [w, h] of [[1440, 900], [1280, 720]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/");
      await expect(page.locator("h1")).toHaveText("工作台");
      await expect(page.locator(".home-cat-card")).toHaveCount(4);
      await expect(page.getByText("常用", { exact: true }).first()).toBeVisible();
      const m = await page.evaluate(() => {
        const main = document.getElementById("main-content")!;
        const dz = document.querySelector(".dropzone")!.getBoundingClientRect();
        return {
          docH: document.documentElement.scrollHeight,
          innerH: window.innerHeight,
          mainClient: main.clientHeight,
          mainScroll: main.scrollHeight,
          dzW: dz.width,
          dzH: dz.height,
        };
      });
      expect(m.docH).toBe(m.innerH);
      expect(m.mainScroll).toBeLessThanOrEqual(m.mainClient);
      expect(m.dzW).toBeGreaterThan(1000);
      expect(m.dzH).toBeGreaterThan(250);
    }
  });

  test("三栏宽度合理且左栏零横纵滚动，底部无常驻文件名栏，可选重命名导出", async ({ page }) => {
    for (const [w, h] of [[1280, 720], [1440, 900]]) {
      await page.setViewportSize({ width: w, height: h });
      await openTool(page, "edit-text");
      await uploadFiles(page, ["text-edit.pdf"]);
      await page.locator('button[title="点击编辑：Invoice Number: INV-2026-001"]').waitFor({ timeout: 30_000 });
      await page.locator('button[title="点击编辑：Invoice Number: INV-2026-001"]').click();
      await page.locator("textarea").fill("Invoice Number: INV-2028-888");
      await page.locator('button[aria-label="关闭编辑面板"]').click();
      await page.locator('button[title="正在编辑：Invoice Number: INV-2026-001"]').click();

      const dims = await page.evaluate(() => {
        const el = document.querySelector(".editor-panel")!;
        const panels = document.querySelectorAll(".grid > .panel");
        const right = panels[panels.length - 1].getBoundingClientRect();
        return {
          cw: el.clientWidth, sw: el.scrollWidth,
          ch: el.clientHeight, sh: el.scrollHeight,
          rightW: right.width,
        };
      });
      expect(dims.sw).toBeLessThanOrEqual(dims.cw);
      expect(dims.sh).toBeLessThanOrEqual(dims.ch);
      expect(dims.rightW).toBeLessThan(235);
      await expect(page.getByText("输出文件名")).toHaveCount(0);
    }
    await exportTextEdit(page, "自定义改名.pdf");
    await waitForFirstJobDone(page);
    const { filePath, suggestedName } = await downloadFirstJob(page, "single");
    expect(suggestedName).toBe("自定义改名.pdf");
    const { pdfText } = await import("../unit/helpers");
    expect((await pdfText(new Uint8Array(readFileSync(filePath))))[0]).toContain("INV-2028-888");
  });

  test("扫描行通过字形模板匹配自动选中楷体、仿宋、黑体加粗、宋体", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTool(page, "edit-text");
    await uploadFiles(page, ["scan-fonts.pdf"]);
    await page.locator('button[title^="点击编辑："]').first().waitFor({ timeout: 30_000 });
    const select = page.getByRole("combobox", { name: "字体", exact: true });
    for (const [label, expected, bold] of [
      ["楷体手写风格合同编号", "kai", false],
      ["仿宋字体规范文件标题", "fangsong", false],
      ["季度销售总额八千万元", "sans", true],
      ["宋体正文内容排版样式", "serif", false],
    ] as const) {
      await page.locator(`button[title="点击编辑：${label}"]`).click();
      await page.getByText("编辑第 1 页文字").waitFor();
      await page.waitForFunction(() => !document.body.innerText.includes("正在采样文字与背景颜色"), { timeout: 30_000 });
      await expect(select).toHaveAttribute("data-font-value", expected);
      await expect(page.getByRole("button", { name: "加粗", exact: true })).toHaveAttribute("aria-pressed", String(bold));
      await page.locator('button[aria-label="关闭编辑面板"]').click();
    }
  });

  test("点击 PDF 汉字行后输入框自动聚焦，可直接用输入法替换汉字并刷新预览与导出", async ({ page, context }) => {
    await openTool(page, "edit-text");
    await uploadFiles(page, ["text-edit.pdf"]);
    await page.locator('button[title*="客户：墨方科技有限公司"]').waitFor({ timeout: 30_000 });
    await page.locator("[data-edit-page] img").waitFor({ timeout: 30_000 });
    await page.locator('button[title="点击编辑：客户：墨方科技有限公司"]').click();
    const ta = page.locator("textarea");
    await expect(ta).toBeFocused();

    const beforeSrc = await page.evaluate(() => (document.querySelector("[data-edit-page] img") as HTMLImageElement).src);
    await ta.evaluate((el: HTMLTextAreaElement) => {
      const start = el.value.lastIndexOf("有限");
      el.setSelectionRange(start, el.value.length);
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "xin", selectionStart: 3, selectionEnd: 3 });
    await page.waitForTimeout(80);
    await cdp.send("Input.insertText", { text: "新科技" });
    await expect(ta).toHaveValue("客户：墨方科技新科技");

    await page.waitForFunction(
      (oldSrc) => {
        const img = document.querySelector("[data-edit-page] img") as HTMLImageElement | null;
        const busy = Array.from(document.querySelectorAll("div")).some((d) => d.textContent === "正在更新真实字体预览…");
        return !!img && img.src !== oldSrc && !busy;
      },
      beforeSrc,
      { timeout: 30_000 },
    );

    await exportTextEdit(page);
    await waitForFirstJobDone(page);
    const { filePath } = await downloadFirstJob(page, "single");
    const { pdfText } = await import("../unit/helpers");
    const outText = (await pdfText(new Uint8Array(readFileSync(filePath))))[0];
    expect(outText).toContain("客户：墨方科技新科技");
    expect(outText).not.toContain("墨方科技有限公司");
  });
});
