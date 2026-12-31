import { describe, expect, it } from "vitest";

import { originOf, sortFacts } from "../../src/agents/memory";
import type { Fact } from "../../src/host/agents";

const fact = (id: number, more: Partial<Fact> = {}): Fact => ({
  id,
  kind: "decision",
  text: `Fact ${id}`,
  origin: { agent: null, name: "You", task: null, at: id * 1000 },
  isApproved: true,
  edited: null,
  ...more,
});

describe("the project's memory", () => {
  it("keeps suggestions apart from what counts", () => {
    const { suggested, approved } = sortFacts([fact(1), fact(2, { isApproved: false }), fact(3)]);
    expect(suggested.map(({ id }) => id)).toEqual([2]);
    expect(approved.map(({ id }) => id)).toEqual([3, 1]);
  });

  it("says where an entry came from", () => {
    const origin = { agent: "codex-1", name: "Codex", task: 4, at: 0 };
    expect(originOf(fact(1, { origin }))).toMatch(/^Codex, task 4, /);
    expect(originOf(fact(1, { edited: 5 }))).toMatch(/changed by you$/);
  });
});
