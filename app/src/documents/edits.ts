/**
 * Changes to files made by anything other than typing: a language server, a replacement in the
 * whole project, or later an agent. Each one is a single step, says who made it, and can be undone.
 */
import { create } from "zustand";

import { monaco } from "../editors/monaco";
import { documentId, documentState, modelOf, openDocument } from "./documents";

/** Who made a change. Phase 3 adds AI agents. */
export type Author =
  | "user"
  | "language-server"
  | "search"
  | "git"
  | `peer:${string}`
  | `agent:${string}`
  | `plugin:${string}`;

export interface TextChange {
  path: string;
  range: monaco.IRange;
  text: string;
}

export interface AppliedEdit {
  id: number;
  author: Author;
  label: string;
  at: number;
  paths: string[];
  undone: boolean;
}

interface Applied {
  id: string;
  after: number;
}

const HISTORY_LIMIT = 200;

export const useEdits = create<{ history: AppliedEdit[] }>()(() => ({ history: [] }));
const details = new Map<number, Applied[]>();
let lastId = 0;

interface ApplyOptions {
  label: string;
  /** The version of each file that the ranges were made for. A newer file refuses the edit. */
  versions?: Record<string, number>;
}

/** Applies all changes or none, and returns the number to undo them with. */
export async function applyEdits(
  author: Author,
  changes: TextChange[],
  { label, versions = {} }: ApplyOptions,
): Promise<number> {
  const byPath = new Map<string, TextChange[]>();
  for (const change of changes) {
    byPath.set(change.path, [...(byPath.get(change.path) ?? []), change]);
  }
  const opened = await Promise.all(
    [...byPath].map(async ([path, edits]) => {
      const model = await openDocument({ type: "file", path });
      if (!model) throw new Error(`${path} could not be opened, so nothing was changed.`);
      return { path, edits, model };
    }),
  );
  // Checked after everything is loaded, because nothing can change between here and the edits.
  for (const { path, model } of opened) {
    if (documentState(documentId(path))?.readonly) {
      throw new Error(`${path} is read-only, so nothing was changed.`);
    }
    const version = versions[path];
    if (version !== undefined && model.getVersionId() !== version) {
      throw new Error(`${path} changed in the meantime, so nothing was changed.`);
    }
  }
  const applied: Applied[] = opened.map(({ path, edits, model }) => {
    model.pushStackElement();
    model.pushEditOperations(
      null,
      edits.map(({ range, text }) => ({ range: monaco.Range.lift(range), text })),
      () => null,
    );
    model.pushStackElement();
    return { id: documentId(path), after: model.getAlternativeVersionId() };
  });
  lastId += 1;
  details.set(lastId, applied);
  const entry: AppliedEdit = {
    id: lastId,
    author,
    label,
    at: Date.now(),
    paths: opened.map(({ path }) => path),
    undone: false,
  };
  useEdits.setState(({ history }) => {
    const next = [...history, entry];
    if (next.length > HISTORY_LIMIT) {
      for (const dropped of next.slice(0, next.length - HISTORY_LIMIT)) details.delete(dropped.id);
    }
    return { history: next.slice(-HISTORY_LIMIT) };
  });
  return lastId;
}

/** Takes back an edit in every file it changed, unless one of them has been changed since. */
export async function undoEdit(id: number) {
  const applied = details.get(id);
  if (!applied) throw new Error("This change can no longer be undone.");
  const models = applied.map((one) => ({ ...one, model: modelOf(one.id) }));
  if (models.some(({ model, after }) => model?.getAlternativeVersionId() !== after)) {
    throw new Error("One of the files was changed since. Undo it there first.");
  }
  await Promise.all(models.map(({ model }) => model?.undo()));
  details.delete(id);
  useEdits.setState(({ history }) => ({
    history: history.map((entry) => (entry.id === id ? { ...entry, undone: true } : entry)),
  }));
}
