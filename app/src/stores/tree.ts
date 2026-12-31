/** The files of the project as the explorer shows them. Folders are read when they are opened. */
import { create } from "zustand";

import { host, messageOf } from "../host/bridge";
import { baseName, isInside, join, parentOf, pathKey, samePath } from "../utils/paths";
import { notify } from "./notifications";
import { projectRoot } from "./project";
import { useSession } from "./session";
import { setting } from "./settings";
import { useShell } from "./shell";
import { excluder } from "../utils/globs";

export interface Entry {
  path: string;
  name: string;
  isFolder: boolean;
  isLink: boolean;
}

interface TreeState {
  /** What is in each folder that was read, by path key. */
  folders: Record<string, Entry[]>;
  selected: string[];
  /** The row with the focus. */
  focused: string | undefined;
  /** A file or folder being named in the tree. */
  editing: Editing | undefined;
  /** Counts requests to bring the focused row into view. */
  reveal: number;
}

export type Editing =
  | { kind: "rename"; path: string }
  | { kind: "newFile" | "newFolder"; folder: string };

export const useTree = create<TreeState>()(() => ({
  folders: {},
  selected: [],
  focused: undefined,
  editing: undefined,
  reveal: 0,
}));

const FOLDER = 2;
const LINK = 64;

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
/** Folders first, then by name. */
export const inOrder = (a: Entry, b: Entry) =>
  Number(b.isFolder) - Number(a.isFolder) || names.compare(a.name, b.name);

export async function readFolder(path: string) {
  const root = projectRoot();
  const list = await host.list(path);
  const hides = excluder(setting("files.exclude"), root ?? path);
  const entries = list
    .map(([name, type]) => ({
      name,
      path: join(path, name),
      isFolder: (type & FOLDER) !== 0,
      isLink: (type & LINK) !== 0,
    }))
    .filter((entry) => !hides(entry.path))
    .toSorted(inOrder);
  useTree.setState(({ folders }) => ({ folders: { ...folders, [pathKey(path)]: entries } }));
  return entries;
}

/** Set by live projects: whether a folder is only not here yet. */
let isComing: (path: string) => boolean = () => false;
export const setComing = (test: typeof isComing) => {
  isComing = test;
};

export const isExpanded = (path: string) =>
  useSession.getState().expanded.some((one) => samePath(one, path));

export async function expand(path: string) {
  try {
    await readFolder(path);
  } catch (error) {
    if (isComing(path)) {
      useSession.setState(({ expanded }) => ({ expanded: [...expanded, path] }));
      return;
    }
    notify(`${baseName(path)} could not be read: ${messageOf(error)}`);
    return;
  }
  if (!isExpanded(path)) {
    useSession.setState(({ expanded }) => ({ expanded: [...expanded, path] }));
  }
}

export function collapse(path: string) {
  useSession.setState(({ expanded }) => ({
    expanded: expanded.filter((one) => !samePath(one, path)),
  }));
}

export const collapseAll = () => useSession.setState({ expanded: [] });

/** Reads the project's folder and every open one, for example after the settings changed. */
export async function loadTree() {
  const root = projectRoot();
  if (root === null) return;
  await readFolder(root).catch((error: unknown) =>
    notify(`The folder could not be read: ${messageOf(error)}`),
  );
  const { expanded } = useSession.getState();
  const read = await Promise.all(
    expanded.map((path) =>
      readFolder(path).then(
        () => path,
        () => undefined,
      ),
    ),
  );
  const still = read.filter((path) => path !== undefined);
  // Folders that are gone would otherwise stay in the list for ever.
  if (still.length < expanded.length) useSession.setState({ expanded: still });
}

/** Call with files that appeared or went away on the disk. */
export function treeChanged(paths: string[]) {
  const { folders } = useTree.getState();
  const parents = new Map(paths.map((path) => [pathKey(parentOf(path)), parentOf(path)]));
  for (const [key, path] of parents) {
    if (!(key in folders)) continue;
    readFolder(path).catch(() => {
      useTree.setState(({ folders: { [key]: _gone, ...rest } }) => ({ folders: rest }));
    });
  }
}

/** Opens the folders above a file and selects it. */
export async function selectInTree(path: string) {
  const root = projectRoot();
  if (root === null || !isInside(path, root)) return;
  const above: string[] = [];
  for (let folder = parentOf(path); isInside(folder, root); folder = parentOf(folder)) {
    if (samePath(folder, root) || samePath(folder, path)) break;
    above.unshift(folder);
  }
  for (const folder of above) await expand(folder);
  useTree.setState(({ reveal }) => ({ selected: [path], focused: path, reveal: reveal + 1 }));
}

export function revealInExplorer(path: string) {
  useShell.getState().showView("explorer");
  void selectInTree(path);
}
