import { defineConfig } from "vitest/config";

/** Drives the built app itself. See tests/app/launch.ts. */
export default defineConfig({
  test: {
    include: ["tests/app/**/*.test.ts"],
    testTimeout: process.env["CI"] ? 180_000 : 90_000,
    hookTimeout: 40_000,
    // Each test starts an app of its own, and each app has a web view.
    maxConcurrency: process.env["CI"] ? 1 : 3,
    fileParallelism: false,
  },
});
