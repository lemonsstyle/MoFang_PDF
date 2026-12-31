import { expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

export const FIXTURES = path.resolve(process.cwd(), "tests/fixtures");
export const ARTIFACTS = path.resolve(process.cwd(), "tests/artifacts");
mkdirSync(ARTIFACTS, { recursive: true });

const autoDownloads = new WeakMap<Page, { filePath: string; suggestedName: string }>();

export function fixture(name: string): string {
  return path.join(FIXTURES, name);
}

export async function openTool(page: Page, slug: string): Promise<void> {
  await page.goto(`/tool/${slug}`);
  await page.waitForLoadState("domcontentloaded");
  await expect(page.locator("h1")).toBeVisible();
}

export async function uploadFiles(page: Page, names: string[], inputIndex = 0): Promise<void> {
  const inputs = page.locator('.dropzone input[type="file"]');
  await inputs.nth(inputIndex).setInputFiles(names.map((name) => fixture(name)));
}

export async function waitForFirstJobDone(page: Page, timeout = 100_000) {
  const article = page.locator("article").first();
  await expect(article).toBeVisible({ timeout });
  await expect(
    article.getByRole("button", { name: /下载结果|打包下载|下载全部/ }).first(),
  ).toBeVisible({ timeout });
  return article;
}

export async function downloadFirstJob(
  page: Page,
  kind: "single" | "zip" = "single",
): Promise<{ filePath: string; suggestedName: string }> {
  if (kind === "single") {
    const existing = autoDownloads.get(page);
    if (existing) {
      autoDownloads.delete(page);
      return existing;
    }
  }
  const article = page.locator("article").first();
  const button =
    kind === "zip"
      ? article.getByRole("button", { name: /打包下载|下载全部/ }).first()
      : article.getByRole("button", { name: /^下载结果$/ }).first();
  const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
  const suggestedName = download.suggestedFilename();
  const filePath = path.join(ARTIFACTS, `download-${Date.now()}-${suggestedName}`);
  await download.saveAs(filePath);
  return { filePath, suggestedName };
}

export async function exportTextEdit(page: Page, fileName?: string): Promise<void> {
  const downloadPromise = page.waitForEvent("download", { timeout: 120_000 });
  if (fileName !== undefined) {
    await page.getByRole("button", { name: "重命名", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "重命名并保存 PDF" });
    await dialog.waitFor({ state: "visible" });
    await dialog.locator("input").fill(fileName);
    await dialog.getByRole("button", { name: "保存 PDF", exact: true }).click();
  } else {
    await page.getByRole("button", { name: "保存 PDF", exact: true }).click();
  }
  const download = await downloadPromise;
  const suggestedName = download.suggestedFilename();
  const filePath = path.join(ARTIFACTS, `download-${Date.now()}-${suggestedName}`);
  await download.saveAs(filePath);
  autoDownloads.set(page, { filePath, suggestedName });
  if (fileName === undefined) {
    await expect(page.getByRole("dialog", { name: "重命名并保存 PDF" })).toHaveCount(0);
  }
}

export function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50) throw new Error("not a PNG");
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export function jpegSize(bytes: Uint8Array): { width: number; height: number } {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error("not a JPEG");
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
      const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
      return { width, height };
    }
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    offset += 2 + length;
  }
  throw new Error("JPEG size not found");
}
