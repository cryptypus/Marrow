import { describe, expect, it } from "vitest";

import { DEFAULTS, merge, problemWith } from "../../src/settings/schema";

describe("update settings", () => {
  it("defaults to manual update checks with checkOnStartup enabled", () => {
    expect(DEFAULTS["marrow.updates.mode"]).toBe("manual");
    expect(DEFAULTS["marrow.updates.checkOnStartup"]).toBe(true);
  });

  it("validates update mode values", () => {
    expect(problemWith("marrow.updates.mode", "auto")).toBeUndefined();
    expect(problemWith("marrow.updates.mode", "notify")).toBeUndefined();
    expect(problemWith("marrow.updates.mode", "manual")).toBeUndefined();
    expect(problemWith("marrow.updates.mode", "always")).toContain("must be one of");
  });

  it("ignores project-level overrides for update settings (ownOnly)", () => {
    const merged = merge(
      { "marrow.updates.mode": "manual", "marrow.updates.checkOnStartup": false },
      { "marrow.updates.mode": "auto", "marrow.updates.checkOnStartup": true },
    );
    expect(merged.settings["marrow.updates.mode"]).toBe("manual");
    expect(merged.settings["marrow.updates.checkOnStartup"]).toBe(false);
    expect(merged.problems).toHaveLength(2);
  });
});
