import { describe, expect, it } from "vitest";

import { describeIndex, describeMeaning } from "../../src/agents/IndexPart";
import { hitItem, projectSymbolItem } from "../../src/agents/indexSearch";

describe("the project's index", () => {
  it("shows where something is", () => {
    const symbol = projectSymbolItem(
      { name: "open", kind: "function", path: "src/a.rs", line: 7 },
      null,
    );
    expect(symbol).toMatchObject({ label: "open", detail: "src/a.rs:7" });
    const hit = hitItem({ path: "src/a.rs", line: 7, text: "fn open() {}" });
    expect(hit).toMatchObject({ label: "src/a.rs:7", detail: "fn open() {}" });
  });

  it("says how far it is, and never that plain search is by meaning", () => {
    const status = { files: 2, symbols: 5, waiting: 0, meaning: null };
    expect(describeIndex(status)).toBe("2 files, 5 symbols");
    expect(describeIndex({ ...status, waiting: 3 })).toBe("2 files, 5 symbols, 3 files to read");
    expect(describeMeaning(null)).toBe("Search by meaning is off");
    const meaning = { model: "m", pieces: 9, waiting: 0, isFull: false, problem: null };
    expect(describeMeaning(meaning)).toBe("Search by meaning: 9 pieces");
    expect(describeMeaning({ ...meaning, isFull: true })).toContain("more than fits");
    expect(describeMeaning({ ...meaning, problem: "No key" })).toContain("No key");
  });
});
