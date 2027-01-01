/** The real plugin editor with Custom Background installed, for a browser without a window. */
import "@fontsource-variable/atkinson-hyperlegible-next";
import "@fontsource-variable/jetbrains-mono";
import "../../src/themes/theme.css";

import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { createRoot } from "react-dom/client";

import manifestSource from "../../../plugins/custom-background.json?raw";

mockWindows("main");
mockIPC(() => null);

localStorage.clear();
localStorage.setItem("marrow.plugins.v1.custom-background", manifestSource);

await import("../../src/commands/all");
const { default: PluginEditor } = await import("../../src/plugins/PluginEditor");
const { useEditors } = await import("../../src/stores/editors");
const { allTabs } = await import("../../src/layout/editors");

declare global {
  interface Window {
    pluginsLook: {
      openEditors: () => string[];
    };
  }
}

window.pluginsLook = {
  openEditors: () => allTabs(useEditors.getState().layout).map((tab) => tab.id),
};

createRoot(document.getElementById("root")!).render(
  <div className="h-screen w-screen">
    <PluginEditor id="custom-background" />
  </div>,
);
