#!/usr/bin/env node
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";

const root = resolve(process.argv[2] || "dist");
const port = Number(process.argv[3] || 6006);
const host = process.argv[4] || "0.0.0.0";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".otf": "font/otf",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".gz": "application/gzip",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".zip": "application/zip",
};

function safePath(urlPath) {
  const decoded = decodeURIComponent(urlPath.split("?")[0]);
  const normalized = normalize(decoded).replace(/^(\.\.[/\\])+/, "");
  const full = join(root, normalized);
  if (!full.startsWith(root)) return null;
  return full;
}

const server = createServer((req, res) => {
  if (!req.url) {
    res.writeHead(400).end("Bad Request");
    return;
  }
  let filePath = safePath(req.url);
  if (!filePath) {
    res.writeHead(403).end("Forbidden");
    return;
  }
  let isSpaFallback = false;
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    const ext = extname(filePath);
    if (!ext || ext === ".html") {
      filePath = join(root, "index.html");
      isSpaFallback = true;
    } else {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not Found");
      return;
    }
  }
  const stat = statSync(filePath);
  const ext = extname(filePath).toLowerCase();
  const base = filePath.split(/[/\\]/).pop() || "";
  const noCache = base === "sw.js" || base === "index.html" || isSpaFallback || base === "manifest.webmanifest";
  const headers = {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Content-Length": stat.size,
    "Cache-Control": noCache ? "no-cache" : "public, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (base === "sw.js") headers["Service-Worker-Allowed"] = "/";
  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
});

server.listen(port, host, () => {
  console.log(`墨方 PDF preview: http://localhost:${port}  (serving ${root})`);
});
