import { defineConfig } from "vitest/config";

/** With the programs that are installed on this computer. */
export default defineConfig({ test: { include: ["tests/real/**/*.test.ts"] } });
