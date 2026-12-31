import { describe, expect, it } from "vitest";

import { isAsleep } from "../../src/agents/store";
import type { Seat, Wake } from "../../src/host/agents";

const seat = (wake: Partial<Wake> | null, more: Partial<Seat> = {}): Seat => ({
  id: "codex-1",
  name: "Codex",
  program: "codex",
  isOwn: false,
  isConnected: false,
  standing: null,
  stopped: null,
  usage: { input: 0, output: 0, steps: 0 },
  recent: [],
  changed: [],
  wake: wake && {
    line: "codex exec resume {session}",
    isAllowed: true,
    isKnown: true,
    isWaking: false,
    problem: null,
    ...wake,
  },
  ...more,
});

describe("an agent that has closed", () => {
  it("is asleep only if its owner allowed waking and its session is known", () => {
    expect(isAsleep(seat({}))).toBe(true);
    expect(isAsleep(seat({ isAllowed: false }))).toBe(false);
    expect(isAsleep(seat({ isKnown: false }))).toBe(false);
    expect(isAsleep(seat(null))).toBe(false);
  });

  it("is not asleep while it is there, is being woken, or was stopped", () => {
    expect(isAsleep(seat({}, { isConnected: true }))).toBe(false);
    expect(isAsleep(seat({ isWaking: true }))).toBe(false);
    expect(isAsleep(seat({}, { stopped: "Stopped by you" }))).toBe(false);
  });
});
