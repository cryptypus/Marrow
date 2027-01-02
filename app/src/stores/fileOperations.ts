/** Creating, moving and deleting files for the user. All but deleting can be undone here. */
import { closeDocument, documentId, openMoved, useDocuments } from "../documents/documents";
import type { Author } from "../documents/edits";
import { host, isHostError, messageOf } from "../host/bridge";
import { baseName, extensionOf, isInside, join, parentOf, samePath } from "../utils/paths";
import { allTabs } from "../layout/editors";
import { useEditors } from "./editors";
import { pointTabsAt } from "./files";
import { confirmDone, notify } from "./notifications";
import { ask } from "./overlay";
import { useProject } from "./project";
import { selectInTree, treeChanged } from "./tree";

type Operation =
  | { kind: "move"; moves: { from: string; to: string }[] }
  | { kind: "create"; paths: string[] };

interface Done {
  author: Author;
  label: string;
  operation: Operation;
}

const done: Done[] = [];
const LIMIT = 100;

function record(author: Author, label: string, operation: Operation) {
  done.push({ author, label, operation });
  if (done.length > LIMIT) done.shift();
}

/** What is wrong with a file name, if anything. Every system refuses `/`, Windows much more. */
export function problemWithName(name: string, taken: string[]): string | undefined {
  const { platform } = useProject.getState().boot;
  const windows = platform === "win32";
  const parts = name.split(windows ? /[\\/]/ : "/");
  if (name.trim() === "") return "Type a name.";
  if (parts.some((part) => part === "" || part === "." || part === "..")) return "Type a name.";
  if (windows) {
    if (/[<>:"|?*]/.test(name)) return 'Windows does not allow < > : " | ? * in names.';
    if (parts.some((part) => /[. ]$/.test(part))) {
      return "Windows does not allow names that end with a dot or a space.";
    }
    if (parts.some((part) => /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))) {
      return "Windows keeps this name for itself.";
    }
  }
  const same = (a: string, b: string) =>
    platform === "linux" ? a === b : a.toLowerCase() === b.toLowerCase();
  return taken.some((other) => same(other, name)) ? `${name} already exists here.` : undefined;
}

export async function createFile(folder: string, name: string, author: Author = "user") {
  const path = join(folder, name);
  await host.write(path, new Uint8Array(), { create: true, overwrite: false });
  record(author, `Create ${name}`, { kind: "create", paths: [path] });
  await shown(path);
  return path;
}

export async function createFolder(folder: string, name: string, author: Author = "user") {
  const path = join(folder, name);
  await host.createFolder(path);
  record(author, `Create ${name}`, { kind: "create", paths: [path] });
  await shown(path);
  return path;
}

async function shown(path: string) {
  treeChanged([path]);
  await selectInTree(path);
}

/** Moves or renames, together with what is open. */
async function move(from: string, to: string, overwrite = false) {
  const open = Object.values(useDocuments.getState().all).flatMap(({ id, input }) =>
    input.type === "file" && isInside(input.path, from) ? [{ id, path: input.path }] : [],
  );
  await host.rename(from, to, overwrite);
  for (const { id, path } of open) {
    const next = to + path.slice(from.length);
    if (documentId(next) === id) {
      // Only the case of the name changed, so the open text stays.
      pointTabsAt(id, next);
      continue;
    }
    await openMoved(id, next);
    pointTabsAt(id, next);
    closeDocument(id);
  }
  // Pictures and the like have a tab but no text.
  for (const { id, input } of allTabs(useEditors.getState().layout)) {
    if (input.type !== "file" || !isInside(input.path, from)) continue;
    if (!open.some((one) => one.id === id)) pointTabsAt(id, to + input.path.slice(from.length));
  }
}

export async function rename(from: string, name: string, author: Author = "user") {
  const to = join(parentOf(from), name);
  if (from === to) return;
  await move(from, to);
  record(author, `Rename ${baseName(from)}`, { kind: "move", moves: [{ from, to }] });
  treeChanged([from, to]);
  await selectInTree(to);
}

/** Asks before something with the same name is replaced. `undefined` means it was cancelled. */
async function mayReplace(to: string): Promise<boolean | undefined> {
  const exists = await host.stat(to).then(
    () => true,
    () => false,
  );
  if (!exists) return false;
  const message = "What is there now goes to the bin.";
  const choice = await ask(`Replace ${baseName(to)}?`, message, [
    { id: "replace", label: "Replace", primary: true },
  ]);
  return choice ? true : undefined;
}

export async function moveInto(paths: string[], folder: string, author: Author = "user") {
  const moves: { from: string; to: string }[] = [];
  for (const from of topMost(paths)) {
    const to = join(folder, baseName(from));
    if (samePath(from, to)) continue;
    if (isInside(folder, from)) throw new Error("A folder cannot be moved into itself.");
    const replace = await mayReplace(to);
    if (replace === undefined) continue;
    if (replace) await host.delete(to, { recursive: true, toBin: true });
    await move(from, to);
    moves.push({ from, to });
  }
  if (moves.length === 0) return;
  record(author, "Move", { kind: "move", moves });
  treeChanged(moves.flatMap(({ from, to }) => [from, to]));
}

/** `file.txt`, then `file copy.txt`, then `file copy 2.txt`. */
export function copyName(name: string, taken: string[]): string {
  const extension = extensionOf(name);
  const ending = extension === "" ? "" : name.slice(-extension.length - 1);
  const stem = name.slice(0, name.length - ending.length);
  const used = new Set(taken.map((other) => other.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let count = 1; ; count += 1) {
    const candidate = `${stem} copy${count > 1 ? ` ${count}` : ""}${ending}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

export async function copyInto(paths: string[], folder: string, author: Author = "user") {
  const made: string[] = [];
  const sources = topMost([...new Set(paths)]);
  if (sources.some((from) => isInside(folder, from))) {
    throw new Error("A folder cannot be copied into itself.");
  }
  const taken = (await host.list(folder)).map(([name]) => name);
  try {
    for (const from of sources) {
      const name = copyName(baseName(from), taken);
      const to = join(folder, name);
      await host.copy(from, to, false);
      taken.push(name);
      made.push(to);
    }
  } finally {
    if (made.length) {
      record(author, "Copy", { kind: "create", paths: made });
      treeChanged(made);
    }
  }
}

/** Without those whose folder is in the list too. */
function topMost(paths: string[]): string[] {
  return paths.filter(
    (path) => !paths.some((other) => !samePath(other, path) && isInside(path, other)),
  );
}

export async function deleteFiles(paths: string[], { forGood = false } = {}) {
  const targets = topMost(paths);
  const [first] = targets;
  if (!first) return;
  const what = targets.length === 1 ? baseName(first) : `${targets.length} items`;
  const unsaved = Object.values(useDocuments.getState().all).filter(
    ({ dirty, input }) =>
      dirty && input.type === "file" && targets.some((path) => isInside(input.path, path)),
  );
  const where = forGood ? "This cannot be undone." : "It goes to the bin.";
  const message =
    unsaved.length > 0 ? `${where} There are unsaved changes, which stay open here.` : where;
  const choice = await ask(`Delete ${what}${forGood ? " for good" : ""}?`, message, [
    { id: "delete", label: "Delete", primary: true },
  ]);
  if (!choice) return;
  for (const path of targets) {
    try {
      await host.delete(path, { recursive: true, toBin: !forGood });
    } catch (error) {
      if (isHostError(error) && error.code === "EntryNotFound") continue;
      if (forGood) notify(`${baseName(path)} could not be deleted: ${messageOf(error)}`);
      else await deleteForGood(path, error);
    }
  }
  treeChanged(targets);
}

/** Network drives and some disks have no bin. */
async function deleteForGood(path: string, cause: unknown) {
  const choice = await ask(
    `Delete ${baseName(path)} for good?`,
    "It could not be moved to the bin, so it cannot be brought back.",
    [{ id: "delete", label: "Delete for good" }],
  );
  if (!choice) throw cause;
  await host.delete(path, { recursive: true, toBin: false });
}

/** Takes back the last change to files that was made in the explorer. */
export async function undoFileOperation() {
  const last = done.pop();
  if (!last) return;
  const { label, operation } = last;
  if (operation.kind === "move") {
    for (const { from, to } of operation.moves.toReversed()) await move(to, from);
    treeChanged(operation.moves.flatMap(({ from, to }) => [from, to]));
  } else {
    for (const path of operation.paths) await host.delete(path, { recursive: true, toBin: true });
    treeChanged(operation.paths);
  }
  confirmDone(`Undid: ${label}`);
}
