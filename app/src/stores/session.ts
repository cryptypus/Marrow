/** What Marrow remembers: the layout of each project, and the projects opened lately. */
import { create } from "zustand";

import { adoptBackup, readBackups } from "../documents/backups";
import { openDocument } from "../documents/documents";
import { editorOfGroup } from "../editors/active";
import { loadViewStates, rememberViewState, savedViewStates } from "../editors/viewStates";
import { host } from "../host/bridge";
import { activate, allTabs, editorId, groupOrder, openEditor } from "../layout/editors";
import { parseLayout, VERSION } from "../layout/saved";
import { parseSavedTerminalLayout, type SavedTerminalLayout } from "../terminals/tree";
import { isInside, join, samePath } from "../utils/paths";
import { useEditors } from "./editors";
import { projectRoot, stateFolder, useProject } from "./project";
import { useShell } from "./shell";

const SAVE_MS = 400;
const RECENT_LIMIT = 30;

interface SessionState {
  /** Folders of the explorer that are open. */
  expanded: string[];
  /** The last message of the group chat that was read. */
  chatRead: number;
  recent: string[];
  /** The first-run page was finished or skipped. */
  welcomed: boolean;
  /** Folders whose code may be run by language servers. */
  trusted: string[];
  /** Language servers the user does not want to hear about. */
  ignoredServers: string[];
}

export const useSession = create<SessionState>()(() => ({
  expanded: [],
  chatRead: 0,
  recent: [],
  welcomed: false,
  trusted: [],
  ignoredServers: [],
}));

const stateFile = () => join(stateFolder(), "state.json");
const globalFile = () => join(useProject.getState().boot.dataDir, "state.json");

async function readObject(path: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(await host.read(path)));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    // Missing or damaged. Nothing the user wrote is in here, so starting afresh is fine.
    return {};
  }
}

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

let timer: ReturnType<typeof setTimeout> | undefined;
let writing: Promise<unknown> = Promise.resolve();
let terminalLayoutHooks:
  | {
      save: () => SavedTerminalLayout | undefined;
      restore: (saved: SavedTerminalLayout | undefined) => void;
    }
  | undefined;

let pendingTerminals: SavedTerminalLayout | undefined;

/** Connects terminal layout persistence without pulling xterm into this module. */
export function connectTerminalLayout(hooks: NonNullable<typeof terminalLayoutHooks>) {
  terminalLayoutHooks = hooks;
}

/** Reopens saved terminals once shells have been detected. */
export function restorePendingTerminals() {
  const saved = pendingTerminals;
  pendingTerminals = undefined;
  terminalLayoutHooks?.restore(saved);
}

export function flushSession(): Promise<unknown> {
  clearTimeout(timer);
  timer = undefined;
  const { layout } = useEditors.getState();
  for (const group of groupOrder(layout.root)) {
    const editor = editorOfGroup(group);
    const active = layout.groups[group]?.active;
    if (editor && active) rememberViewState(group, active, editor.saveViewState());
  }
  const terminals = terminalLayoutHooks?.save();
  const state = {
    version: VERSION,
    editors: layout,
    shell: useShell.getState().layout,
    views: savedViewStates(),
    expanded: useSession.getState().expanded,
    chatRead: useSession.getState().chatRead,
    ...(terminals ? { terminals } : {}),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(state));
  // A layout that cannot be saved is not worth bothering anyone about.
  writing = writing
    .then(() => host.write(stateFile(), bytes, { create: true, overwrite: true }))
    .catch(console.warn);
  return writing;
}

export function scheduleSave() {
  timer ??= setTimeout(() => void flushSession(), SAVE_MS);
}

/** Restores the layout and unsaved text of the open project, and saves later changes. */
export async function startSession() {
  const [saved, known] = await Promise.all([readObject(stateFile()), readObject(globalFile())]);
  useSession.setState({
    expanded: texts(saved["expanded"]),
    chatRead: typeof saved["chatRead"] === "number" ? saved["chatRead"] : 0,
    recent: texts(known["recent"]),
    welcomed: known["welcomed"] === true,
    trusted: texts(known["trusted"]),
    ignoredServers: texts(known["ignoredServers"]),
  });
  loadViewStates(saved["views"]);
  const layout = parseLayout(saved);
  if (layout) {
    useShell.getState().load(layout.shell);
    useEditors.getState().load(layout.editors);
  }
  pendingTerminals = parseSavedTerminalLayout(saved["terminals"]);
  await restoreUnsaved();

  const saveOnChange = (state: object, before: object) => {
    const [now, then] = [state as { layout?: unknown }, before as { layout?: unknown }];
    if (now.layout !== then.layout) scheduleSave();
  };
  useEditors.subscribe(saveOnChange);
  useShell.subscribe(saveOnChange);
  useSession.subscribe((state, before) => {
    if (state.expanded !== before.expanded || state.chatRead !== before.chatRead) scheduleSave();
  });
  const root = projectRoot();
  if (root !== null) await rememberProject(root);
}

async function restoreUnsaved() {
  const backups = await readBackups();
  await Promise.all(
    backups.map(async (backup) => {
      const id = editorId(backup.input);
      // Shown before it is loaded, so that a problem with it can be seen.
      useEditors.getState().update((layout) => {
        if (allTabs(layout).some((tab) => tab.id === id)) return layout;
        const { activeGroup } = layout;
        const active = layout.groups[activeGroup]?.active;
        const opened = openEditor(layout, backup.input);
        return active ? activate(opened, activeGroup, active) : opened;
      });
      adoptBackup(id);
      await openDocument(backup.input, backup);
    }),
  );
}

type Shared = Pick<SessionState, "recent" | "welcomed" | "trusted" | "ignoredServers">;

/** Several windows share this file, so it is read again before each change. */
async function changeShared(change: (shared: Shared) => Partial<Shared>) {
  const known = await readObject(globalFile());
  const shared = {
    recent: texts(known["recent"]),
    welcomed: known["welcomed"] === true,
    trusted: texts(known["trusted"]),
    ignoredServers: texts(known["ignoredServers"]),
  };
  const next = { ...shared, ...change(shared) };
  useSession.setState(next);
  const bytes = new TextEncoder().encode(JSON.stringify(next, null, 2));
  await host.write(globalFile(), bytes, { create: true, overwrite: true });
}

const without = (paths: string[], path: string) => paths.filter((one) => !samePath(one, path));

export const rememberProject = (path: string) =>
  changeShared(({ recent }) => ({
    recent: [path, ...without(recent, path)].slice(0, RECENT_LIMIT),
  }));
export const forgetProject = (path: string) =>
  changeShared(({ recent }) => ({ recent: without(recent, path) }));
export const finishWelcome = () => changeShared(() => ({ welcomed: true }));
export const rememberTrust = (path: string) =>
  changeShared(({ trusted }) => ({ trusted: [...without(trusted, path), path] }));
export const ignoreServer = (key: string) =>
  changeShared(({ ignoredServers }) => ({ ignoredServers: [...ignoredServers, key] }));

/** Folders inside a trusted one are trusted too. */
export const isTrusted = (path: string) =>
  useSession.getState().trusted.some((folder) => isInside(path, folder));
