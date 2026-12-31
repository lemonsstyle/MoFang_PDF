#!/usr/bin/env node
/**
 * End-to-end verification of the packaged browser extension (extension/dist).
 * Loads the unpacked extension in Chromium, opens the extension workbench and
 * exercises PDF→PNG, local OCR, PDF→DOCX and text editing under the extension CSP.
 *
 * On headless Linux with no DISPLAY, re-execs itself under xvfb-run automatically.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, mkdirSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { PDFiumLibrary } from "@hyzyla/pdfium";
import { unzipSync, strFromU8 } from "fflate";

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), "..");
const LOAD_ROOT = !!process.env.MOFANG_EXTENSION_ROOT;
const EXT = path.join(ROOT, LOAD_ROOT ? "extension" : "extension/dist");
const APP_ENTRY = LOAD_ROOT ? "dist/index.html" : "index.html";

if (!process.env.DISPLAY && process.platform === "linux" && !process.env.MOFANG_XVFB_CHILD) {
  const check = spawnSync("which", ["xvfb-run"]);
  if (check.status === 0) {
    const res = spawnSync(
      "xvfb-run",
      ["-a", "-s", "-screen 0 1440x1000x24", process.execPath, __filename],
      { stdio: "inherit", env: { ...process.env, MOFANG_XVFB_CHILD: "1" } },
    );
    process.exit(res.status ?? 1);
  }
  console.error("No DISPLAY and xvfb-run is not installed. Install xvfb or run on a desktop session.");
  process.exit(1);
}

if (!existsSync(path.join(EXT, "manifest.json"))) {
  console.error("extension/dist is missing. Run `pnpm run build:extension` first.");
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(path.join(EXT, "manifest.json"), "utf8"));
const assert = (cond, message) => {
  if (!cond) throw new Error(`ASSERT FAILED: ${message}`);
};

const FIXTURES = path.join(ROOT, "tests/fixtures");
const fixture = (name) => path.join(FIXTURES, name);
const ARTIFACTS = path.join(ROOT, "tests/artifacts");
mkdirSync(ARTIFACTS, { recursive: true });

async function waitForJob(page, timeout = 120_000) {
  const article = page.locator("article").first();
  await article.waitFor({ timeout });
  const download = article.getByRole("button", { name: /下载结果|打包下载|下载全部/ }).first();
  await download.waitFor({ timeout });
  return article;
}

async function downloadJob(page, name) {
  const article = page.locator("article").first();
  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    article.getByRole("button", { name: /下载结果|打包下载|下载全部/ }).first().click(),
  ]);
  const filePath = path.join(ARTIFACTS, `ext-${Date.now()}-${name}`);
  await dl.saveAs(filePath);
  return filePath;
}

async function main() {
  assert(manifest.manifest_version === 3, "manifest_version 3");
  assert(!manifest.permissions || manifest.permissions.length === 0, "no extra permissions requested");
  assert(!manifest.host_permissions, "no host permissions requested");

  const userDataDir = mkdtempSync(path.join(os.tmpdir(), "mofang-ext-"));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    headless: false,
    acceptDownloads: true,
    viewport: { width: 1440, height: 960 },
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--no-sandbox"],
  });

  const errors = [];
  try {
    let sw = context.serviceWorkers()[0];
    if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15_000 });
    const extId = new URL(sw.url()).host;
    console.log(`extension loaded: ${extId} (version ${manifest.version})`);

    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`PAGEERROR ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`CONSOLE ${m.text()}`);
    });
    const base = `chrome-extension://${extId}/${APP_ENTRY}`;

    // 1. Home page + built-in offline status
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.locator("h1").waitFor({ timeout: 30_000 });
    assert((await page.locator("h1").innerText()).trim() === "工作台", "home headline renders");
    const privacyButton = page.getByRole("button", { name: "隐私与网络面板" });
    assert((await privacyButton.getAttribute("data-offline-ready")) === "true", "extension shows offline ready");
    await privacyButton.click();
    const privacyDialog = page.getByRole("dialog", { name: "本机处理" });
    await privacyDialog.waitFor({ state: "visible" });
    assert((await privacyDialog.innerText()).includes("文件只在本机处理，不会上传。"), "privacy popover explains local-only processing");
    assert((await privacyDialog.getByTestId("uploaded-bytes").innerText()).trim() === "0 B", "privacy popover shows 0 B uploaded");
    await page.keyboard.press("Escape");
    // No web offline Service Worker (sw.js) registered inside extension mode.
    assert(!existsSync(path.join(EXT, "sw.js")), "no web sw.js in extension package");
    const swUrls = await page.evaluate(async () =>
      "serviceWorker" in navigator
        ? (await navigator.serviceWorker.getRegistrations()).map(
            (r) => (r.active || r.installing || r.waiting)?.scriptURL || "",
          )
        : [],
    );
    assert(!swUrls.some((u) => u.endsWith("/sw.js")), "web sw.js is not registered in extension");

    // 2. Hash-route navigation + PDF → PNG
    await page.goto(`${base}#/tool/pdf-to-images`);
    await page.locator("h1").filter({ hasText: "PDF 转图片" }).waitFor({ timeout: 20_000 });
    await page.locator('.dropzone input[type="file"]').first().setInputFiles(fixture("simple-a.pdf"));
    await page.getByRole("button", { name: "渲染为图片" }).click();
    await waitForJob(page);
    const pngZip = await downloadJob(page, "simple-a-png.zip");
    const pngFiles = unzipSync(new Uint8Array(readFileSync(pngZip)));
    const pngNames = Object.keys(pngFiles).sort();
    assert(pngNames.join(",") === "simple-a-p1.png,simple-a-p2.png", "PNG zip contains two pages");
    assert(pngFiles["simple-a-p1.png"][0] === 0x89 && pngFiles["simple-a-p1.png"][1] === 0x50, "PNG signature valid");
    console.log("✓ PDF → PNG works in extension");

    // 3. Local OCR (Tesseract worker + WASM + language data) under extension CSP
    await page.goto(`${base}#/tool/ocr`);
    await page.locator("h1").filter({ hasText: "OCR 识别" }).waitFor({ timeout: 20_000 });
    await page.locator('.dropzone input[type="file"]').first().setInputFiles(fixture("scanned-en.pdf"));
    await page.getByRole("tab", { name: "英文" }).click();
    await page.getByRole("button", { name: "开始 OCR 识别" }).click();
    await waitForJob(page, 140_000);
    const txtPath = await downloadJob(page, "ocr.txt");
    const ocrText = readFileSync(txtPath, "utf8").toUpperCase();
    assert(ocrText.includes("INVOICE") && ocrText.includes("PAID IN FULL"), "OCR text includes invoice keywords");
    console.log("✓ local OCR works in extension");

    // 4. PDF → DOCX (DecompressionStream / WebCrypto path)
    await page.goto(`${base}#/tool/pdf-to-docx`);
    await page.locator("h1").filter({ hasText: "PDF 转 Word" }).waitFor({ timeout: 20_000 });
    await page.locator('.dropzone input[type="file"]').first().setInputFiles(fixture("report-en.pdf"));
    await page.getByRole("button", { name: "转换为 Word 文档" }).click();
    await waitForJob(page);
    const docxPath = await downloadJob(page, "report.docx");
    const docxFiles = unzipSync(new Uint8Array(readFileSync(docxPath)));
    const xml = strFromU8(docxFiles["word/document.xml"]);
    assert(xml.includes("Quarterly Operations Report") && xml.includes("<w:tbl"), "DOCX contains report text and table");
    console.log("✓ PDF → Word works in extension");

    // 5. Text editing (PDF.js worker + content-stream rewrite + embedded CJK font fetch)
    await page.goto(`${base}#/tool/edit-text`);
    await page.locator("h1").filter({ hasText: "编辑文本" }).waitFor({ timeout: 20_000 });
    await page.locator('.dropzone input[type="file"]').first().setInputFiles(fixture("text-edit.pdf"));
    const lineButtons = page.locator('button[title^="点击编辑："]');
    await lineButtons.first().waitFor({ timeout: 30_000 });
    await page.locator('button[title*="Invoice Number: INV-2026-001"]').click();
    const textarea = page.locator("textarea");
    await textarea.waitFor();
    await textarea.fill("Invoice Number: EXT-2027-001");
    await page.getByRole("button", { name: /完成/ }).click();
    await page.getByRole("tab", { name: "插入文字" }).click();
    const editPage = page.locator("[data-edit-page]");
    const editBox = await editPage.boundingBox();
    assert(editBox, "extension PDF page is visible");
    await page.mouse.click(editBox.x + editBox.width * 0.58, editBox.y + editBox.height * 0.78);
    await textarea.fill("Extension inserted 本地插入");
    const editedDownload = page.waitForEvent("download", { timeout: 120_000 });
    await page.getByRole("button", { name: "保存 PDF", exact: true }).click();
    const editArticle = await waitForJob(page);
    assert((await editArticle.innerText()).includes("已完成 2 项修改"), "extension reports concise edit summary");
    const editedPdf = path.join(ARTIFACTS, `ext-${Date.now()}-edited.pdf`);
    await (await editedDownload).saveAs(editedPdf);
    const pdfBytes = readFileSync(editedPdf);
    assert(pdfBytes.subarray(0, 5).toString() === "%PDF-", "edited output is a PDF");
    const pdfium = await PDFiumLibrary.init();
    const editedDoc = await pdfium.loadDocument(new Uint8Array(pdfBytes));
    const editedPage = editedDoc.getPage(0);
    const editedText = editedPage.getText();
    editedPage.close();
    editedDoc.destroy();
    assert(editedText.includes("EXT-2027-001"), "replacement survives in extension output");
    assert(editedText.includes("Extension inserted 本地插入"), "inserted text survives in extension output");
    console.log("✓ text replacement and insertion work in extension");

    await page.goto(base);
    await page.locator("h1").waitFor({ timeout: 20_000 });
    await page.screenshot({ path: path.join(ROOT, "docs/screenshots/extension-home.png") });

    const filteredErrors = errors.filter(
      (e) => !e.includes("Failed to load resource: net::ERR_FILE_NOT_FOUND") && !e.includes("favicon"),
    );
    if (filteredErrors.length > 0) {
      console.error("Console/page errors:\n" + filteredErrors.join("\n"));
      throw new Error(`extension produced ${filteredErrors.length} console errors`);
    }
    console.log("✓ extension verified: no page errors / CSP violations");
  } finally {
    await context.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
