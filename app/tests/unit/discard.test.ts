import { describe, expect, it } from "vitest";

import { discardQuestion } from "../../src/git/discard";
import type { Change } from "../../src/git/parse";

const change = (kind: Change["kind"], path = "a.txt"): Change => ({ kind, path, staged: false });
const fresh = [change("untracked"), change("untracked", "b.txt")];

describe("discarding", () => {
  it("refuses to empty a project that was never committed", () => {
    expect(discardQuestion(fresh, false)).toHaveProperty("refusal");
    expect(discardQuestion([change("untracked")], false)).toMatchObject({
      title: "Delete “a.txt”?",
    });
  });

  it("deletes new files only when that was chosen, and not with Enter alone", () => {
    const question = discardQuestion(fresh, true);
    expect(question).toEqual({
      title: "Delete 2 new files?",
      message: "Git has no copy of them. They go to the bin.",
      choices: [{ id: "delete", label: "Delete 2 new files" }],
    });
    expect(discardQuestion([change("modified"), ...fresh], true)).toMatchObject({
      title: "Discard changes in 1 file?",
      choices: [{ id: "delete" }, { id: "discard", primary: true }],
    });
  });

  it("names a single file", () => {
    expect(discardQuestion([change("modified")], true)).toMatchObject({
      title: "Discard changes in a.txt?",
      choices: [{ id: "discard" }],
    });
  });
});
