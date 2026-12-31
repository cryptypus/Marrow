import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

import { fileIcons } from "./vite.icons.ts";
import { pdfFiles } from "./vite.pdf.ts";

export default defineConfig({
  plugins: [react(), tailwindcss(), fileIcons(), pdfFiles()],
  clearScreen: false,
  server: {
    port: 5193,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  worker: { format: "es" },
  // Inlined files would be data: URLs, which the content security policy blocks.
  build: { target: "es2023", assetsInlineLimit: 0, chunkSizeWarningLimit: 8_000 },
  test: {
    environment: "jsdom",
    include: ["tests/unit/**/*.test.{ts,tsx}"],
    restoreMocks: true,
  },
});
