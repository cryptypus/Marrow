import { describe, expect, it } from "vitest";

import { difference } from "../../src/documents/change";
import { isTooMuch } from "../../src/documents/documents";
import { decode, encode } from "../../src/documents/encoding";
import { rankFiles } from "../../src/components/palette";
import { globToRegExp, typedPatterns } from "../../src/utils/globs";
import { fuzzyScore } from "../../src/utils/fuzzy";

describe("encodings", () => {
  it("writes back exactly the bytes it read", () => {
    const files = [
      [0x68, 0x69],
      [0xef, 0xbb, 0xbf, 0x68, 0xc3, 0xa9],
      [0xff, 0xfe, 0x68, 0x00, 0x3d, 0xd8, 0x00, 0xde],
      [0xfe, 0xff, 0x00, 0x68],
      // Windows 1252, with a byte that has no character of its own.
      [0x63, 0x61, 0x66, 0xe9, 0x81, 0x80],
    ];
    for (const bytes of files) {
      const decoded = decode(new Uint8Array(bytes));
      expect(decoded).toBeDefined();
      expect([...encode(decoded?.text ?? "", decoded?.encoding ?? "utf8")]).toEqual(bytes);
    }
  });

  it("does not take a picture for text", () => {
    expect(decode(new Uint8Array([0x89, 0x50, 0x00, 0x01]))).toBeUndefined();
  });
});

describe("difference", () => {
  const apply = (before: string, after: string) => {
    const found = difference(before, after);
    return found ? before.slice(0, found.start) + found.text + before.slice(found.end) : before;
  };

  it("covers only what changed", () => {
    expect(difference("one two three", "one 2 three")).toEqual({ start: 4, end: 7, text: "2" });
    expect(difference("same", "same")).toBeUndefined();
  });

  it("is right when the ends overlap", () => {
    for (const [before, after] of [
      ["aa", "aaa"],
      ["aaa", "aa"],
      ["", "x"],
      ["abab", "ab"],
    ] as const) {
      expect(apply(before, after)).toBe(after);
    }
  });
});

it("sees which files are too much for colours and language help", () => {
  const lines = "a line of ordinary length\n".repeat(20_000);
  expect(isTooMuch(lines)).toBe(false);
  expect(isTooMuch(`${lines}${"x".repeat(100_001)}`)).toBe(true);
  expect(isTooMuch(`${lines}${"x".repeat(100_001)}\n${lines}`)).toBe(true);
  expect(isTooMuch("")).toBe(false);
});

describe("patterns", () => {
  it("matches folders and all in them", () => {
    const modules = globToRegExp("**/node_modules");
    expect(modules.test("a/node_modules/b/c.js")).toBe(true);
    expect(modules.test("a/node_modules_old/c.js")).toBe(false);
    expect(globToRegExp("**/*.{ts,tsx}").test("src/app.tsx")).toBe(true);
    expect(globToRegExp("*.ts").test("src/app.ts")).toBe(false);
  });

  it("looks anywhere for typed names, unless they start with ./", () => {
    expect(typedPatterns("src, ./docs")).toEqual(["**/src", "**/src/**", "docs", "docs/**"]);
    expect(typedPatterns("*.{ts,tsx}")).toHaveLength(2);
  });

  it("treats regex punctuation in glob literals as filename text", () => {
    const pattern = globToRegExp("**/report[1].(draft)++.*");
    expect(pattern.test("src/report[1].(draft)++.txt")).toBe(true);
    expect(pattern.test("src/report1Xdraft.txt")).toBe(false);
    expect(globToRegExp(String.raw`a\b\c`).test(String.raw`a\b\c`)).toBe(true);
  });
});

describe("finding files", () => {
  it("puts names before folders", () => {
    const files = ["/work/main/other.rs", "/work/src/main.rs", "/work/src/domain.rs"];
    expect(rankFiles("main", files, "/work")[0]).toBe("/work/src/main.rs");
  });

  it("needs every letter in order", () => {
    expect(fuzzyScore("abc", "axbxc")).toBeDefined();
    expect(fuzzyScore("acb", "abc")).toBeUndefined();
  });
});
