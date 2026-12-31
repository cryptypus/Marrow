import { describe, expect, it } from "vitest";

import { chooseFiles } from "../../src/agents/codeReview";
import { lineOf, parseFindings, placeOf } from "../../src/agents/findings";

const one = { path: "a.ts", line: 3, code: "x()", text: "It fails.", serious: true };

describe("findings of a review", () => {
  it("are read, also with words around them", () => {
    const answer = `Here:\n${JSON.stringify([{ ...one, old: "x()", new: "y()" }])}\nDone`;
    expect(parseFindings(answer, ["a.ts"])).toEqual([
      {
        path: "a.ts",
        line: 3,
        code: "x()",
        text: "It fails.",
        isSerious: true,
        fix: { old: "x()", new: "y()" },
      },
    ]);
    expect(parseFindings("[]", ["a.ts"])).toEqual([]);
  });

  it("are only about files that were sent", () => {
    const answer = JSON.stringify([{ ...one, path: "../../secret" }, one, null, { path: "a.ts" }]);
    expect(parseFindings(answer, ["a.ts"])).toHaveLength(1);
  });

  it("does not take a broken answer for a clean review", () => {
    for (const answer of ["All is well", "[{", '{"path": "a.ts"}']) {
      expect(() => parseFindings(answer, ["a.ts"])).toThrow("not a review");
    }
  });

  it("find their line after the text has moved", () => {
    expect(lineOf(one, "a\n\n\n\n  x()\n")).toBe(5);
    expect(lineOf(one, "x()\na\nb\nx()")).toBe(4);
    expect(lineOf(one, "a\nb")).toBe(2);
  });

  it("are placed only without doubt", () => {
    expect(placeOf("b", "abc")).toBe(1);
    expect(placeOf("b", "abcb")).toBeUndefined();
    expect(placeOf("aa", "aaa")).toBeUndefined();
    expect(placeOf("z", "abc")).toBeUndefined();
  });

  it("says which files were not read", () => {
    const file = (path: string, text: string) => ({ label: path, path, text });
    const files = [file("a", "x"), file(".env", "KEY"), file("big", "x".repeat(60_001))];
    const { context, left } = chooseFiles(files, ["a", "big"]);
    expect(context.map(({ path }) => path)).toEqual(["a"]);
    expect(left).toEqual([".env", "big"]);
  });
});
