import { describe, expect, it } from "vitest";
import { parseManifest } from "../../src/plugins/manifest";

const manifest = {
  apiVersion: 1,
  id: "project-tools",
  name: "Project Tools",
  commands: [
    {
      id: "docs",
      title: "Open Docs",
      actions: [{ type: "openBrowser", url: "https://example.com" }, { type: "toggleSidebar" }],
    },
  ],
};

describe("plugin manifests", () => {
  it("validates ordered actions and normalizes the browser address", () => {
    expect(parseManifest(JSON.stringify(manifest)).commands[0]?.actions).toEqual([
      { type: "openBrowser", url: "https://example.com/" },
      { type: "toggleSidebar" },
    ]);
  });

  it("rejects duplicate command IDs and unsupported API versions", () => {
    expect(() => parseManifest(JSON.stringify({ ...manifest, apiVersion: 3 }))).toThrow(
      "version 1 or 2",
    );
    expect(() =>
      parseManifest(
        JSON.stringify({
          ...manifest,
          commands: [...manifest.commands, ...manifest.commands],
        }),
      ),
    ).toThrow("Duplicate");
  });

  it("validates UI command references and appearance values", () => {
    const v2 = { ...manifest, apiVersion: 2, toolbar: [{ label: "Docs", command: "docs" }] };
    expect(parseManifest(JSON.stringify(v2)).toolbar).toEqual(v2.toolbar);
    expect(() =>
      parseManifest(
        JSON.stringify({
          ...v2,
          statusBar: [{ label: "Broken", command: "missing" }],
        }),
      ),
    ).toThrow("Unknown button command");
    expect(() =>
      parseManifest(
        JSON.stringify({
          ...v2,
          appearance: { colors: { accent: "url(https://example.com)" } },
        }),
      ),
    ).toThrow("Invalid hex color");
    const full = {
      ...v2,
      commands: [
        {
          id: "docs",
          title: "Open Tools",
          actions: [
            { type: "openPanel", panel: "tools" },
            { type: "script", source: "() => 'hello'", input: "none", output: "message" },
            { type: "insertText", text: "hello" },
          ],
        },
      ],
      panels: [{ id: "tools", title: "Tools", text: "Tools panel" }],
      appearance: { uiFont: "Arial" },
    };
    expect(parseManifest(JSON.stringify({ ...full, apiVersion: 1 }))).toEqual({
      ...parseManifest(JSON.stringify(full)),
      apiVersion: 1,
    });
    expect(
      parseManifest(
        JSON.stringify({
          apiVersion: 1,
          id: "colors",
          name: "Colors",
          appearance: full.appearance,
        }),
      ).appearance,
    ).toEqual(full.appearance);
  });

  it.each([
    { type: "openBrowser", url: "file:///secret.txt" },
    { type: "openBrowser", url: "javascript:alert(1)" },
    { type: "executeCommand", command: "workbench.action.terminal.new" },
    { type: "toggleSidebar", extra: true },
  ])("rejects unsupported actions or fields in %j", (action) => {
    expect(() =>
      parseManifest(
        JSON.stringify({
          ...manifest,
          commands: [{ ...manifest.commands[0], actions: [action] }],
        }),
      ),
    ).toThrow(/plugin|URL/);
  });
});
