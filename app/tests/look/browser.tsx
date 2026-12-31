/** The real EditorArea with a side browser tab, for testing in headless Edge. */
import "@fontsource-variable/atkinson-hyperlegible-next";
import "@fontsource-variable/jetbrains-mono";
import "../../src/themes/theme.css";

import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { Tooltip } from "radix-ui";
import { createRoot } from "react-dom/client";

import "../../src/commands/all";
import { executeCommand } from "../../src/commands/registry";
import { EditorArea } from "../../src/components/EditorArea";
import { singleGroup } from "../../src/layout/editors";
import { useEditors } from "../../src/stores/editors";

mockWindows("window-1");
mockIPC(() => undefined);

useEditors.getState().load(singleGroup({ type: "welcome" }));

declare global {
  interface Window {
    browserLook: {
      openSide: (url?: string) => Promise<unknown>;
    };
  }
}

window.browserLook = {
  openSide: (url) => executeCommand("simpleBrowser.show", url ? { url } : undefined),
};

createRoot(document.getElementById("root")!).render(
  <Tooltip.Provider delayDuration={500}>
    <div className="flex h-screen w-screen bg-editor">
      <EditorArea />
    </div>
  </Tooltip.Provider>,
);
