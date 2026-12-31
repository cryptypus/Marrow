import { defineConfig } from "vitest/config";

/** Draws parts of the interface in a browser without a window. Needs Microsoft Edge. */
export default defineConfig({
  test: { include: ["tests/look/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 30_000 },
});
