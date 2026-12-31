/** Commands for the built-in side browser. */
import { openBrowserToSide, openNewBrowser } from "../browser/layout";
import { host } from "../host/bridge";
import { useEditors } from "../stores/editors";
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
  registerCommand("marrow.browser.new", {
    category: "View",
    title: "New Browser Tab",
    run: (options) =>
      useEditors.getState().update((layout) => openNewBrowser(layout, options?.url)),
  });
}
