import { describe, expect, it } from "vitest";

import { hidingRule, isPart, PART_NAMES, partsOf, withPart } from "../../src/layout/parts";

describe("parts of the window", () => {
  it("hides only parts that exist, and shows them again", () => {
    const hidden = withPart({}, "status.branch");
    expect(hidingRule({ ...hidden, 'x"]{}': true })).toBe(
      '[data-part="status.branch"]{display:none!important}',
    );
    expect(hidingRule(withPart(hidden, "status.branch"))).toBe("");
  });

  it("names every part once", () => {
    expect(partsOf("tabs")).toEqual(["tabs", "tabs.faces", "tabs.buttons"]);
    expect(Object.keys(PART_NAMES).every(isPart)).toBe(true);
  });
});
