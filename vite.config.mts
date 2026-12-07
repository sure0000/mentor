import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { visualizer } from "rollup-plugin-visualizer";

export default defineConfig(({ command }) => ({
  base: command === "build" ? "./" : "/",
  plugins: [
    react(),
    nodePolyfills({
      globals: {
        Buffer: true,
        global: true,
        process: true,
      },
    }),
    ...(process.env.ANALYZE
      ? [
          visualizer({
            filename: "build/stats.html",
            gzipSize: true,
            brotliSize: true,
          }),
        ]
      : []),
  ],
  server: {
    port: 3000,
    host: "127.0.0.1",
    strictPort: false,
    warmup: {
      clientFiles: [
        "./src/index.tsx",
        "./src/router/index.tsx",
        "./src/pages/manager/index.tsx",
        "./src/pages/reader/index.tsx",
      ],
    },
  },
  build: {
    outDir: "build",
    assetsDir: "static",
    sourcemap: false,
    target: "chrome130",
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      // AI 伴读：全书文本提取器是独立页面（见 docs/ai-reading/decisions.md）
      input: {
        main: "index.html",
        extractor: "extractor.html",
      },
      output: {
        manualChunks(id) {
          if (id.includes("assets/lib/kookit")) {
            return "kookit";
          }
          // 简繁字典约 1MB，只在书城检索中文书名时按需加载，不并入 vendor
          if (id.includes("node_modules/opencc-js")) {
            return "opencc";
          }
          if (id.includes("node_modules")) {
            return "vendor";
          }
        },
      },
    },
  },
  json: {
    namedExports: false,
  },
  optimizeDeps: {
    include: [
      "buffer",
      "axios",
      "crypto-js",
      "megajs",
      "sse.js",
      "webdav/dist/web/index.js",
      "@aws-sdk/client-s3",
      "chardet",
      "fflate",
      "js-untar",
      "jszip",
      "mammoth",
      "marked",
      "mhtml2html",
      "rangy/lib/rangy-core.js",
      "rangy/lib/rangy-textrange",
      "underscore",
      "liteofd",
      "@web-ppt/core",
    ],
    esbuildOptions: {
      target: "chrome130",
    },
  },
}));
