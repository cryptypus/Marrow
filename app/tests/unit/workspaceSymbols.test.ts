import { expect, it } from "vitest";
import { mergeProjectSymbols, projectSymbol } from "../../src/languages/workspaceSymbols";

const location = {
  uri: "file:///work/src/code.ts",
  range: { start: { line: 8, character: 4 }, end: { line: 8, character: 12 } },
};
const symbol = { name: "run", kind: 12 as const, location };

it("maps precise server locations and keeps them ahead of index matches", () => {
  const exact = projectSymbol(symbol, () => "/work/src/code.ts", "/work");
  expect(exact).toEqual({ name: "run", path: "/work/src/code.ts", line: 9, column: 5, kind: 12 });
  const indexed = { name: "run", path: "/work/src/code.ts", line: 9 };
  expect(mergeProjectSymbols(exact ? [exact] : [], [indexed])).toEqual([exact]);
});

it("excludes symbols outside the current folder and non-file locations", () => {
  expect(projectSymbol(symbol, () => "/outside/code.ts", "/work")).toBeUndefined();
  expect(projectSymbol(symbol, () => "/work/../outside/code.ts", "/work")).toBeUndefined();
  expect(
    projectSymbol(
      { ...symbol, location: { ...location, uri: "https://example.com/code.ts" } },
      () => "/work/src/code.ts",
      "/work",
    ),
  ).toBeUndefined();
});
