import { describe, expect, it } from "vitest";

import { exportProfile, importProfile } from "../../src/sessions/profiles";
import {
  clearTimeline,
  recordTimelineEvent,
  searchTimeline,
  setTimelineRetention,
  useTimeline,
} from "../../src/sessions/timeline";

describe("Validated profile import and export", () => {
  it("exports portable settings and excludes machine-wide settings and secrets", () => {
    const { bundle, excludedKeys } = exportProfile("Work", {
      "workbench.colorTheme": "mirage",
      "editor.fontSize": 15,
      "terminal.integrated.defaultProfile": "PowerShell",
      "ai.models": { custom: { provider: "openai", model: "gpt-4" } },
      "marrow.languageServers": { rust: false },
      "workbench.hiddenParts": { "title.browser": true },
      "editor.fontFamily": "sk-1234567890abcdefghijklmnop",
      "custom.api_key": "secret",
    });

    expect(bundle.schemaVersion).toBe(1);
    expect(bundle.name).toBe("Work");
    expect(bundle.settings).toEqual({
      "workbench.colorTheme": "mirage",
      "editor.fontSize": 15,
    });
    expect(excludedKeys).toEqual(
      expect.arrayContaining([
        "terminal.integrated.defaultProfile",
        "ai.models",
        "marrow.languageServers",
        "workbench.hiddenParts",
        "editor.fontFamily",
        "custom.api_key",
      ]),
    );
  });

  it("validates imported profiles and rejects invalid, machine-wide, and secret entries", () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      name: "Shared",
      settings: {
        "editor.fontSize": 14,
        "editor.tabSize": 4,
        "editor.lineHeight": 9999,
        "ai.models": {},
        "workbench.hiddenParts": {},
        "editor.fontFamily": "ghp_abcdefghijklmnopqrstuvwxyz1234",
        "unknown.key": true,
      },
    });

    const result = importProfile(raw);
    expect(result.name).toBe("Shared");
    expect(result.accepted).toEqual({
      "editor.fontSize": 14,
      "editor.tabSize": 4,
    });
    const rejectedKeys = result.rejected.map((r) => r.key);
    expect(rejectedKeys).toEqual(
      expect.arrayContaining([
        "editor.lineHeight",
        "ai.models",
        "workbench.hiddenParts",
        "editor.fontFamily",
        "unknown.key",
      ]),
    );
  });

  it("rejects unsupported schema versions", () => {
    expect(() => importProfile(JSON.stringify({ schemaVersion: 2, settings: {} }))).toThrow(
      /schemaVersion/,
    );
  });
});

describe("Searchable session timeline with retention", () => {
  it("records, searches, and enforces retention limits", () => {
    clearTimeline();
    setTimelineRetention(10);
    for (let i = 1; i <= 15; i++) {
      recordTimelineEvent({
        kind: i % 2 === 0 ? "test" : "edit",
        title: `Event ${i}`,
        path: i === 15 ? "src/app.ts" : undefined,
      });
    }
    const events = useTimeline.getState().events;
    expect(events).toHaveLength(10);
    expect(events[0]?.title).toBe("Event 6");
    expect(events[9]?.title).toBe("Event 15");

    const found = searchTimeline(events, "src/app.ts");
    expect(found).toHaveLength(1);
    expect(found[0]?.title).toBe("Event 15");

    const testsOnly = searchTimeline(events, "", "test");
    expect(testsOnly.every((e) => e.kind === "test")).toBe(true);
  });
});
