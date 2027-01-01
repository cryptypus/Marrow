import { describe, expect, it } from "vitest";
import { evaluateScript } from "../../src/plugins/script";

describe("plugin JavaScript", () => {
  it("transforms text and receives the language ID", async () => {
    await expect(
      evaluateScript({
        source: "(input, language) => language + ': ' + input.toUpperCase()",
        input: "hello",
        language: "plaintext",
      }),
    ).resolves.toBe("plaintext: HELLO");
  });

  it("keeps browser, network and application globals out of the context", async () => {
    await expect(
      evaluateScript({
        source:
          "() => [typeof fetch, typeof document, typeof window, typeof __TAURI_INTERNALS__].join(',')",
        input: "",
        language: "",
      }),
    ).resolves.toBe("undefined,undefined,undefined,undefined");
  });

  it("interrupts unbounded scripts", async () => {
    await expect(
      evaluateScript({
        source: "() => { while (true) {} }",
        input: "",
        language: "",
      }),
    ).rejects.toThrow(/interrupt/i);
  });
});
