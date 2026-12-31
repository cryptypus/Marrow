import { openUrl } from "@tauri-apps/plugin-opener";

import type { SharedTerminal } from "../host/bridge";
import { currentProject, useLive } from "../live/store";
import {
  askToType,
  changeSharing,
  sharedOf,
  shareTerminal,
  stopSharing,
  watchTerminal,
} from "../live/terminals";
import { openFile } from "../stores/files";
import { inform } from "../stores/notifications";
import { projectRoot } from "../stores/project";
import { locate } from "../terminals/links";
import {
  addTerminalToView,
  copySelection,
  newSubTerminal,
  pasteIntoTerminal,
  removeTerminal,
  separateTerminal,
  splitTerminal,
  terminalOf,
  useTerminals,
} from "../terminals/terminals";
import { copy } from "../utils/copy";
import { defineMenu, type MenuItem } from "./registry";

const infoOf = (id: number) => useTerminals.getState().all[id];

/** What the live project knows about a terminal: mine that I share, or someone else's here. */
function shared(id: number): SharedTerminal | undefined {
  const remote = infoOf(id)?.remote;
  return remote
    ? useLive.getState().terminals.find((one) => one.id === remote.id)
    : (sharedOf(id) ?? undefined);
}
const isMine = (terminal: SharedTerminal | undefined) => terminal?.sharing != null;
const mayOthersType = ({ sharing }: SharedTerminal) =>
  sharing != null && (sharing.everyone === "type" || Object.keys(sharing.people).length > 0);

const sharing: MenuItem<{ terminal: number }>[] = [
  {
    command: "marrow.terminal.shareThis",
    label: "Share this terminal",
    when: ({ terminal }) =>
      currentProject() !== undefined && !infoOf(terminal)?.remote && !shared(terminal),
    run: ({ terminal }) => shareTerminal(terminal),
  },
  {
    command: "marrow.terminal.stopSharingThis",
    label: "Stop sharing",
    when: ({ terminal }) => isMine(shared(terminal)),
    run: ({ terminal }) => stopSharing(shared(terminal)!.id),
  },
  {
    command: "marrow.terminal.takeControlHere",
    label: "Take back control",
    when: ({ terminal }) => {
      const one = shared(terminal);
      return one !== undefined && mayOthersType(one);
    },
    run: ({ terminal }) => changeSharing(shared(terminal)!, { everyone: "watch", people: {} }),
  },
  {
    command: "marrow.terminal.askHere",
    label: "Request to type",
    when: ({ terminal }) => {
      const one = shared(terminal);
      return one !== undefined && !isMine(one) && one.access === "watch";
    },
    run: ({ terminal }) => askToType(shared(terminal)!),
  },
];

export function defineTerminalMenus() {
  defineMenu(
    "terminal",
    [
      {
        command: "marrow.terminal.openFile",
        label: ({ file }) => `Open ${file?.path}${file?.line ? `:${file.line}` : ""}`,
        when: ({ file }) => file !== undefined,
        run: async ({ terminal, file }) => {
          if (!file) return;
          const cwd = infoOf(terminal)?.cwd ?? projectRoot() ?? "";
          const path = await locate(file.path, cwd);
          if (path === undefined) inform(`There is no file ${file.path} here.`);
          else {
            openFile(path, {
              ...(file.line === undefined ? {} : { line: file.line }),
              ...(file.column === undefined ? {} : { column: file.column }),
            });
          }
        },
      },
      {
        command: "marrow.terminal.openLink",
        label: "Open the link",
        when: ({ address }) => address !== undefined,
        run: ({ address }) => openUrl(address!),
      },
      {
        command: "marrow.terminal.copyLink",
        label: "Copy the link",
        when: ({ address }) => address !== undefined,
        run: ({ address }) => copy(address!, "link"),
      },
    ],
    [
      {
        command: "marrow.terminal.copy",
        label: "Copy",
        when: ({ selected }) => selected !== "",
        run: ({ terminal }) => copySelection(terminalOf(terminal)?.xterm),
      },
      {
        command: "marrow.terminal.paste",
        label: "Paste",
        unless: ({ terminal }) =>
          infoOf(terminal)?.remote && shared(terminal)?.access !== "type"
            ? "you may only watch"
            : undefined,
        run: pasteIntoTerminal,
      },
      {
        command: "marrow.terminal.selectAll",
        label: "Select all",
        run: ({ terminal }) => terminalOf(terminal)?.xterm.selectAll(),
      },
      {
        command: "marrow.ai.addTerminal",
        label: "Send to the chat",
        with: ({ terminal, selected }) => ({ terminal, selected }),
      },
    ],
    [
      { command: "workbench.action.terminal.focusFind", label: "Find…" },
      { command: "workbench.action.terminal.clear", label: "Clear" },
      { command: "marrow.terminal.refresh", label: "Refresh" },
    ],
    sharing,
    [
      { command: "workbench.action.terminal.split", label: "Split terminal" },
      {
        command: "marrow.terminal.newSubTerminal",
        label: "New sub-terminal",
        submenu: "More",
      },
      {
        command: "marrow.terminal.separate",
        label: "Move out of split view",
        submenu: "More",
        when: ({ terminal }) =>
          useTerminals
            .getState()
            .tabs.some(({ panes }) => panes.length > 1 && panes.includes(terminal)),
        run: ({ terminal }) => separateTerminal(terminal),
      },
      { command: "workbench.action.terminal.kill", label: "End terminal" },
    ],
  );
  defineMenu(
    "terminal.tab",
    [
      {
        command: "marrow.terminal.splitThis",
        label: "Split into view",
        run: ({ terminal }) => void splitTerminal(terminal),
      },
      {
        command: "marrow.terminal.newSubHere",
        label: "New sub-terminal",
        run: ({ terminal }) => void newSubTerminal(terminal),
      },
      {
        command: "marrow.terminal.newSubInViewHere",
        label: "New sub-terminal in view",
        submenu: "More",
        run: ({ terminal }) => void newSubTerminal(terminal, { intoView: true }),
      },
      {
        command: "marrow.terminal.addThisToView",
        label: "Add to current view",
        submenu: "More",
        when: ({ isShown }) => !isShown && useTerminals.getState().active !== undefined,
        run: ({ terminal }) => {
          const { active } = useTerminals.getState();
          if (active !== undefined) addTerminalToView(terminal, active, "right");
        },
      },
      {
        command: "marrow.terminal.separateThis",
        label: "Separate into own view",
        submenu: "More",
        when: ({ isInSplit }) => isInSplit,
        run: ({ terminal }) => separateTerminal(terminal),
      },
    ],
    // The same commands as above, so they are not made twice.
    sharing.map(({ command, label, when }) => ({
      command,
      ...(label ? { label } : {}),
      ...(when ? { when } : {}),
      with: ({ terminal }: { terminal: number }) => ({ terminal }),
    })),
    [
      {
        command: "marrow.terminal.end",
        label: ({ terminal }) => (infoOf(terminal)?.remote ? "Close" : "End terminal"),
        run: ({ terminal }) => removeTerminal(terminal),
      },
    ],
  );
  defineMenu("terminal.shared", [
    {
      command: "marrow.terminal.watch",
      label: "Watch",
      when: (terminal) => !isMine(terminal),
      run: watchTerminal,
    },
    {
      command: "marrow.terminal.ask",
      label: "Request to type",
      when: (terminal) => !isMine(terminal) && terminal.access === "watch",
      run: askToType,
    },
    {
      command: "marrow.terminal.stopSharingOne",
      label: "Stop sharing",
      when: isMine,
      run: ({ id }) => stopSharing(id),
    },
    {
      command: "marrow.terminal.takeControl",
      label: "Take back control",
      when: mayOthersType,
      run: (terminal) => changeSharing(terminal, { everyone: "watch", people: {} }),
    },
  ]);
}
