/** Every command of Marrow. Import this once, before anything runs one. */
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";

import {
  createSnapshotNow,
  forgetBackupPassphrase,
  refreshSnapshots,
  setBackupPassphrase,
  useBackups,
} from "../backups/store";
import { approveAndInstallToolchains, detectProjectCompilers } from "../compilers/store";
import { ENCODING_NAMES, type Encoding } from "../documents/encoding";
import { documentOf, setEncoding } from "../documents/documents";
import { activeCodeEditor } from "../editors/active";
import { monaco } from "../editors/monaco";
import * as git from "../git/actions";
import { commitMessage } from "../git/GitView";
import { useMessage } from "../git/message";
import { goToChange } from "../git/gutter";
import { useGit } from "../git/store";
import { host, type Person } from "../host/bridge";
import { explainAbsentServer, restartServers } from "../languages/servers";
import {
  activate,
  activeTab,
  closeTabs,
  cycleTab,
  focusGroup,
  groupOf,
  groupOrder,
  type Side,
  splitGroup,
  togglePin,
} from "../layout/editors";
import type { PanelId, ViewId } from "../layout/shell";
import { SETTINGS, type Settings } from "../settings/schema";
import { useSettingsSearch } from "../settings/SettingsEditor";
import { activePath, useEditors } from "../stores/editors";
import { copyInto, deleteFiles, moveInto, undoFileOperation } from "../stores/fileOperations";
import {
  activeDocument,
  chooseFiles,
  closeActiveTab,
  closeFolder,
  closeTabsAsking,
  newUntitled,
  openFile,
  openDropped,
  openFolder,
  revert,
  save,
  saveAll,
  saveAs,
} from "../stores/files";
import { inform, run as runNow } from "../stores/notifications";
import { ask, pick, useOverlay } from "../stores/overlay";
import { projectRoot, useProject } from "../stores/project";
import { useSession } from "../stores/session";
import { changeSetting, setting, settingsFile } from "../stores/settings";
import { useShell } from "../stores/shell";
import { collapseAll, expand, selectInTree, useTree } from "../stores/tree";
import {
  activeTerminal,
  addTerminalToView,
  browseForShell,
  copySelection,
  confirmKillAll,
  cycleTerminal,
  defaultShell,
  focusTerminal,
  newSubTerminal,
  newTerminal,
  refreshTerminals,
  removeTerminal,
  sendToTerminal,
  separateTerminal,
  setDefaultShell,
  splitTerminal,
  toggleTerminalTree,
  useTerminals,
} from "../terminals/terminals";
import { follow, hasCompany, invite, jumpTo, stopFollowing, whereIs } from "../live/people";
import { openProfile } from "../live/profile";
import { togglePart } from "../components/parts";
import {
  askToJoin,
  currentProject,
  goLive,
  joinServer,
  lookForServers,
  others,
  refreshNetwork,
  sharedPath,
  stopLive,
  useLive,
} from "../live/store";
import { askToType, newSharedTerminal, shareTerminal, stopSharing } from "../live/terminals";
import { baseName, isInside, parentOf } from "../utils/paths";
import { useSearch } from "../views/search";
import { defineMenus } from "../menus/all";
import { copyPaths, copyRelativePaths, setCanPaste } from "../menus/fileMenus";
import { copy } from "../utils/copy";
import { EDITOR_COMMANDS } from "./editorCommands";
import { cycleRegion, reveal } from "./regions";
import { registerAddonCommands } from "../addons/commands";
import { registerWorkflowCommands } from "../workflows/commands";
import { registerAgentCommands } from "./agentCommands";
import { registerArchitectureCommands } from "../architecture/commands";
import { registerBrowserCommands } from "./browserCommands";
import { registerDebugCommands } from "./debugCommands";
import { registerEnvironmentCommands } from "../environment/commands";
import { registerPluginCommands } from "../plugins/commands";
import { registerSessionCommands } from "../sessions/commands";
import { registerTestingCommands } from "../testing/commands";
import { checkForUpdates, downloadUpdate, restartForUpdate, useUpdates } from "../updates/store";
import { executeCommand, registerCommand, registerCommands } from "./registry";
import { keybindingsFile } from "./shortcuts";
import { registerViewerCommands } from "./viewerCommands";

const editors = () => useEditors.getState();
const shell = () => useShell.getState();
const hasTab = () => activeTab(editors().layout) !== undefined;
const hasDocument = () => activeDocument() !== undefined;
/** The text of a live project has the same line ends for everyone, so all of them are told. */
function endLines(model: monaco.editor.ITextModel, ends: "LF" | "CRLF") {
  const document = documentOf(model);
  const { current } = useLive.getState();
  const shared =
    document?.live !== undefined && "path" in document.input
      ? sharedPath(document.input.path)
      : undefined;
  if (shared !== undefined && current !== undefined) {
    runNow(() => host.liveSetLineEnds(current, shared, ends === "CRLF"));
  } else model.pushEOL(monaco.editor.EndOfLineSequence[ends]);
}

const hasEditor = () => activeCodeEditor()?.getModel() != null;
const hasProject = () => projectRoot() !== null;
const hasRepository = () => useGit.getState().availability === "ready";
const hasTerminal = () => useTerminals.getState().pane !== undefined;

const withDocument = (action: (id: string) => unknown) => () => {
  const document = activeDocument();
  return document && action(document.id);
};

// Files

registerCommand("vscode.open", {
  title: "Open",
  hidden: true,
  run: ({ path, ...options }) => openFile(path, options),
});
registerCommand("vscode.openFolder", {
  category: "File",
  title: "Open Folder…",
  keys: "mod+k mod+o",
  run: (options) => openFolder(options?.path, options?.newWindow),
});
registerCommand("marrow.files.openDropped", {
  title: "Open Dropped Files",
  hidden: true,
  run: ({ paths, group }) => openDropped(paths, group),
});
registerCommand("vscode.diff", {
  title: "Compare with Git",
  hidden: true,
  run: ({ path, staged }) => editors().open({ type: "diff", path, staged }),
});

registerCommands("File", {
  "workbench.action.files.newUntitledFile": {
    title: "New File",
    keys: "mod+n",
    run: () => newUntitled(),
  },
  "workbench.action.files.openFile": { title: "Open File…", keys: "mod+o", run: chooseFiles },
  "workbench.action.files.save": {
    title: "Save",
    keys: "mod+s",
    enabled: hasDocument,
    run: withDocument(save),
  },
  "workbench.action.files.saveAs": {
    title: "Save As…",
    keys: "mod+shift+s",
    enabled: hasDocument,
    run: withDocument(saveAs),
  },
  "workbench.action.files.saveAll": {
    title: "Save All",
    keys: "mod+k s",
    mac: "mod+alt+s",
    run: saveAll,
  },
  "workbench.action.files.revert": {
    title: "Discard Unsaved Changes",
    enabled: () => activeDocument()?.dirty === true,
    run: withDocument(revert),
  },
  "workbench.action.toggleAutoSave": {
    title: "Autosave",
    checked: () => setting("files.autoSave") !== "off",
    run: () =>
      changeSetting("files.autoSave", setting("files.autoSave") === "off" ? "afterDelay" : "off"),
  },
  "workbench.action.openRecent": {
    title: "Open Recent…",
    keys: "mod+r",
    mac: "ctrl+r",
    run: () =>
      pick(
        "Project to open",
        useSession.getState().recent.map((path) => ({
          label: baseName(path),
          detail: parentOf(path),
          run: () => void openFolder(path),
        })),
      ),
  },
  "workbench.action.closeFolder": {
    title: "Close Folder",
    keys: "mod+k f",
    enabled: hasProject,
    run: closeFolder,
  },
  "workbench.action.newWindow": {
    title: "New Window",
    keys: "mod+shift+n",
    run: () => host.openWindow(null, false),
  },
  "workbench.action.closeWindow": {
    title: "Close Window",
    keys: ["mod+shift+w", "alt+f4"],
    mac: "mod+shift+w",
    run: () => getCurrentWindow().close(),
  },
  "marrow.openDataFolder": {
    title: "Open Marrow's Data Folder",
    run: () => revealItemInDir(settingsFile()),
  },
  "workbench.action.files.copyPathOfActiveFile": {
    title: "Copy Path",
    keys: "shift+alt+c",
    mac: "alt+cmd+c",
    when: "!terminalFocus",
    enabled: () => activePath() !== undefined,
    run: () => navigator.clipboard.writeText(activePath() ?? ""),
  },
});

// Tabs and splits

const split = (side: Side) => () =>
  editors().update((layout) => splitGroup(layout, layout.activeGroup, side));

const inGroup = (test: (pinned: boolean, isActive: boolean) => boolean) => () => {
  const { layout } = editors();
  const { active } = groupOf(layout, layout.activeGroup);
  return closeTabsAsking(layout.activeGroup, ({ id, pinned }) => test(pinned, id === active));
};

const focusEditor = () => {
  const code = activeCodeEditor();
  if (code) code.focus();
  else {
    const { activeGroup } = editors().layout;
    document.querySelector<HTMLElement>(`[data-group="${activeGroup}"] [data-viewer]`)?.focus();
  }
};

const cycleGroup = (step: 1 | -1) => () => {
  editors().update((layout) => {
    const order = groupOrder(layout.root);
    const index = order.indexOf(layout.activeGroup) + step + order.length;
    return focusGroup(layout, order[index % order.length] ?? layout.activeGroup);
  });
  document
    .querySelector<HTMLElement>(
      `[data-group="${editors().layout.activeGroup}"] :is(textarea, .native-edit-context, [role="tab"][aria-selected="true"])`,
    )
    ?.focus();
};

registerCommands("View", {
  "workbench.action.closeActiveEditor": {
    title: "Close Tab",
    keys: ["mod+w", "ctrl+f4"],
    mac: "mod+w",
    enabled: hasTab,
    run: closeActiveTab,
  },
  "workbench.action.closeOtherEditors": {
    title: "Close Other Tabs",
    enabled: hasTab,
    run: inGroup((pinned, isActive) => !pinned && !isActive),
  },
  "workbench.action.closeEditorsInGroup": {
    title: "Close All Tabs in This Group",
    keys: "mod+k w",
    enabled: hasTab,
    run: inGroup(() => true),
  },
  "workbench.action.closeAllEditors": {
    title: "Close All Tabs",
    keys: "mod+k mod+w",
    enabled: hasTab,
    run: async () => {
      for (const group of groupOrder(editors().layout.root)) {
        if (!(await closeTabsAsking(group, () => true))) return;
      }
    },
  },
  "workbench.action.reopenClosedEditor": {
    title: "Reopen Closed Tab",
    keys: "mod+shift+t",
    run: () => {
      const { history, layout } = editors();
      const open = new Set(
        Object.values(layout.groups).flatMap(({ tabs }) => tabs.map((t) => t.input)),
      );
      const last = history.findLast((input) => !open.has(input) && input.type !== "untitled");
      if (last) editors().open(last);
    },
  },
  "workbench.action.nextEditorInGroup": {
    title: "Next Tab",
    keys: ["ctrl+tab", "ctrl+pagedown"],
    mac: ["ctrl+tab", "cmd+shift+]"],
    run: () => editors().update((layout) => cycleTab(layout, 1)),
  },
  "workbench.action.previousEditorInGroup": {
    title: "Previous Tab",
    keys: ["ctrl+shift+tab", "ctrl+pageup"],
    mac: ["ctrl+shift+tab", "cmd+shift+["],
    run: () => editors().update((layout) => cycleTab(layout, -1)),
  },
  "workbench.action.pinEditor": {
    title: "Pin or Unpin Tab",
    keys: "mod+k shift+enter",
    enabled: hasTab,
    run: () =>
      editors().update((layout) => {
        const { active } = groupOf(layout, layout.activeGroup);
        return active ? togglePin(layout, layout.activeGroup, active) : layout;
      }),
  },
  "workbench.action.splitEditorRight": {
    title: "Split Right",
    keys: "mod+\\",
    run: split("right"),
  },
  "workbench.action.splitEditorDown": {
    title: "Split Down",
    keys: "mod+k mod+\\",
    run: split("bottom"),
  },
  "workbench.action.splitEditorLeft": { title: "Split Left", run: split("left") },
  "workbench.action.splitEditorUp": { title: "Split Up", run: split("top") },
  "workbench.action.focusNextGroup": { title: "Focus Next Group", run: cycleGroup(1) },
  "workbench.action.focusPreviousGroup": { title: "Focus Previous Group", run: cycleGroup(-1) },
  "workbench.action.focusActiveEditorGroup": { title: "Focus Editor", run: focusEditor },
});
for (let number = 1; number <= 9; number += 1) {
  registerCommand(`workbench.action.openEditorAtIndex${number}`, {
    category: "View",
    title: `Open Tab ${number}`,
    keys: `alt+${number}`,
    mac: `ctrl+${number}`,
    hidden: true,
    run: () =>
      editors().update((layout) => {
        const tab = groupOf(layout, layout.activeGroup).tabs[number - 1];
        return tab ? activate(layout, layout.activeGroup, tab.id) : layout;
      }),
  });
}

// Areas of the window

function showView(view: ViewId) {
  reveal("sidebar", () => shell().showView(view), `[data-view="${view}"]`);
}

/** Focuses the panel, or hides it if it already has the focus. */
function togglePanel(panel: PanelId) {
  const { visible, view } = shell().layout.panel;
  const hasFocus = document.activeElement?.closest('[data-region="panel"]') != null;
  if (visible && view === panel && (hasFocus || panel === "terminal")) {
    shell().togglePanel();
    focusEditor();
    return;
  }
  if (panel === "terminal") {
    shell().showPanel("terminal");
    requestAnimationFrame(() => focusTerminal());
  } else reveal("panel", () => shell().showPanel(panel), '[role="tabpanel"]');
}

const zoom = (change: (level: number) => number) => () => {
  const { min, max } = SETTINGS["window.zoomLevel"];
  const next = Math.min(max, Math.max(min, change(setting("window.zoomLevel"))));
  return changeSetting("window.zoomLevel", next);
};
export const applyZoom = () => getCurrentWebview().setZoom(1.2 ** setting("window.zoomLevel"));

registerCommands("View", {
  "workbench.view.explorer": {
    title: "Explorer",
    keys: "mod+shift+e",
    inTerminal: true,
    run: () => showView("explorer"),
  },
  "workbench.view.search": { title: "Search", inTerminal: true, run: () => showView("search") },
  "workbench.view.scm": {
    title: "Source Control",
    keys: "ctrl+shift+g",
    inTerminal: true,
    run: () => showView("git"),
  },
  "workbench.view.extensions": {
    title: "Plugins",
    keys: "mod+shift+x",
    inTerminal: true,
    run: () => showView("plugins"),
  },
  "marrow.view.live": { title: "Live", inTerminal: true, run: () => showView("live") },
  "marrow.view.backups": {
    title: "Backups",
    inTerminal: true,
    run: () => showView("backups"),
  },
  "marrow.view.compilers": {
    title: "Toolchains & Compilers",
    inTerminal: true,
    run: () => showView("compilers"),
  },
  "workbench.actions.view.problems": {
    title: "Problems",
    keys: "mod+shift+m",
    inTerminal: true,
    run: () => togglePanel("problems"),
  },
  "workbench.action.output.toggleOutput": {
    title: "Output",
    keys: "mod+shift+u",
    inTerminal: true,
    run: () => togglePanel("output"),
  },
  "marrow.panel.sharedTerminals": {
    title: "Shared Terminals",
    inTerminal: true,
    run: () => togglePanel("shared"),
  },
  "workbench.action.toggleSidebarVisibility": {
    title: "Show or Hide Side Bar",
    keys: "mod+b",
    run: () => shell().toggleSidebar(),
  },
  "workbench.action.togglePanel": {
    title: "Show or Hide Panel",
    keys: "mod+j",
    inTerminal: true,
    run: () => shell().togglePanel(),
  },
  "workbench.action.toggleMaximizedPanel": {
    title: "Maximize Panel",
    run: () => shell().togglePanelMaximized(),
  },
  "workbench.action.focusNextPart": {
    title: "Focus Next Area",
    keys: "f6",
    inTerminal: true,
    run: () => cycleRegion(1),
  },
  "workbench.action.focusPreviousPart": {
    title: "Focus Previous Area",
    keys: "shift+f6",
    inTerminal: true,
    run: () => cycleRegion(-1),
  },
  "workbench.action.toggleFullScreen": {
    title: "Full Screen",
    keys: "f11",
    mac: "ctrl+cmd+f",
    inTerminal: true,
    run: async () => {
      const window = getCurrentWindow();
      await window.setFullscreen(!(await window.isFullscreen()));
    },
  },
  "workbench.action.zoomIn": {
    title: "Zoom In",
    keys: ["mod+=", "mod+shift+=", "mod+numpad_add"],
    inTerminal: true,
    run: zoom((level) => level + 1),
  },
  "workbench.action.zoomOut": {
    title: "Zoom Out",
    keys: ["mod+-", "mod+shift+-", "mod+numpad_subtract"],
    inTerminal: true,
    run: zoom((level) => level - 1),
  },
  "workbench.action.zoomReset": {
    title: "Normal Size",
    keys: ["mod+0", "mod+numpad0"],
    inTerminal: true,
    run: zoom(() => 0),
  },
  "breadcrumbs.toggle": {
    title: "Breadcrumbs",
    run: () => changeSetting("breadcrumbs.enabled", !setting("breadcrumbs.enabled")),
  },
  "editor.action.toggleMinimap": {
    title: "Minimap",
    run: () => changeSetting("editor.minimap.enabled", !setting("editor.minimap.enabled")),
  },
  "editor.action.toggleWordWrap": {
    title: "Wrap Lines",
    keys: "alt+z",
    run: () =>
      changeSetting("editor.wordWrap", setting("editor.wordWrap") === "off" ? "on" : "off"),
  },
});

// Going somewhere

const palette = (text: string) => () => useOverlay.getState().show({ kind: "palette", text });

registerCommand("workbench.action.quickOpen", {
  category: "Go",
  title: "Go to File…",
  keys: ["mod+p", "mod+e"],
  mac: "mod+p",
  inTerminal: true,
  run: (options) => palette(options?.text ?? "")(),
});
registerCommands("Go", {
  "workbench.action.showCommands": {
    title: "All Commands…",
    keys: ["mod+shift+p", "f1"],
    inTerminal: true,
    hidden: true,
    run: palette(">"),
  },
  "workbench.action.gotoLine": {
    title: "Go to Line…",
    keys: "ctrl+g",
    enabled: hasEditor,
    run: palette(":"),
  },
  "workbench.action.gotoSymbol": {
    title: "Go to Symbol…",
    keys: "mod+shift+o",
    enabled: hasEditor,
    run: palette("@"),
  },
  "workbench.action.navigateBack": {
    title: "Back",
    keys: "alt+left",
    mac: "ctrl+-",
    run: () => editors().navigate(-1),
  },
  "workbench.action.navigateForward": {
    title: "Forward",
    keys: "alt+right",
    mac: "ctrl+shift+-",
    run: () => editors().navigate(1),
  },
  "editor.action.dirtydiff.next": {
    title: "Next Change",
    keys: "alt+f3",
    enabled: hasEditor,
    run: () => goToChange(1),
  },
  "editor.action.dirtydiff.previous": {
    title: "Previous Change",
    keys: "shift+alt+f3",
    enabled: hasEditor,
    run: () => goToChange(-1),
  },
});

// Search

registerCommand("workbench.action.findInFiles", {
  category: "Search",
  title: "Find in Files",
  keys: "mod+shift+f",
  inTerminal: true,
  run: (options) => {
    const editor = activeCodeEditor();
    const selection = editor?.getSelection();
    const selected = selection && editor?.getModel()?.getValueInRange(selection);
    const isShort = selected && !selected.includes("\n") && editor?.hasTextFocus();
    const text = options?.query ?? (isShort ? selected : undefined);
    useSearch.setState({
      ...(text ? { text } : {}),
      ...(options?.include ? { include: options.include, details: true } : {}),
      ...(options?.replace ? { replacing: true } : {}),
    });
    showView("search");
    document.querySelector<HTMLInputElement>('[data-view="search"] input')?.select();
  },
});
registerCommand("workbench.action.replaceInFiles", {
  category: "Search",
  title: "Replace in Files",
  keys: "mod+shift+h",
  run: () => {
    useSearch.setState({ replacing: true });
    showView("search");
  },
});

// The explorer

const chosen = () => {
  const { selected, focused } = useTree.getState();
  return selected.length > 0 ? selected : focused === undefined ? [] : [focused];
};

/** The folder that new files go into: the chosen one, or the one around the chosen file. */
async function targetFolder(): Promise<string | undefined> {
  const root = projectRoot();
  if (root === null) return undefined;
  const [first] = chosen();
  if (first === undefined || !isInside(first, root)) return root;
  const stat = await host.stat(first).catch(() => undefined);
  return stat && (stat.type & 2) !== 0 ? first : parentOf(first);
}

const naming = (kind: "newFile" | "newFolder") => async (target?: string) => {
  const folder = target ?? (await targetFolder());
  if (folder === undefined) return;
  const root = projectRoot();
  if (root === null || !isInside(folder, root)) return;
  shell().showView("explorer");
  if (folder !== projectRoot()) await expand(folder);
  useTree.setState({ editing: { kind, folder } });
};

/** Cut or copied in the explorer, until it is pasted. */
let clipboard: { paths: string[]; cut: boolean } | undefined;
/** Recheck on paste because the system clipboard can change while the menu is open. */
async function pasteSource() {
  if (useProject.getState().boot.platform !== "win32") return clipboard;
  const pending = clipboard;
  const files = await host.clipboardFiles();
  if (files.length) return { paths: files, cut: false };
  if (!pending) return undefined;
  const text = (await navigator.clipboard.readText()).replaceAll("\r\n", "\n");
  return clipboard === pending && text === pending.paths.join("\n") ? pending : undefined;
}

const take = (cut: boolean) => () => {
  if (!cut && useProject.getState().boot.platform === "win32") {
    clipboard = undefined;
    return host.copyFilesToClipboard(chosen());
  }
  clipboard = { paths: chosen(), cut };
  return navigator.clipboard.writeText(clipboard.paths.join("\n"));
};
const inTree = "filesExplorerFocus && !inputFocus";

registerCommand("explorer.drop", {
  category: "Files",
  title: "Drop Files and Folders",
  hidden: true,
  enabled: hasProject,
  run: ({ paths, folder, copy: shouldCopy }) => {
    const root = projectRoot();
    if (!root || !isInside(folder, root)) return;
    if (paths.some((path) => !isInside(path, root) || isInside(folder, path))) return;
    return shouldCopy ? copyInto(paths, folder) : moveInto(paths, folder);
  },
});
registerCommand("explorer.newFile", {
  category: "Files",
  title: "New File in Folder",
  enabled: hasProject,
  run: naming("newFile"),
});
registerCommand("explorer.newFolder", {
  category: "Files",
  title: "New Folder",
  enabled: hasProject,
  run: naming("newFolder"),
});
registerCommands("Files", {
  renameFile: {
    title: "Rename",
    keys: "f2",
    mac: "enter",
    when: inTree,
    hidden: true,
    run: () => {
      const { focused } = useTree.getState();
      if (focused) useTree.setState({ editing: { kind: "rename", path: focused } });
    },
  },
  deleteFile: {
    title: "Delete for Good",
    keys: "shift+delete",
    mac: "cmd+alt+backspace",
    when: inTree,
    hidden: true,
    run: () => deleteFiles(chosen(), { forGood: true }),
  },
  moveFileToTrash: {
    title: "Delete",
    keys: "delete",
    mac: "cmd+backspace",
    when: inTree,
    hidden: true,
    run: () => deleteFiles(chosen()),
  },
  "filesExplorer.cut": { title: "Cut", keys: "mod+x", when: inTree, hidden: true, run: take(true) },
  "filesExplorer.copy": {
    title: "Copy",
    keys: "mod+c",
    when: inTree,
    hidden: true,
    run: take(false),
  },
  "filesExplorer.paste": {
    title: "Paste",
    keys: "mod+v",
    when: inTree,
    hidden: true,
    run: async () => {
      const folder = await targetFolder();
      if (folder === undefined) return;
      const source = await pasteSource();
      if (!source) throw new Error("Copy files or folders before pasting here.");
      const { paths, cut } = source;
      if (cut && source === clipboard) clipboard = undefined;
      await (cut ? moveInto(paths, folder) : copyInto(paths, folder));
    },
  },
  "marrow.undoFileOperation": {
    title: "Undo Last Change to Files",
    keys: "mod+z",
    when: inTree,
    run: undoFileOperation,
  },
  "explorer.openToSide": {
    title: "Open to the Side",
    keys: "ctrl+enter",
    when: inTree,
    hidden: true,
    run: () => {
      const [path] = chosen();
      if (path === undefined) return;
      const { layout } = editors();
      const order = groupOrder(layout.root);
      const next = order[order.indexOf(layout.activeGroup) + 1];
      if (next) openFile(path, { group: next });
      else {
        editors().update((old) => splitGroup(old, old.activeGroup, "right"));
        const { activeGroup } = editors().layout;
        openFile(path);
        // The new group starts with the tab it was split from.
        editors().update((old) => {
          const { active } = groupOf(old, activeGroup);
          return closeTabs(old, activeGroup, ({ id }) => id !== active);
        });
      }
    },
  },
  "workbench.files.action.collapseExplorerFolders": {
    title: "Collapse Folders",
    enabled: hasProject,
    run: collapseAll,
  },
  "workbench.files.action.showActiveFileInExplorer": {
    title: "Show Current File in Explorer",
    enabled: () => activePath() !== undefined,
    run: async () => {
      const path = activePath();
      if (!path) return;
      showView("explorer");
      await selectInTree(path);
    },
  },
  revealFileInOS: {
    title: "Show in File Manager",
    keys: "shift+alt+r",
    mac: "alt+cmd+r",
    when: "!terminalFocus",
    run: () => {
      const fromTree = document.activeElement?.closest('[data-view="explorer"]') != null;
      const path = (fromTree ? chosen()[0] : activePath()) ?? chosen()[0] ?? projectRoot();
      return path ? revealItemInDir(path) : undefined;
    },
  },
  openInTerminal: {
    title: "Open in Terminal",
    run: async () => {
      const cwd = await targetFolder();
      shell().showPanel("terminal");
      newTerminal(cwd ? { cwd } : {});
    },
  },
});

// Terminals

registerCommand("workbench.action.terminal.new", {
  category: "Terminal",
  title: "New Terminal",
  keys: "ctrl+shift+`",
  inTerminal: true,
  run: (options) => {
    newTerminal(options);
    shell().showPanel("terminal");
  },
});
registerCommand("workbench.action.terminal.sendSequence", {
  category: "Terminal",
  title: "Send Text",
  hidden: true,
  run: ({ text }) => sendToTerminal(text),
});
registerCommands("Terminal", {
  "workbench.action.terminal.toggleTerminal": {
    title: "Terminal",
    keys: "ctrl+`",
    inTerminal: true,
    run: () => togglePanel("terminal"),
  },
  "workbench.action.terminal.split": {
    title: "Split Terminal",
    keys: "ctrl+shift+5",
    mac: "cmd+\\",
    when: "terminalFocus",
    run: () => {
      shell().showPanel("terminal");
      splitTerminal();
    },
  },
  "marrow.terminal.newSubTerminal": {
    title: "New Sub-Terminal",
    run: () => {
      shell().showPanel("terminal");
      newSubTerminal();
    },
  },
  "marrow.terminal.newSubTerminalInView": {
    title: "New Sub-Terminal in View",
    run: () => {
      shell().showPanel("terminal");
      newSubTerminal(undefined, { intoView: true });
    },
  },
  "marrow.terminal.addToView": {
    title: "Add Terminal to Current View…",
    enabled: () => Object.keys(useTerminals.getState().all).length > 1,
    run: () => {
      const { all, tabs, active } = useTerminals.getState();
      const activePanes = new Set(tabs.find((t) => t.id === active)?.panes ?? []);
      const candidates = Object.values(all).filter((t) => !activePanes.has(t.id));
      if (candidates.length === 0) return;
      pick(
        "Terminal to add side-by-side",
        candidates.map((t) => ({
          label: t.title || t.name,
          detail: t.cwd ?? "",
          run: () => addTerminalToView(t.id, active, "right"),
        })),
      );
    },
  },
  "marrow.terminal.unsplit": {
    title: "Separate Terminal from Split View",
    enabled: () => {
      const { tabs, active } = useTerminals.getState();
      return (tabs.find((t) => t.id === active)?.panes.length ?? 0) > 1;
    },
    run: () => {
      const { pane } = useTerminals.getState();
      if (pane !== undefined) separateTerminal(pane);
    },
  },
  "marrow.terminal.toggleTree": {
    title: "Show or Hide Terminal Tree",
    run: () => toggleTerminalTree(),
  },
  "workbench.action.terminal.newWithProfile": {
    title: "New Terminal with Shell…",
    run: () =>
      pick(
        "Shell to run",
        useProject.getState().shells.map(({ name, path }) => ({
          label: name,
          detail: path,
          run: () => {
            newTerminal({ shell: name });
            shell().showPanel("terminal");
          },
        })),
      ),
  },
  "workbench.action.terminal.selectDefaultShell": {
    title: "Default Shell…",
    run: () => {
      const { shells } = useProject.getState();
      const wanted = setting("terminal.integrated.shell").trim();
      const usual = defaultShell();
      const isKnown = shells.some(({ path }) => path === usual?.path);
      pick("Shell for new terminals", [
        {
          label: "The system's own",
          detail: shells[0]?.name ?? "",
          hint: wanted === "" ? "in use" : "",
          run: () => void setDefaultShell(""),
        },
        ...[...shells, ...(usual && !isKnown ? [usual] : [])].map(({ name, path }) => ({
          label: name,
          detail: path,
          hint: wanted !== "" && path === usual?.path ? "in use" : "",
          run: () => void setDefaultShell(shells.some((one) => one.path === path) ? name : path),
        })),
        { label: "Another program…", run: () => runNow(browseForShell) },
      ]);
    },
  },
  "workbench.action.terminal.kill": {
    title: "End Terminal",
    enabled: hasTerminal,
    run: () => {
      const { pane } = useTerminals.getState();
      if (pane !== undefined) removeTerminal(pane);
    },
  },
  "workbench.action.terminal.killAll": {
    title: "End All Terminals",
    enabled: hasTerminal,
    run: async () => {
      if (!(await confirmKillAll())) return;
      for (const id of Object.keys(useTerminals.getState().all)) removeTerminal(Number(id));
    },
  },
  "workbench.action.terminal.clear": {
    title: "Clear Terminal",
    mac: "cmd+k",
    when: "terminalFocus",
    enabled: hasTerminal,
    run: () => activeTerminal()?.clear(),
  },
  "marrow.terminal.refresh": {
    title: "Refresh Terminal",
    enabled: hasTerminal,
    run: refreshTerminals,
  },
  "workbench.action.terminal.focusNext": {
    title: "Next Terminal",
    keys: "ctrl+pagedown",
    mac: "cmd+shift+]",
    when: "terminalFocus",
    enabled: hasTerminal,
    run: () => cycleTerminal(1),
  },
  "workbench.action.terminal.focusPrevious": {
    title: "Previous Terminal",
    keys: "ctrl+pageup",
    mac: "cmd+shift+[",
    when: "terminalFocus",
    enabled: hasTerminal,
    run: () => cycleTerminal(-1),
  },
  "workbench.action.terminal.focusFind": {
    title: "Find in Terminal",
    keys: "mod+f",
    when: "terminalFocus",
    enabled: hasTerminal,
    run: () => useTerminals.setState({ finding: true }),
  },
  "workbench.action.terminal.copySelection": {
    title: "Copy Selection",
    hidden: true,
    run: () => copySelection(),
  },
  "workbench.action.terminal.scrollUpPage": {
    title: "Scroll Up",
    keys: "shift+pageup",
    when: "terminalFocus",
    hidden: true,
    run: () => activeTerminal()?.scrollPages(-1),
  },
  "workbench.action.terminal.scrollDownPage": {
    title: "Scroll Down",
    keys: "shift+pagedown",
    when: "terminalFocus",
    hidden: true,
    run: () => activeTerminal()?.scrollPages(1),
  },
  "workbench.action.terminal.runSelectedText": {
    title: "Run Selected Text",
    enabled: hasEditor,
    run: () => {
      const editor = activeCodeEditor();
      const model = editor?.getModel();
      const selection = editor?.getSelection();
      if (!editor || !model || !selection) return;
      const text = selection.isEmpty()
        ? model.getLineContent(selection.startLineNumber)
        : model.getValueInRange(selection);
      shell().showPanel("terminal");
      if (hasTerminal()) sendToTerminal(`${text.replaceAll(/\r?\n/g, "\r")}\r`);
      else newTerminal({ run: text });
    },
  },
});

// Git

const allChanges = () => useGit.getState().status?.changes ?? [];
const unstaged = () => allChanges().filter(({ staged }) => !staged);

registerCommands("Git", {
  "git.clone": { title: "Clone…", run: () => git.clone() },
  "git.cancel": {
    title: "Cancel",
    hidden: true,
    enabled: () => useGit.getState().cancel !== undefined,
    run: () => useGit.getState().cancel?.(),
  },
  "marrow.git.toggle": {
    title: "Turn Source Control On or Off",
    run: () => changeSetting("git.enabled", !setting("git.enabled")),
  },
  "git.init": {
    title: "Make a Repository",
    enabled: () => hasProject() && setting("git.enabled"),
    run: git.initialize,
  },
  "git.commit": {
    title: "Commit",
    enabled: hasRepository,
    run: () => {
      if (useMessage.getState().message.trim() === "") showView("git");
      else commitMessage();
    },
  },
  "git.commitAmend": {
    title: "Change the Last Commit",
    enabled: hasRepository,
    run: async () => {
      const message = "It gets the staged changes, and the message if you wrote one.";
      const choice = await ask("Change the last commit?", message, [
        { id: "amend", label: "Change it", primary: true },
      ]);
      if (choice) commitMessage(true);
    },
  },
  "git.stageAll": {
    title: "Stage All Changes",
    enabled: hasRepository,
    run: () => git.stage(unstaged()),
  },
  "git.unstageAll": {
    title: "Unstage All Changes",
    enabled: hasRepository,
    run: () => git.unstage(allChanges().filter(({ staged }) => staged)),
  },
  "git.cleanAll": {
    title: "Discard All Changes",
    enabled: hasRepository,
    run: () => git.discard(unstaged()),
  },
  "git.checkout": { title: "Switch Branch…", enabled: hasRepository, run: git.chooseBranch },
  "git.branch": { title: "New Branch…", enabled: hasRepository, run: git.createBranch },
  "git.push": { title: "Push", enabled: hasRepository, run: git.push },
  "git.pull": { title: "Pull", enabled: hasRepository, run: git.pull },
  "git.fetch": { title: "Fetch", enabled: hasRepository, run: git.fetch },
  "git.sync": { title: "Pull and Push", enabled: hasRepository, run: git.sync },
  "git.openChange": {
    title: "Open Changes of This File",
    enabled: () => hasRepository() && activePath() !== undefined,
    run: () => {
      const path = activePath();
      if (path) editors().open({ type: "diff", path, staged: false });
    },
  },
});

// Settings and help

const openOwn = async (path: string, start: string) => {
  const exists = await host.stat(path).then(
    () => true,
    () => false,
  );
  if (!exists) {
    const bytes = new TextEncoder().encode(start);
    await host.write(path, bytes, { create: true, overwrite: false });
  }
  openFile(path);
};

registerCommand("workbench.action.openSettings", {
  category: "Preferences",
  title: "Settings",
  keys: "mod+,",
  inTerminal: true,
  run: (options) => {
    if (options?.search !== undefined) useSettingsSearch.setState({ text: options.search });
    editors().open({ type: "settings" });
  },
});
registerCommands("Preferences", {
  "workbench.action.openSettingsJson": {
    title: "Settings File",
    run: () => openOwn(settingsFile(), "{\n}\n"),
  },
  "workbench.action.openGlobalKeybindings": {
    title: "Keyboard Shortcuts",
    keys: "mod+k mod+s",
    run: () => editors().open({ type: "shortcuts" }),
  },
  "workbench.action.openGlobalKeybindingsFile": {
    title: "Keyboard Shortcuts File",
    run: () => openOwn(keybindingsFile(), "[\n]\n"),
  },
  "workbench.action.selectTheme": {
    title: "Theme…",
    keys: "mod+k mod+t",
    run: () =>
      pick(
        "Theme",
        Object.entries(SETTINGS["workbench.colorTheme"].options).map(([id, label]) => ({
          label,
          detail: setting("workbench.colorTheme") === id ? "in use" : "",
          run: () =>
            void changeSetting("workbench.colorTheme", id as Settings["workbench.colorTheme"]),
        })),
      ),
  },
});
const repository = "https://github.com/cryptypus/Marrow";
registerCommands("Help", {
  "marrow.help.github": { title: "Marrow on GitHub", run: () => openUrl(repository) },
  "marrow.help.docs": { title: "Documentation", run: () => openUrl(repository + "#docs") },
  "marrow.help.releases": { title: "Release Notes", run: () => openUrl(repository + "/releases") },
  "marrow.help.issues": {
    title: "Report an Issue",
    run: () => openUrl(repository + "/issues/new"),
  },
  "workbench.action.showWelcomePage": {
    title: "Welcome",
    run: () => editors().open({ type: "welcome" }),
  },
  "marrow.setUp": { title: "Set Up Marrow", run: () => editors().open({ type: "setup" }) },
  "marrow.updates.check": {
    title: "Check for Updates…",
    run: () => checkForUpdates(),
  },
  "marrow.updates.download": {
    title: "Download Update",
    enabled: () => useUpdates.getState().canDownload,
    run: downloadUpdate,
  },
  "marrow.updates.restart": {
    title: "Restart Marrow to Update",
    enabled: () => useUpdates.getState().status === "ready",
    run: restartForUpdate,
  },
  "workbench.action.showAboutDialog": {
    title: "About",
    run: async () => {
      const { version, platform, windowsBuild } = useProject.getState().boot;
      const system = windowsBuild ? `Windows build ${windowsBuild}` : platform;
      const runtime = navigator.userAgent.match(/(?:Edg|Chrome)\/[\d.]+/)?.[0];
      const text = [
        "A desktop code editor for local projects, collaboration and AI agents.",
        "",
        `Version ${version}`,
        `System: ${system}`,
        `Runtime: Tauri 2${runtime ? " · " + runtime : ""}`,
        "Built with Rust, React, TypeScript and Monaco Editor",
        "",
        repository,
      ].join("\n");
      const choice = await ask("About Marrow", text, [
        { id: "github", label: "View on GitHub" },
        { id: "copy", label: "Copy details", primary: true },
      ]);
      if (choice === "copy") await navigator.clipboard.writeText(`Marrow\n${text}`);
      if (choice === "github") await openUrl(repository);
    },
  },
});

// The file being edited

const withModel = (action: (model: monaco.editor.ITextModel) => void) => () => {
  const model = activeCodeEditor()?.getModel();
  if (model) action(model);
};

registerCommands("Editor", {
  changeEditorIndentation: {
    title: "Change Indentation…",
    enabled: hasEditor,
    run: withModel((model) =>
      pick(
        "Indent with",
        [
          ...[2, 4, 8].map((size) => ({ label: `${size} spaces`, insertSpaces: true, size })),
          ...[2, 4, 8].map((size) => ({ label: `Tabs, ${size} wide`, insertSpaces: false, size })),
        ].map(({ label, insertSpaces, size }) => ({
          label,
          run: () => model.updateOptions({ insertSpaces, tabSize: size, indentSize: size }),
        })),
      ),
    ),
  },
  "workbench.action.editor.changeEOL": {
    title: "Change Line Ends…",
    enabled: hasEditor,
    run: withModel((model) =>
      pick("End lines with", [
        { label: "LF", detail: "macOS and Linux", run: () => endLines(model, "LF") },
        { label: "CRLF", detail: "Windows", run: () => endLines(model, "CRLF") },
      ]),
    ),
  },
  "workbench.action.editor.changeEncoding": {
    title: "Change Encoding…",
    enabled: hasEditor,
    run: withModel((model) => {
      const document = documentOf(model);
      if (!document) return;
      pick(
        "Save this file in",
        Object.entries(ENCODING_NAMES).map(([id, label]) => ({
          label,
          detail: document.encoding === id ? "in use" : "",
          run: () => setEncoding(document.id, id as Encoding),
        })),
      );
    }),
  },
  "marrow.explainLanguageServer": {
    title: "Get Help for This Language",
    enabled: hasEditor,
    run: explainAbsentServer,
  },
  "marrow.restartLanguageServers": {
    title: "Restart Language Servers",
    run: restartServers,
  },
});
registerCommand("marrow.setLanguage", {
  category: "Editor",
  title: "Change Language…",
  keys: "mod+k m",
  enabled: hasEditor,
  run: (options) => {
    const model = activeCodeEditor()?.getModel();
    if (!model) return;
    if (options) {
      monaco.editor.setModelLanguage(model, options.language);
      return;
    }
    const seen = new Map<string, string>();
    for (const { id, aliases } of monaco.languages.getLanguages()) {
      if (!seen.has(id)) seen.set(id, aliases?.[0] ?? id);
    }
    pick(
      "Language of this file",
      [...seen]
        .toSorted(([, a], [, b]) => a.localeCompare(b))
        .map(([id, label]) => ({
          label,
          detail: model.getLanguageId() === id ? "in use" : "",
          run: () => monaco.editor.setModelLanguage(model, id),
        })),
    );
  },
});

for (const [id, title] of Object.entries(EDITOR_COMMANDS)) {
  registerCommand(id, {
    title,
    enabled: hasEditor,
    // A server decides whether these work, so Monaco says it when they do not.
    run: () => {
      const editor = activeCodeEditor();
      editor?.focus();
      editor?.trigger("command", id, null);
    },
  });
}

const isLive = () => currentProject() !== undefined;

/** Someone who is here, chosen by name. */
const withPerson = (question: string, act: (person: Person) => unknown) => () => {
  const project = currentProject();
  if (!project) return;
  const people = others(project).filter(({ isAway }) => !isAway);
  if (people.length === 0) {
    inform("No one else is here");
    return;
  }
  pick(
    question,
    people.map((person) => ({
      label: person.name,
      detail: whereIs(person),
      run: () => act(person),
    })),
  );
};

registerCommand("marrow.ui.toggle", {
  title: "Show or Hide a Part",
  hidden: true,
  run: ({ part }) => togglePart(part),
});

registerCommands("View", {
  "workbench.action.customizeLayout": {
    title: "Customize Layout…",
    run: () => executeCommand("workbench.action.openSettings", { search: "hiddenParts" }),
  },
  "marrow.ui.showAll": {
    title: "Show Everything Again",
    run: () => changeSetting("workbench.hiddenParts", undefined),
  },
});

registerCommand("marrow.live.join", {
  title: "Join a Live Project…",
  category: "Live",
  run: async ({ project, folder } = {}) => {
    showView("live");
    await lookForServers();
    const { servers } = useLive.getState();
    const wanted = servers.find((server) => server.project === project);
    if (wanted) {
      await (folder === undefined ? askToJoin(wanted) : joinServer(wanted, folder));
      return;
    }
    if (servers.length === 0 || project !== undefined) {
      inform("Live project not found");
      return;
    }
    pick(
      "Join",
      servers.map((server) => ({
        label: server.name,
        detail: `${server.host} on ${server.device}`,
        run: () =>
          runNow(() => (folder === undefined ? askToJoin(server) : joinServer(server, folder))),
      })),
    );
  },
});

registerCommands("Live", {
  "marrow.live.go": { title: "Go Live", enabled: hasProject, run: goLive },
  "marrow.live.stop": { title: "Stop or Leave", enabled: isLive, run: () => stopLive() },
  "marrow.live.goTo": {
    title: "Go to Person…",
    enabled: isLive,
    run: withPerson("Go to", jumpTo),
  },
  "marrow.live.follow": {
    title: "Follow Person…",
    enabled: isLive,
    run: withPerson("Follow", follow),
  },
  "marrow.live.stopFollowing": {
    title: "Stop Following",
    enabled: () => useLive.getState().following !== undefined,
    run: stopFollowing,
  },
  "marrow.live.invite": {
    title: "Ask Everyone to Come to Me",
    enabled: hasCompany,
    run: () => invite(),
  },
  "marrow.live.invitePerson": {
    title: "Ask Someone to Come to Me…",
    enabled: hasCompany,
    run: withPerson("Ask to come here", invite),
  },
  "marrow.live.checkNetwork": { title: "Check Tailscale Again", run: refreshNetwork },
  "marrow.profile.open": { title: "Edit Profile…", run: openProfile },
});

const terminalPane = () => {
  const { pane, all } = useTerminals.getState();
  return pane === undefined ? undefined : all[pane];
};

registerCommands("Terminal", {
  "marrow.terminal.share": {
    title: "Share Terminal",
    keys: "ctrl+alt+shift+s",
    inTerminal: true,
    enabled: () => {
      const info = terminalPane();
      return isLive() && info !== undefined && !info.remote && info.shared === undefined;
    },
    run: () => shareTerminal(),
  },
  "marrow.terminal.stopSharing": {
    title: "Stop Sharing Terminal",
    inTerminal: true,
    enabled: () => terminalPane()?.shared !== undefined,
    run: () => {
      const shared = terminalPane()?.shared;
      return shared === undefined ? undefined : stopSharing(shared);
    },
  },
  "marrow.terminal.newShared": {
    title: "New Shared Terminal",
    enabled: isLive,
    run: newSharedTerminal,
  },
  "marrow.terminal.askToType": {
    title: "Request to Type",
    enabled: () => remoteTerminal()?.access === "watch",
    run: () => {
      const terminal = remoteTerminal();
      return terminal && askToType(terminal);
    },
  },
});

function remoteTerminal() {
  const remote = terminalPane()?.remote;
  return remote && useLive.getState().terminals.find(({ id }) => id === remote.id);
}

registerCommands("Backups", {
  "marrow.backups.toggleAutomatic": {
    title: "Toggle Automatic Backups",
    enabled: hasProject,
    run: () => changeSetting("marrow.backups.enabled", !setting("marrow.backups.enabled")),
  },
  "marrow.backups.setPassphrase": {
    title: "Set Backup Passphrase…",
    enabled: () => hasProject() && !useBackups.getState().busy,
    run: setBackupPassphrase,
  },
  "marrow.backups.forgetPassphrase": {
    title: "Forget Backup Passphrase",
    enabled: () =>
      hasProject() && !useBackups.getState().busy && useBackups.getState().passphrase !== "",
    run: forgetBackupPassphrase,
  },
  "marrow.backups.createSnapshot": {
    title: "Create Snapshot Now",
    enabled: hasProject,
    run: () => createSnapshotNow("manual", "Manual snapshot"),
  },
  "marrow.backups.refresh": {
    title: "Refresh Backup History",
    enabled: hasProject,
    run: refreshSnapshots,
  },
});

registerCommands("Toolchains", {
  "marrow.compilers.detect": {
    title: "Scan Project Compilers and Tools",
    enabled: hasProject,
    run: () => {
      showView("compilers");
      return detectProjectCompilers(false);
    },
  },
  "marrow.compilers.installApproved": {
    title: "Install Selected Project Toolchains",
    enabled: hasProject,
    run: approveAndInstallToolchains,
  },
});

// Last, because their shortcuts go before those of the window.
registerCommand("editor.action.showContextMenu", {
  title: "Show the Menu at the Cursor",
  keys: "shift+f10",
  when: "editorFocus",
  hidden: true,
  run: () => {
    const editor = activeCodeEditor();
    const position = editor?.getPosition();
    if (!editor || !position) return;
    editor.revealPositionInCenterIfOutsideViewport(position);
    const at = editor.getScrolledVisiblePosition(position);
    const node = editor.getDomNode();
    if (!at || !node) return;
    const { left, top } = node.getBoundingClientRect();
    const place = { clientX: left + at.left, clientY: top + at.top + at.height };
    node.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, ...place }),
    );
  },
});
registerCommand("marrow.files.copyPath", {
  category: "Files",
  title: "Copy Path",
  hidden: true,
  run: ({ paths }) => copyPaths(paths),
});
registerCommand("marrow.files.copyRelativePath", {
  category: "Files",
  title: "Copy Relative Path",
  hidden: true,
  run: ({ paths }) => copyRelativePaths(paths),
});
registerCommand("marrow.problem.copy", {
  category: "Editor",
  title: "Copy the Message of a Problem",
  hidden: true,
  run: ({ message }) => copy(message, "message"),
});
registerCommand("workbench.action.showAllSymbols", {
  category: "Go",
  title: "Go to Symbol in Project…",
  keys: "mod+t",
  enabled: () => projectRoot() !== null,
  run: () => useOverlay.getState().show({ kind: "palette", text: "#" }),
});
registerAgentCommands(showView);
registerArchitectureCommands();
registerBrowserCommands();
registerDebugCommands(showView);
registerEnvironmentCommands();
registerTestingCommands(showView);
registerAddonCommands(showView);
registerWorkflowCommands(showView);
registerSessionCommands();
registerViewerCommands();
registerPluginCommands();
setCanPaste(async () => (await pasteSource()) !== undefined);
defineMenus();
