/** The real panel with a pretended shell, for a browser without a window. */
import "@fontsource-variable/atkinson-hyperlegible-next";
import "@fontsource-variable/jetbrains-mono";
import "@xterm/xterm/css/xterm.css";
import "../../src/themes/theme.css";

import { createRoot } from "react-dom/client";
import { Tooltip } from "radix-ui";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

import { BottomPanel } from "../../src/components/BottomPanel";
import "../../src/commands/all";
import { useProject } from "../../src/stores/project";
import { useShell } from "../../src/stores/shell";
import { refreshTerminals, terminalOf, useTerminals } from "../../src/terminals/terminals";

interface Sent {
  command: string;
  cols?: number;
  rows?: number;
}
const sent: Sent[] = [];
let print: (text: string) => void = () => undefined;

mockWindows("main");
mockIPC((command, args) => {
  const { cols, rows, launch, events } = args as {
    cols?: number;
    rows?: number;
    launch?: { cols: number; rows: number };
    events?: { onmessage: (event: unknown) => void };
  };
  if (command.startsWith("terminal_")) {
    sent.push({ command, ...(launch ?? { cols: cols!, rows: rows! }) });
  }
  if (command === "terminal_start") {
    print = (text) => events?.onmessage({ event: "output", data: new TextEncoder().encode(text) });
    print("PS C:\\> ");
  }
  return null;
});

const look = {
  sent,
  print: (text: string) => print(text),
  refresh: refreshTerminals,
  height: (height: number) => {
    const { layout } = useShell.getState();
    useShell.setState({ layout: { ...layout, panel: { ...layout.panel, height } } });
  },
  terminal: () => {
    const { xterm } = terminalOf(useTerminals.getState().pane!)!;
    const { active } = xterm.buffer;
    const line = (row: number) => active.getLine(active.viewportY + row)?.translateToString(true);
    return {
      cols: xterm.cols,
      rows: xterm.rows,
      top: active.viewportY,
      end: active.baseY,
      first: line(0),
      last: line(xterm.rows - 1),
    };
  },
};
export type Look = typeof look;
declare global {
  interface Window {
    look: Look;
  }
}
window.look = look;

const shell = { name: "PowerShell", path: "C:\\pwsh.exe", args: [], icon: "" };
useProject.setState(({ boot }) => ({
  boot: { ...boot, platform: "win32", windowsBuild: 26300 },
  shells: [shell],
}));
const { layout } = useShell.getState();
useShell.setState({
  layout: { ...layout, panel: { ...layout.panel, view: "terminal", visible: true, height: 420 } },
});
createRoot(document.getElementById("root")!).render(
  <Tooltip.Provider>
    <div className="flex h-full flex-col justify-end">
      <BottomPanel />
    </div>
  </Tooltip.Provider>,
);
