import { Columns2, Pin, PinOff, Rows2 } from "lucide-react";

import { runCommand } from "../commands/registry";
import { documentId, useDocuments } from "../documents/documents";
import { pathInProject, useGit } from "../git/store";
import { activate, keepTab, splitGroup, type Tab, togglePin } from "../layout/editors";
import { useEditors } from "../stores/editors";
import { closeTabsAsking } from "../stores/files";
import { projectRoot } from "../stores/project";
import { revealInExplorer } from "../stores/tree";
import { copy } from "../utils/copy";
import { relativeTo, samePath } from "../utils/paths";
import type { Places } from "./places";
import { defineMenu, type MenuItem } from "./registry";

/** A comparison is of a file too, whose text may not be saved. */
const isSaved = ({ id, input, pinned }: Tab) =>
  !pinned &&
  useDocuments.getState().all["path" in input ? documentId(input.path) : id]?.dirty !== true;
const pathOf = ({ input }: Tab) => ("path" in input ? input.path : undefined);
const update = (change: Parameters<ReturnType<typeof useEditors.getState>["update"]>[0]) =>
  useEditors.getState().update(change);
const relative = (path: string) => relativeTo(path, projectRoot());

type Files = Places["explorer.many"];

const system: MenuItem<Files>[] = [
  { command: "revealFileInOS", label: "Show in file manager" },
  { command: "openInTerminal", label: "Open in terminal" },
];
const making: MenuItem<Files>[] = [
  { command: "explorer.newFile", label: "New file…", with: ({ paths }) => paths[0] },
  { command: "explorer.newFolder", label: "New folder…", with: ({ paths }) => paths[0] },
];
const paste: MenuItem<Files> = {
  command: "filesExplorer.paste",
  // Shown grey, so that nobody looks for it.
  unless: async () => {
    try {
      return (await canPaste()) ? undefined : "nothing was copied";
    } catch {
      return "clipboard unavailable";
    }
  },
};
const moving: MenuItem<Files>[] = [
  { command: "filesExplorer.cut" },
  { command: "filesExplorer.copy" },
];
const names = (paths: string[]) => (paths.length === 1 ? "path" : `${paths.length} paths`);
const copying: MenuItem<Files>[] = [
  {
    command: "marrow.files.copyPath",
    label: "Copy path",
    with: ({ paths }) => ({ paths }),
  },
  {
    command: "marrow.files.copyRelativePath",
    label: "Copy relative path",
    with: ({ paths }) => ({ paths }),
  },
];
const removing: MenuItem<Files>[] = [
  { command: "renameFile", label: "Rename…", when: ({ paths }) => paths.length === 1 },
  { command: "moveFileToTrash", label: "Delete" },
];

let canPaste = async () => false;
/** The explorer knows whether something was cut or copied there. */
export const setCanPaste = (test: () => Promise<boolean>) => {
  canPaste = test;
};

export const copyPaths = (paths: string[]) => copy(paths.join("\n"), names(paths));
export const copyRelativePaths = (paths: string[]) =>
  copy(paths.map(relative).join("\n"), paths.length === 1 ? "relative path" : names(paths));

const isChanged = (path: string) =>
  useGit.getState().status?.changes.some((one) => samePath(pathInProject(one), path)) === true;

export function defineFileMenus() {
  defineMenu(
    "explorer.file",
    [
      { command: "explorer.openToSide", label: "Open to the side" },
      {
        command: "marrow.files.openChanges",
        label: "Open changes",
        when: ({ paths: [path] }) => path !== undefined && isChanged(path),
        run: ({ paths: [path] }) =>
          path === undefined
            ? undefined
            : useEditors.getState().open({ type: "diff", path, staged: false }),
      },
      {
        command: "marrow.ai.addFile",
        label: "Send to the chat",
        with: ({ paths: [path] }) => ({ path }),
      },
    ],
    [...moving, paste],
    copying,
    system,
    removing,
  );
  defineMenu(
    "explorer.folder",
    making,
    [
      {
        command: "workbench.action.findInFiles",
        label: "Find in folder…",
        with: ({ paths: [path = ""] }) => ({ include: `./${relative(path)}` }),
      },
    ],
    [...moving, paste],
    copying,
    system,
    removing,
  );
  defineMenu("explorer.many", moving, copying, removing);
  defineMenu("explorer.empty", making, [paste], system, [
    { command: "workbench.files.action.collapseExplorerFolders", label: "Close all folders" },
  ]);

  defineMenu(
    "tab",
    [
      {
        command: "marrow.tab.close",
        label: "Close",
        run: ({ group, tab }) => closeTabsAsking(group, ({ id }) => id === tab.id),
      },
      {
        command: "marrow.tab.closeOthers",
        label: "Close others",
        unless: ({ group }) => (tabsOf(group).length > 1 ? undefined : "there are none"),
        run: ({ group, tab }) =>
          closeTabsAsking(group, ({ id, pinned }) => id !== tab.id && !pinned),
      },
      {
        command: "marrow.tab.closeRight",
        label: "Close to the right",
        unless: ({ group, tab }) =>
          tabsOf(group).at(-1)?.id === tab.id ? "this is the last" : undefined,
        run: ({ group, tab }) => {
          const own = tabsOf(group).findIndex(({ id }) => id === tab.id);
          return closeTabsAsking(group, ({ pinned }, index) => !pinned && index > own);
        },
      },
      {
        command: "marrow.tab.closeSaved",
        label: "Close saved",
        run: ({ group }) => closeTabsAsking(group, isSaved),
      },
      {
        command: "marrow.tab.closeAll",
        label: "Close all",
        run: ({ group }) => closeTabsAsking(group, ({ pinned }) => !pinned),
      },
    ],
    [
      {
        command: "marrow.tab.keep",
        label: "Keep open",
        when: ({ tab }) => tab.preview === true,
        run: ({ tab }) => update((layout) => keepTab(layout, tab.id)),
      },
      {
        command: "marrow.tab.pin",
        label: "Pin",
        icon: Pin,
        when: ({ tab }) => !tab.pinned,
        run: ({ group, tab }) => update((layout) => togglePin(layout, group, tab.id)),
      },
      {
        command: "marrow.tab.unpin",
        label: "Unpin",
        icon: PinOff,
        when: ({ tab }) => tab.pinned === true,
        run: ({ group, tab }) => update((layout) => togglePin(layout, group, tab.id)),
      },
      {
        command: "marrow.tab.splitRight",
        label: "Split right",
        icon: Columns2,
        run: ({ group, tab }) => update((layout) => splitGroup(layout, group, "right", tab.input)),
      },
      {
        command: "marrow.tab.splitDown",
        label: "Split down",
        icon: Rows2,
        run: ({ group, tab }) => update((layout) => splitGroup(layout, group, "bottom", tab.input)),
      },
    ],
    [
      {
        command: "marrow.files.copyPath",
        label: "Copy path",
        when: ({ tab }) => pathOf(tab) !== undefined,
        with: ({ tab }) => ({ paths: [pathOf(tab)] }),
      },
      {
        command: "marrow.files.copyRelativePath",
        label: "Copy relative path",
        when: ({ tab }) => pathOf(tab) !== undefined,
        with: ({ tab }) => ({ paths: [pathOf(tab)] }),
      },
      {
        command: "marrow.tab.showInExplorer",
        label: "Show in explorer",
        when: ({ tab }) => pathOf(tab) !== undefined,
        run: ({ tab }) => revealInExplorer(pathOf(tab)!),
      },
      {
        command: "marrow.tab.reopenWith",
        label: "Reopen with…",
        when: ({ tab }) => tab.input.type === "file",
        run: ({ group, tab }) => {
          update((layout) => activate(layout, group, tab.id));
          runCommand("workbench.action.reopenWithEditor");
        },
      },
    ],
  );
  defineMenu(
    "tabs.empty",
    [
      { command: "workbench.action.files.newUntitledFile", label: "New file" },
      { command: "workbench.action.files.openFile", label: "Open file…" },
      { command: "workbench.action.reopenClosedEditor", label: "Reopen closed tab" },
    ],
    [
      {
        command: "marrow.tabs.splitRight",
        label: "Split right",
        icon: Columns2,
        run: ({ group }) => update((layout) => splitGroup(layout, group, "right")),
      },
      {
        command: "marrow.tabs.splitDown",
        label: "Split down",
        icon: Rows2,
        run: ({ group }) => update((layout) => splitGroup(layout, group, "bottom")),
      },
      {
        command: "marrow.tabs.closeAll",
        label: "Close all in this group",
        unless: ({ group }) => (tabsOf(group).length > 0 ? undefined : "none are open"),
        run: ({ group }) => closeTabsAsking(group, ({ pinned }) => !pinned),
      },
    ],
  );
  defineMenu(
    "search.result",
    [
      {
        command: "vscode.open",
        label: "Open",
        with: ({ path, line }) => ({ path, ...(line === undefined ? {} : { line }) }),
      },
      {
        command: "workbench.action.findInFiles",
        label: "Find only in this file",
        with: ({ path }) => ({ include: `./${relative(path)}` }),
      },
    ],
    [
      {
        command: "marrow.search.copyLine",
        label: "Copy the line",
        when: ({ line }) => line !== undefined,
        run: ({ text }) => copy(text, "line"),
      },
      {
        command: "marrow.files.copyPath",
        label: "Copy path",
        with: ({ path }) => ({ paths: [path] }),
      },
    ],
    [
      {
        command: "marrow.search.showInExplorer",
        label: "Show in explorer",
        run: ({ path }) => revealInExplorer(path),
      },
    ],
  );
  defineMenu("problem", [
    {
      command: "vscode.open",
      label: "Go to it",
      with: ({ path, line }) => ({ path, line }),
    },
    { command: "marrow.problem.copy", label: "Copy the message", with: (problem) => problem },
  ]);
}

const tabsOf = (group: string) => useEditors.getState().layout.groups[group]?.tabs ?? [];
