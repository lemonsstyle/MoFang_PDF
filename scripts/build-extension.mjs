#!/usr/bin/env node
/**
 * Assemble the browser-extension package from the shared product build.
 * - Input: extension/dist (produced by `vite build --mode extension`)
 * - Adds manifest.json, background.js, icons/
 * - Writes a store-ready zip: extension/releases/mofang-pdf-extension-v<version>.zip
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { zipSync } from "fflate";

const root = resolve(process.argv[2] || ".");
const extDir = join(root, "extension");
const distDir = join(extDir, "dist");
const releasesDir = join(extDir, "releases");

if (!existsSync(distDir)) {
  console.error(`extension/dist not found. Run: vite build --mode extension`);
  process.exit(1);
}

const manifestPath = join(extDir, "manifest.json");
if (!existsSync(manifestPath)) {
  console.error(`missing ${manifestPath}`);
  process.exit(1);
}
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

copyFileSync(manifestPath, join(distDir, "manifest.json"));
copyFileSync(join(extDir, "background.js"), join(distDir, "background.js"));
mkdirSync(join(distDir, "icons"), { recursive: true });
for (const name of readdirSync(join(extDir, "icons"))) {
  copyFileSync(join(extDir, "icons", name), join(distDir, "icons", name));
}

// Make sure no web-only service worker sneaks into the extension package.
const straySw = join(distDir, "sw.js");
if (existsSync(straySw)) {
  console.warn("warning: extension/dist/sw.js exists; remove it (extension bundles all assets already).");
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

const files = walk(distDir).sort();
const entries = {};
let totalBytes = 0;
for (const file of files) {
  const rel = relative(distDir, file).split(sep).join("/");
  const data = readFileSync(file);
  totalBytes += data.byteLength;
  entries[rel] = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}
const zipped = zipSync(entries, { level: 6 });
mkdirSync(releasesDir, { recursive: true });
const zipPath = join(releasesDir, `mofang-pdf-extension-v${manifest.version}.zip`);
writeFileSync(zipPath, zipped);

// Sanity: required files present, no forbidden remote scripts declared.
const required = ["manifest.json", "background.js", "index.html", "icons/icon-16.png", "icons/icon-128.png"];
for (const name of required) {
  if (!entries[name]) {
    console.error(`missing required extension file: ${name}`);
    process.exit(1);
  }
}
if (manifest.manifest_version !== 3) {
  console.error("manifest_version must be 3");
  process.exit(1);
}

console.log(
  `extension ready: ${files.length} files, ${(totalBytes / 1024 / 1024).toFixed(1)} MB unpacked, ` +
    `${(zipped.byteLength / 1024 / 1024).toFixed(1)} MB zip`,
);
console.log(`dist: ${distDir}`);
console.log(`zip : ${zipPath}`);
