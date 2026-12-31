import { describe, expect, it } from "vitest";

import { diffLines } from "../../src/agents/lines";
import { settle } from "../../src/agents/marks";
import { keptFiles } from "../../src/agents/store";
import { parseLog } from "../../src/git/parse";
import type { AgentsState } from "../../src/host/agents";

describe("both sides of a clash", () => {
  const marked = "a\n<<<<<<< yours\nmine\n=======\ntheirs\n>>>>>>> in the project\nz\n";

  it("takes one side, or both", () => {
    expect(settle(marked, "agent")).toBe("a\nmine\nz\n");
    expect(settle(marked, "project")).toBe("a\ntheirs\nz\n");
    expect(settle(marked, "both")).toBe("a\nmine\ntheirs\nz\n");
  });

  it("leaves lines alone that only look like marks", () => {
    expect(settle("title\n=======\ntext\n", "agent")).toBe("title\n=======\ntext\n");
  });
});

describe("the text of Edit with AI", () => {
  const show = (before: string, after: string, isWhole = true) =>
    diffLines(before, after, isWhole).map(({ kind, text }) => `${kind} ${text}`);

  it("shows what goes and what comes", () => {
    expect(show("a\nb\nc", "a\nB\nc")).toEqual(["same a", "gone b", "new B", "same c"]);
    expect(show("", "x")).toEqual(["new x"]);
    expect(show("x", "")).toEqual(["gone x"]);
  });

  it("calls nothing gone while the answer is still coming", () => {
    expect(show("a\nb", "a", false)).toEqual(["new a"]);
  });
});

describe("the last commits", () => {
  it("knows the last one, its names, and what is not pushed", () => {
    const line = (...fields: string[]) => fields.join("\u001f");
    const text = [
      line("aaa", "Ana", "10", "HEAD -> main, tag: v1", "Second, with a comma"),
      line("bbb", "Ben", "5", "", "First"),
      "",
    ].join("\n");
    const [second, first] = parseLog(text, new Set(["aaa"]));
    expect(second).toMatchObject({ refs: ["main", "tag: v1"], isLast: true, isPushed: false });
    expect(second?.title).toBe("Second, with a comma");
    expect(first).toMatchObject({ at: 5000, refs: [], isLast: false, isPushed: true });
  });
});

describe("agents that are gone", () => {
  it("only show the files they still keep from others", () => {
    const one = (id: string, mood: string) => ({ id, name: id, mood });
    const hold = (id: string, path: string) => ({ agent: id, path, wanted: [] });
    const view = {
      agents: [one("ann", "gone"), one("bob", "working"), one("cat", "gone")],
      holds: [hold("ann", "a.ts"), hold("ann", "done.ts"), hold("bob", "b.ts")],
      works: [{ agent: "ann", verdict: "waiting", paths: ["done.ts"] }],
    } as unknown as AgentsState;
    expect(keptFiles(view).map((file) => [file.path, file.agent.id])).toEqual([["a.ts", "ann"]]);
  });
});
