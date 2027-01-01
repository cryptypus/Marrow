import { readFileSync } from "node:fs";
import { join } from "node:path";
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

  it("validates metadata, keybindings, typed settings, themeColor bindings, and setAppearance output", () => {
    const rich = {
      ...manifest,
      apiVersion: 2,
      version: "1.2.0",
      author: "Marrow",
      description: "Adds custom background controls.",
      readme: "# Custom Background",
      commands: [
        {
          id: "set-bg",
          title: "Set Background",
          actions: [
            {
              type: "script",
              source: "() => JSON.stringify({ colors: { editor: '#112233' } })",
              input: "none",
              output: "setAppearance",
            },
          ],
        },
      ],
      keybindings: [{ command: "set-bg", key: "ctrl+alt+b", mac: "cmd+alt+b" }],
      settings: [
        {
          id: "editor-bg",
          title: "Editor background",
          type: "color",
          default: "#161822",
          themeColor: "editor",
        },
        {
          id: "mode",
          title: "Mode",
          type: "select",
          options: ["dark", "light"],
          default: "dark",
        },
      ],
    };
    const parsed = parseManifest(JSON.stringify(rich));
    expect(parsed.version).toBe("1.2.0");
    expect(parsed.keybindings).toEqual([{ command: "set-bg", key: "ctrl+alt+b", mac: "cmd+alt+b" }]);
    expect(parsed.settings).toHaveLength(2);
    expect(parsed.settings?.[0]?.themeColor).toBe("editor");

    expect(() =>
      parseManifest(
        JSON.stringify({
          ...rich,
          keybindings: [{ command: "missing", key: "ctrl+alt+b" }],
        }),
      ),
    ).toThrow("Unknown keybinding command");

    expect(() =>
      parseManifest(
        JSON.stringify({
          ...rich,
          settings: [
            {
              id: "bad-color",
              title: "Bad",
              type: "color",
              default: "not-hex",
              themeColor: "editor",
            },
          ],
        }),
      ),
    ).toThrow("valid hex color");
  });

  it("validates webviews, sidebarViews, treeViews, menus, snippets, codeLens, decorations, and custom-background.json", () => {
    const full = {
      apiVersion: 2,
      id: "studio",
      name: "Studio",
      commands: [
        {
          id: "open",
          title: "Open Studio",
          actions: [{ type: "openWebview", webview: "main" }],
        },
      ],
      webviews: [{ id: "main", title: "Main Studio", html: "<h1>Hello</h1>" }],
      sidebarViews: [{ id: "mini", title: "Mini Widget", html: "<p>Side</p>" }],
      treeViews: [
        {
          id: "items",
          title: "Quick Actions",
          items: [
            {
              id: "root",
              label: "Root",
              children: [{ id: "child", label: "Open", command: "open" }],
            },
          ],
        },
      ],
      menus: { editor: [{ command: "open", label: "Open Studio" }] },
      snippets: [{ language: "typescript", prefix: "log", body: "console.log($1);" }],
      codeLens: [{ language: "*", pattern: "TODO", title: "Inspect", command: "open" }],
      decorations: [
        {
          id: "todo-badge",
          language: "*",
          pattern: "TODO",
          backgroundColor: "#332200",
          afterText: "pending",
        },
      ],
    };
    const parsed = parseManifest(JSON.stringify(full));
    expect(parsed.webviews).toHaveLength(1);
    expect(parsed.sidebarViews).toHaveLength(1);
    expect(parsed.treeViews?.[0]?.items[0]?.children).toHaveLength(1);
    expect(parsed.menus?.editor).toHaveLength(1);
    expect(parsed.snippets).toHaveLength(1);
    expect(parsed.codeLens).toHaveLength(1);
    expect(parsed.decorations).toHaveLength(1);

    expect(() =>
      parseManifest(
        JSON.stringify({
          ...full,
          codeLens: [{ language: "*", pattern: "[unclosed", title: "Bad", command: "open" }],
        }),
      ),
    ).toThrow("Invalid regular expression");

    const bundled = readFileSync(
      join(import.meta.dirname, "../../../plugins/custom-background.json"),
      "utf8",
    );
    const bg = parseManifest(bundled);
    expect(bg.id).toBe("custom-background");
    expect(bg.webviews?.[0]?.id).toBe("studio");
    expect(bg.settings?.length).toBeGreaterThanOrEqual(5);
  });
});
