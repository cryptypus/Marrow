// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Tooltip } from "radix-ui";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";

import { commandById, executeCommand, registerCommand } from "../../src/commands/registry";
import { host } from "../../src/host/bridge";
import { activeTab } from "../../src/layout/editors";
import { menuFor } from "../../src/menus/registry";
import {
  registerPluginCommands,
  resetPluginSettings,
  setPluginAppearanceOverride,
  setPluginSetting,
} from "../../src/plugins/commands";
import PluginEditor from "../../src/plugins/PluginEditor";
import { PluginsView } from "../../src/plugins/PluginsView";
import { PluginWebviewSurface } from "../../src/plugins/PluginWebview";
import { pluginAppearance, pluginSettingsValues, usePlugins } from "../../src/plugins/store";
import { useEditors } from "../../src/stores/editors";
import { ask } from "../../src/stores/overlay";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn<typeof open>() }));
vi.mock("../../src/host/bridge", () => ({ host: { readPart: vi.fn<typeof host.readPart>() } }));
vi.mock("../../src/editors/internals", () => ({
  editorKeybindings: () => [],
  renderMarkdown: (text: string) => {
    const frag = document.createDocumentFragment();
    const p = document.createElement("p");
    p.textContent = text;
    frag.appendChild(p);
    return frag;
  },
}));
vi.mock("../../src/stores/overlay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/stores/overlay")>()),
  ask: vi.fn<typeof ask>(),
}));

const FULL_MANIFEST = {
  apiVersion: 2,
  id: "bg-studio",
  name: "Background Studio",
  version: "2.0.0",
  author: "Marrow",
  description: "Live background customizer.",
  readme: "Custom background readme text",
  commands: [
    {
      id: "open-studio",
      title: "Open Studio",
      actions: [{ type: "openWebview", webview: "studio" }],
    },
    {
      id: "open-docs",
      title: "Open Docs",
      actions: [{ type: "openBrowser", url: "https://example.com" }],
    },
  ],
  keybindings: [{ command: "open-studio", key: "ctrl+alt+b", mac: "cmd+alt+b" }],
  menus: {
    editor: [{ command: "open-studio", label: "Launch Studio" }],
  },
  webviews: [{ id: "studio", title: "Studio Tab", html: "<h1>Studio</h1>" }],
  sidebarViews: [{ id: "mini", title: "Mini Preview", html: "<p>Preview</p>" }],
  treeViews: [
    {
      id: "presets",
      title: "Presets",
      items: [
        {
          id: "dark-group",
          label: "Dark Presets",
          children: [{ id: "docs-link", label: "Docs Item", command: "open-docs" }],
        },
      ],
    },
  ],
  snippets: [{ language: "typescript", prefix: "bg", body: "const bg = '$1';", description: "BG" }],
  codeLens: [{ language: "*", pattern: "THEME", title: "Customize", command: "open-studio" }],
  decorations: [
    { id: "mark", language: "*", pattern: "THEME", backgroundColor: "#223344", afterText: "themed" },
  ],
  settings: [
    {
      id: "editor-bg",
      title: "Editor background",
      description: "Main editor surface",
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
    {
      id: "compact",
      title: "Compact",
      type: "boolean",
      default: false,
    },
  ],
  appearance: {
    base: "dark",
    colors: { background: "#12141e", editor: "#161822" },
  },
};

const showBrowser = vi.fn<(options?: { url?: string }) => void>();

async function installManifest(manifest: object) {
  vi.mocked(open).mockResolvedValue("plugin.json");
  vi.mocked(host.readPart).mockResolvedValue(new TextEncoder().encode(JSON.stringify(manifest)));
  vi.mocked(ask).mockResolvedValueOnce("install");
  await executeCommand("marrow.plugins.install");
}

beforeAll(() => {
  registerCommand("marrow.browser.new", { title: "New Browser Tab", run: showBrowser });
  registerPluginCommands();
});

beforeEach(async () => {
  showBrowser.mockReset();
  if (usePlugins.getState().manifests.some((m) => m.id === "bg-studio")) {
    vi.mocked(ask).mockResolvedValueOnce("remove");
    await executeCommand("marrow.plugins.remove", { id: "bg-studio" });
  }
  localStorage.clear();
  usePlugins.setState({
    manifests: [],
    disabledIds: [],
    appearanceId: null,
    settings: {},
    appearanceOverrides: {},
  });
});

afterEach(() => {
  cleanup();
});

describe("plugin manager lifecycle, settings, menus, and views", () => {
  it("supports enable/disable, keybindings, webview tabs, and editor context menus", async () => {
    await installManifest(FULL_MANIFEST);

    expect(commandById("plugin.bg-studio.open-studio")?.keys).toEqual(["ctrl+alt+b"]);
    expect(commandById("plugin.bg-studio.webview.studio")).toBeDefined();

    // Editor context menu includes the plugin's submenu.
    const editorAt = {
      path: undefined,
      line: 1,
      word: undefined,
      problem: undefined,
      isReadOnly: false,
      hasSelection: false,
      knows: new Set<string>(),
    };
    const menu = menuFor("editor", editorAt);
    expect(
      menu.some(
        (entry) =>
          entry !== "separator" &&
          "items" in entry &&
          entry.label === "Background Studio" &&
          entry.items.some((sub) => sub !== "separator" && sub.label === "Launch Studio"),
      ),
    ).toBe(true);

    // Opening the webview opens a pluginWebview editor tab.
    await executeCommand("plugin.bg-studio.open-studio");
    expect(activeTab(useEditors.getState().layout)?.input).toEqual({
      type: "pluginWebview",
      pluginId: "bg-studio",
      viewId: "studio",
      title: "Studio Tab",
    });

    // Disabling removes commands, webviews, menus, and active appearance without uninstalling.
    await executeCommand("marrow.plugins.applyAppearance", { id: "bg-studio" });
    expect(pluginAppearance()?.colors?.editor).toBe("#161822");

    await executeCommand("marrow.plugins.disable", { id: "bg-studio" });
    expect(usePlugins.getState().disabledIds).toContain("bg-studio");
    expect(commandById("plugin.bg-studio.open-studio")).toBeUndefined();
    expect(commandById("plugin.bg-studio.webview.studio")).toBeUndefined();
    expect(pluginAppearance()).toBeUndefined();

    const menuDisabled = menuFor("editor", editorAt);
    expect(
      menuDisabled.some(
        (entry) => entry !== "separator" && "items" in entry && entry.label === "Background Studio",
      ),
    ).toBe(false);

    // Re-enabling restores commands, webviews, and appearance.
    await executeCommand("marrow.plugins.enable", { id: "bg-studio" });
    expect(commandById("plugin.bg-studio.open-studio")).toBeDefined();
    expect(pluginAppearance()?.colors?.editor).toBe("#161822");
  });

  it("persists plugin settings, merges live themeColor overrides, and resets cleanly", async () => {
    await installManifest(FULL_MANIFEST);
    await executeCommand("marrow.plugins.applyAppearance", { id: "bg-studio" });

    const manifest = usePlugins.getState().manifests.find((m) => m.id === "bg-studio")!;
    expect(pluginSettingsValues(manifest)).toEqual({
      "editor-bg": "#161822",
      mode: "dark",
      compact: false,
    });

    setPluginSetting("bg-studio", "editor-bg", "#221133");
    expect(pluginAppearance()?.colors?.editor).toBe("#221133");
    expect(pluginAppearance()?.colors?.background).toBe("#12141e");

    setPluginAppearanceOverride("bg-studio", { base: "light", colors: { background: "#eeeeee" } });
    expect(pluginAppearance()?.base).toBe("light");
    expect(pluginAppearance()?.colors?.background).toBe("#eeeeee");
    // themeColor-bound setting still takes precedence for its bound slot.
    expect(pluginAppearance()?.colors?.editor).toBe("#221133");

    resetPluginSettings("bg-studio");
    expect(pluginAppearance()?.base).toBe("dark");
    expect(pluginAppearance()?.colors?.editor).toBe("#161822");
    expect(pluginAppearance()?.colors?.background).toBe("#12141e");
  });

  it("renders PluginsView with search, treeViews, and sandboxed sidebarViews", async () => {
    await installManifest(FULL_MANIFEST);
    render(
      <Tooltip.Provider>
        <PluginsView tools={null} />
      </Tooltip.Provider>,
    );

    expect(screen.getByText("Background Studio")).toBeTruthy();
    expect(screen.getByText("Presets")).toBeTruthy();
    expect(screen.getByText("Mini Preview")).toBeTruthy();

    const iframe = screen.getByTitle("Mini Preview") as HTMLIFrameElement;
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");

    // Clicking a TreeView item executes its plugin command.
    fireEvent.click(screen.getByText("Docs Item"));
    expect(showBrowser).toHaveBeenCalledWith({ url: "https://example.com/" });

    // Search filters installed plugins.
    const search = screen.getByLabelText("Search installed plugins");
    fireEvent.change(search, { target: { value: "nonexistent" } });
    expect(screen.getByText(/No installed plugins match/)).toBeTruthy();
  });

  it("renders PluginEditor tabs (Details, Feature Contributions, Settings) and updates settings live", async () => {
    await installManifest(FULL_MANIFEST);
    render(<PluginEditor id="bg-studio" />);

    // Defaults to Settings tab when the plugin declares settings.
    const colorInput = screen.getByLabelText("Editor background") as HTMLInputElement;
    expect(colorInput.value).toBe("#161822");
    fireEvent.change(colorInput, { target: { value: "#102030" } });
    expect(pluginAppearance()?.colors?.editor).toBe("#102030");

    // Switch to Details tab and verify README renders.
    fireEvent.click(screen.getByRole("tab", { name: "Details" }));
    expect(screen.getByText("Custom background readme text")).toBeTruthy();

    // Switch to Feature Contributions tab and verify all contribution sections appear.
    fireEvent.click(screen.getByRole("tab", { name: "Feature Contributions" }));
    expect(screen.getByText("Commands (2)")).toBeTruthy();
    expect(screen.getByText("Webview Tabs (1)")).toBeTruthy();
    expect(screen.getByText("Snippets (1)")).toBeTruthy();
    expect(screen.getByText("CodeLens (1)")).toBeTruthy();
    expect(screen.getByText("Decorations (1)")).toBeTruthy();
  });

  it("bridges PluginWebviewSurface postMessage actions and rejects wrong channels", async () => {
    await installManifest(FULL_MANIFEST);
    const manifest = usePlugins.getState().manifests.find((m) => m.id === "bg-studio")!;
    render(<PluginWebviewSurface pluginId="bg-studio" view={manifest.webviews![0]!} />);

    const iframe = screen.getByTitle("Studio Tab") as HTMLIFrameElement;
    const match = /const channel = ("[^"]+")/.exec(iframe.getAttribute("srcdoc") ?? "");
    expect(match).toBeTruthy();
    const channel = JSON.parse(match![1]!) as string;

    // Wrong channel is ignored.
    window.dispatchEvent(
      new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { channel: "wrong-channel", payload: { type: "runCommand", command: "open-docs" } },
      }),
    );
    expect(showBrowser).not.toHaveBeenCalled();

    // Valid channel runs the plugin's command and applies appearance live.
    window.dispatchEvent(
      new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { channel, payload: { type: "runCommand", command: "open-docs" } },
      }),
    );
    expect(showBrowser).toHaveBeenCalledWith({ url: "https://example.com/" });

    window.dispatchEvent(
      new MessageEvent("message", {
        source: iframe.contentWindow,
        data: {
          channel,
          payload: {
            type: "setAppearance",
            appearance: { base: "dark", colors: { background: "#090a0f" } },
          },
        },
      }),
    );
    expect(pluginAppearance()?.colors?.background).toBe("#090a0f");
  });
});
