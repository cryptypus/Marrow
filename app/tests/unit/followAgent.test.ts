import { describe, expect, it } from "vitest";

import { step } from "../../src/agents/follow";
import type { AgentInfo } from "../../src/host/agents";

const agent = (line: number, more: Partial<AgentInfo> = {}): AgentInfo => ({
  id: "ann",
  name: "Ann",
  device: "",
  owner: "you",
  isOwn: false,
  mood: "working",
  doing: "",
  spot: { path: "a.ts", line, isEditing: false },
  seen: 0,
  ...more,
});

describe("following an agent", () => {
  it("goes along when it goes to another line or file", () => {
    expect(step([agent(1)], [agent(9)], "ann")).toMatchObject({ line: 9 });
    const elsewhere = agent(1, { spot: { path: "b.ts", line: 1, isEditing: true } });
    expect(step([agent(1)], [elsewhere], "ann")).toMatchObject({ path: "b.ts" });
    expect(step(undefined, [agent(3)], "ann")).toMatchObject({ line: 3 });
  });

  it("stays when only its words are new, or it is in no file", () => {
    expect(step([agent(1)], [agent(1, { doing: "Reading" })], "ann")).toBe("stay");
    expect(step([agent(1)], [agent(1, { spot: null })], "ann")).toBe("stay");
  });

  it("stops when it has gone", () => {
    expect(step([agent(1)], [agent(1, { mood: "gone" })], "ann")).toBe("stop");
    expect(step([agent(1)], [], "ann")).toBe("stop");
    expect(step([agent(1)], undefined, "ann")).toBe("stop");
  });
});
