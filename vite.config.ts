import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vitest/config";

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

function cspPlugin(): Plugin {
  return {
    name: "mofang-csp",
    apply: "build",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html.replace(
          "<!--CSP-->",
          `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
        );
      },
    },
  };
}

export default defineConfig(({ mode }) => {
  const isExtension = mode === "extension";
  return {
    base: isExtension ? "./" : "/",
    plugins: [react(), tailwindcss(), ...(isExtension ? [] : [cspPlugin()])],
    worker: { format: "es" },
    build: {
      target: "es2022",
      sourcemap: false,
      chunkSizeWarningLimit: 2000,
      ...(isExtension ? { outDir: "extension/dist", emptyOutDir: true } : {}),
    },
    optimizeDeps: {
      exclude: ["@hyzyla/pdfium", "pdfjs-dist"],
    },
    server: { host: "0.0.0.0", port: 5173 },
    preview: { host: "0.0.0.0", port: 6006 },
    test: {
      environment: "node",
      include: ["tests/unit/**/*.test.ts"],
      testTimeout: 30000,
    },
  };
});
