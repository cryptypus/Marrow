import { describe, expect, it } from "vitest";

import { nextTime, whenWords } from "../../src/agents/jobs";

describe("tasks for later", () => {
  const noon = new Date(2027, 0, 1, 12, 0);

  it("take the next time that a clock shows it", () => {
    expect(nextTime("18:30", noon)).toBe(new Date(2027, 0, 1, 18, 30).getTime());
    expect(nextTime("9:05", noon)).toBe(new Date(2027, 0, 2, 9, 5).getTime());
    expect(nextTime("12:00", noon)).toBe(new Date(2027, 0, 2, 12, 0).getTime());
    for (const wrong of ["", "24:00", "12:60", "noon", "12"]) {
      expect(nextTime(wrong, noon)).toBeUndefined();
    }
  });

  it("say when they are done", () => {
    expect(whenWords({ is: "every", minutes: 1440 })).toBe("Every day");
    expect(whenWords({ is: "every", minutes: 30 })).toBe("Every 30 minutes");
    expect(whenWords({ is: "commit" })).toBe("After each commit");
  });
});
