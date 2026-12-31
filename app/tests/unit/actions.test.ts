import { describe, expect, it } from "vitest";

import {
  arrange,
  BUILT_IN,
  type Clicked,
  mergeActions,
  spotsOf,
  wordsFor,
} from "../../src/agents/actionList";
import { blockAt } from "../../src/agents/blocks";
import { problemWith } from "../../src/settings/schema";
import { lastFailure } from "../../src/terminals/failures";

const problem = { path: "/p/a.ts", line: 1, message: "No", isError: true };
const inEditor = (more: object): Clicked => ({
  place: "editor",
  at: {
    path: "/p/a.ts",
    line: 1,
    hasSelection: false,
    word: undefined,
    isReadOnly: false,
    problem: undefined,
    knows: new Set<string>(),
    ...more,
  },
});
const menu = (clicked: Clicked, changes = {}) => {
  const { first, top, more } = arrange(mergeActions(changes), spotsOf(clicked));
  const ids = (list: { id: string }[]) => list.map(({ id }) => id);
  return { first: ids(first), top: ids(top), more: ids(more) };
};

describe("what AI offers", () => {
  it("depends on what was clicked", () => {
    expect(spotsOf(inEditor({ hasSelection: true, word: "a" }))).toEqual(["selection"]);
    expect(spotsOf(inEditor({ word: "a" }))).toEqual(["symbol"]);
    expect(spotsOf(inEditor({}))).toEqual(["space"]);
    expect(spotsOf(inEditor({ word: "a", problem }))).toEqual(["problem", "symbol"]);
    expect(menu(inEditor({ hasSelection: true })).more).toEqual([
      "repair",
      "improve",
      "simplify",
      "comments",
      "tests",
      "convert",
    ]);
  });

  it("puts the fix first when something is broken, and little beside the question", () => {
    expect(menu({ place: "problem", at: problem })).toEqual({
      first: ["fix"],
      top: [],
      more: ["explain", "fixAll"],
    });
    for (const action of BUILT_IN) {
      for (const spot of action.on) {
        const { first, top } = arrange([...BUILT_IN], [spot]);
        expect(first.length + top.length).toBeLessThanOrEqual(2);
      }
    }
  });

  it("explains what the debugger shows, and can fix it", () => {
    const variable = { name: "a", value: "1", variablesReference: 0 };
    const clicked: Clicked = { place: "debug.variable", at: { variable, parent: 1 } };
    expect(menu(clicked)).toEqual({ first: [], top: ["why"], more: ["fixPaused"] });
  });

  it("offers conflicts a resolution and no message", () => {
    const change = { path: "a", kind: "conflict", staged: false } as const;
    const { top, more } = menu({ place: "git.change", at: { changes: [change] } });
    expect([...top, ...more]).toContain("resolve");
    expect([...top, ...more]).not.toContain("commitMessage");
  });

  it("has no two actions of one name", () => {
    expect(new Set(BUILT_IN.map(({ id }) => id)).size).toBe(BUILT_IN.length);
  });
});

describe("the user's changes", () => {
  it("hides, moves, pins and gives another model", () => {
    const clicked = inEditor({ hasSelection: true });
    expect(menu(clicked, { improve: { isHidden: true } }).more).not.toContain("improve");
    expect(menu(clicked, { convert: { order: -1 } }).more[0]).toBe("convert");
    expect(menu(clicked, { simplify: { isTop: true } }).top).toEqual([
      "edit",
      "explain",
      "simplify",
    ]);
    const [fix] = mergeActions({ fix: { model: "Small" } });
    expect(fix).toMatchObject({ id: "fix", model: "Small" });
  });

  it("adds actions, but only where they can work", () => {
    const own = { name: "Shout", wish: "Louder: {it}", does: "edit", on: ["selection", "folder"] };
    const all = mergeActions({ "my-shout": own as never, nameless: { wish: "x" } });
    const added = all.filter(({ isOwn }) => isOwn);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ id: "my-shout", on: ["selection"], does: "edit" });
  });

  it("refuses a setting that is none", () => {
    expect(problemWith("ai.actions", { a: { name: "A", on: ["file"] } })).toBeUndefined();
    expect(problemWith("ai.actions", { a: { does: "delete" } })).toBeDefined();
    expect(problemWith("ai.actions", { a: { on: "file" } })).toBeDefined();
  });

  it("puts a name into a wish as it is", () => {
    expect(wordsFor("Fix {it}", "$& costs $1")).toBe("Fix $& costs $1");
  });
});

describe("the block a line belongs to", () => {
  const typescript = [
    "const a = 1;",
    "",
    "function sum(list) {",
    "  let all = 0;",
    "",
    "  for (const one of list) {",
    "    all += one;",
    "  }",
    "  return all;",
    "}",
    "",
    "sum([]);",
  ];

  it("follows the indentation", () => {
    expect(blockAt(typescript, 3)).toEqual([3, 10]);
    expect(blockAt(typescript, 4)).toEqual([3, 10]);
    expect(blockAt(typescript, 7)).toEqual([6, 8]);
    expect(blockAt(typescript, 10)).toEqual([3, 10]);
    expect(blockAt(typescript, 1)).toEqual([1, 1]);
    expect(blockAt(typescript, 12)).toEqual([12, 12]);
  });

  it("works without brackets too", () => {
    const python = [
      "def a():",
      "    if x:",
      "        y()",
      "    return 1",
      "",
      "def b():",
      "    pass",
    ];
    expect(blockAt(python, 1)).toEqual([1, 4]);
    expect(blockAt(python, 3)).toEqual([2, 3]);
    expect(blockAt(python, 6)).toEqual([6, 7]);
  });

  it("keeps the other side of an if", () => {
    const text = ["if (a) {", "  b();", "} else {", "  c();", "}", "d();"];
    expect(blockAt(text, 1)).toEqual([1, 5]);
  });
});

it("finds the last line of a terminal that says what went wrong", () => {
  expect(lastFailure("error: a\nok\n  error: b\n$ ")).toBe("error: b");
  expect(lastFailure("all is well")).toBeUndefined();
});
