/** Commands for the built-in side browser. */
import { openBrowserToSide, openNewBrowser, setBrowserViewport } from "../browser/layout";
import { BROWSER_VIEWPORTS, isBrowserViewport, type BrowserViewport } from "../browser/viewport";
import { host } from "../host/bridge";
import { activeTab } from "../layout/editors";
import { useEditors } from "../stores/editors";
import { pick } from "../stores/overlay";
import { registerCommand } from "./registry";

export function registerBrowserCommands() {
  registerCommand("marrow.browser.open", {
    category: "View",
    title: "Open Browser Window",
    run: (options) => host.openBrowser(options?.url),
  });
  registerCommand("simpleBrowser.show", {
    category: "View",
    title: "Open Browser to the Side",
    keys: "mod+alt+b",
    inTerminal: true,
    run: (options) =>
      useEditors.getState().update((layout) => openBrowserToSide(layout, options?.url)),
  });
  registerCommand("marrow.browser.viewport", {
    category: "View",
    title: "Change Browser Viewport",
    enabled: () => activeTab(useEditors.getState().layout)?.input.type === "browser",
    run: (options) => {
      const { layout, update } = useEditors.getState();
      const tab = activeTab(layout);
      const target = options ?? (tab && { group: layout.activeGroup, tab: tab.id });
      if (!target) return;
      const set = (viewport: BrowserViewport) =>
        update((current) => setBrowserViewport(current, target.group, target.tab, viewport));
      if (options) {
        if (isBrowserViewport(options.viewport)) set(options.viewport);
        return;
      }
      pick(
        "Browser viewport",
        Object.keys(BROWSER_VIEWPORTS).filter(isBrowserViewport).map((viewport) => ({
          label: BROWSER_VIEWPORTS[viewport].label,
          run: () => set(viewport),
        })),
      );
    },
  });
  registerCommand("marrow.browser.new", {
    category: "View",
    title: "New Browser Tab",
    run: (options) =>
      useEditors.getState().update((layout) => openNewBrowser(layout, options?.url)),
  });
}
