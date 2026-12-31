import { describe, expect, it } from "vitest";

import { showAs, singleGroup, splitGroup } from "../../src/layout/editors";
import { parseLayout, VERSION } from "../../src/layout/saved";
import { DEFAULT_SHELL } from "../../src/layout/shell";
import { byteRow, PART, partCount } from "../../src/viewers/bytes";
import { sizeLabel, timeLabel } from "../../src/viewers/file";
import { headingName, linkTarget } from "../../src/viewers/markdown";
import { possibleViews, usualView } from "../../src/viewers/kinds";
import { nextZoom } from "../../src/viewers/zoom";

describe("viewers", () => {
  it("choose by the ending of the name", () => {
    expect(usualView("/a/Photo.JPG")).toBe("image");
    expect(usualView("/a/clip.webm")).toBe("video");
    expect(usualView("/a/paper.pdf")).toBe("pdf");
    // TypeScript, not the video format with the same ending.
    expect(usualView("/a/main.ts")).toBe("text");
    expect(usualView("/a/.png")).toBe("text");
    expect(possibleViews("/a/logo.svg")).toEqual(["text", "image", "bytes"]);
    expect(possibleViews("/a/logo.png")).toEqual(["image", "text", "bytes"]);
  });

  it("are kept in the saved layout, and nonsense is not", () => {
    const saved = (as: unknown) => ({
      version: VERSION,
      editors: singleGroup({ type: "file", path: "/a.svg", as: as as "image" }),
      shell: DEFAULT_SHELL,
    });
    expect(parseLayout(saved("image"))?.editors).toEqual(saved("image").editors);
    expect(parseLayout(saved("film"))).toBeUndefined();
  });

  it("zoom in steps, also from between two of them", () => {
    expect(nextZoom(1, 1)).toBe(1.5);
    expect(nextZoom(0.37, 1)).toBe(0.5);
    expect(nextZoom(0.37, -1)).toBe(0.3);
    expect(nextZoom(20, 1)).toBe(20);
  });

  it("lay bytes out in rows and large files in parts", () => {
    const row = byteRow(new Uint8Array([0x4d, 0x5a, 0, 0xff]), 16, 8);
    expect(row).toMatchObject({ address: "00000010", text: "MZ.." });
    expect(row.bytes.trim()).toBe("4D 5A 00 FF");
    expect(byteRow(new Uint8Array(16), 0, 8).bytes).toHaveLength(48);
    expect([0, 1, PART, PART + 1].map(partCount)).toEqual([1, 1, 1, 2]);
  });

  it("find what links in Markdown mean", () => {
    const taken = new Set<string>();
    expect(headingName("What’s new in 1.0?", taken)).toBe("whats-new-in-10");
    expect(headingName("What’s new in 1.0?", taken)).toBe("whats-new-in-10-1");
    expect(linkTarget("https://a.b/c")).toEqual({ kind: "web", address: "https://a.b/c" });
    expect(linkTarget("#a%20b")).toEqual({ kind: "heading", name: "a b" });
    expect(linkTarget("../a%20b.md#part")).toEqual({ kind: "file", path: "../a b.md" });
    expect(linkTarget("javascript:alert(1)")).toBeUndefined();
    expect(linkTarget("//a.b/c")).toBeUndefined();
  });

  it("show a file differently in one group only", () => {
    const one = singleGroup({ type: "file", path: "/a.md" });
    const two = splitGroup(one, "1", "right", { type: "file", path: "/a.md", as: "markdown" });
    const back = showAs(two, "2", "file:/a.md", undefined);
    expect(back.groups["2"]?.tabs[0]?.input).toEqual({ type: "file", path: "/a.md" });
    expect(showAs(two, "1", "file:/a.md", "bytes").groups["2"]).toEqual(two.groups["2"]);
  });

  it("say sizes and times in words people use", () => {
    expect([1, 1023, 1024, 1_048_575, 5_000_000_000].map(sizeLabel)).toEqual([
      "1 byte",
      "1023 bytes",
      "1.00 KB",
      "1.00 MB",
      "4.66 GB",
    ]);
    expect([5, 65, 3665].map(timeLabel)).toEqual(["0:05", "1:05", "1:01:05"]);
  });
});
