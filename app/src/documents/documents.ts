/**
 * Open files: their text, whether it is saved, and what happened to the file on the disk. The
 * text lives in a Monaco model, one per file however many tabs show it.
 */
import { create } from "zustand";

import { monaco } from "../editors/monaco";
import { host, isHostError, messageOf } from "../host/bridge";
import { type EditorInput, editorId } from "../layout/editors";
import { baseName, isInside, pathKey } from "../utils/paths";
import { deleteBackup, scheduleBackup } from "./backups";
import { difference } from "./change";
import { decode, encode, type Encoding } from "./encoding";

export type DocumentInput = Extract<EditorInput, { type: "file" | "untitled" }>;

/** What the interface shows about a document. */
export interface DocumentState {
  id: string;
  input: DocumentInput;
  status: "loading" | "ready" | "failed";
  /** Why the file cannot be shown. */
  problem?: string;
  /** It is not text, or too much of it, so its bytes are shown instead. */
  binary: boolean;
  dirty: boolean;
  /** The file changed on the disk while there were unsaved changes here. */
  conflict: boolean;
  /** The file is no longer on the disk. */
  missing: boolean;
  readonly: boolean;
  /** Shared with others. What is typed is safe and on its way at once, so it is never unsaved. */
  live: boolean;
  /** Where a file that has not arrived yet comes from. */
  waitsFor?: string | undefined;
  encoding: Encoding;
  language: string;
}

interface Text {
  model: monaco.editor.ITextModel;
  /** The model's version when it last matched the file. -1 when it never did. */
  savedVersion: number;
  /** When the file was last changed, as far as is known. */
  mtime: number;
}

interface DocumentsState {
  all: Record<string, DocumentState>;
}

export const useDocuments = create<DocumentsState>()(() => ({ all: {} }));

const texts = new Map<string, Text>();
const loading = new Map<string, Promise<monaco.editor.ITextModel | undefined>>();

export const documentState = (id: string) => useDocuments.getState().all[id];
export const modelOf = (id: string) => texts.get(id)?.model;
export const documentId = (path: string) => editorId({ type: "file", path });

function patch(id: string, change: Partial<DocumentState>) {
  const current = documentState(id);
  if (!current) return;
  const same = Object.entries(change).every(
    ([key, value]) => current[key as keyof DocumentState] === value,
  );
  if (same) return;
  useDocuments.setState(({ all }) => ({ all: { ...all, [id]: { ...current, ...change } } }));
}

export function uriOf(input: DocumentInput): monaco.Uri {
  return input.type === "file"
    ? monaco.Uri.file(input.path)
    : monaco.Uri.from({ scheme: "untitled", path: `/Untitled-${input.number}` });
}

/** The path of a file's address. Monaco writes drive letters small, unlike Windows. */
export const pathOfUri = (uri: monaco.Uri): string =>
  uri.fsPath.replace(/^[a-z]:/, (drive) => drive.toUpperCase());

/** The document a model belongs to. */
export function documentOf(model: monaco.editor.ITextModel): DocumentState | undefined {
  for (const [id, text] of texts) if (text.model === model) return documentState(id);
  return undefined;
}

/** Told about every document that opens or is about to close. */
type Listener = (document: DocumentState, model: monaco.editor.ITextModel) => void;
const openListeners = new Set<Listener>();
const closeListeners = new Set<Listener>();
const saveListeners = new Set<Listener>();
const dirtyListeners = new Set<(document: DocumentState) => void>();

/** Where the text of shared files comes from, instead of the disk. */
export interface LiveSource {
  /** `undefined` if the file is not shared. Waits until it has arrived. */
  open: (path: string, waits: (from: string) => void) => Promise<LiveFile | undefined> | undefined;
}
export interface LiveFile {
  text: string;
  encoding: Encoding;
  readonly: boolean;
  /** Keeps the model and the shared text the same from now on. */
  bind: (model: monaco.editor.ITextModel) => void;
}
let liveSource: LiveSource | undefined;
export function setLiveSource(source: LiveSource | undefined) {
  liveSource = source;
}

const listenTo =
  <T>(listeners: Set<T>) =>
  (listener: T) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
export const onDidOpen = listenTo(openListeners);
export const onWillClose = listenTo(closeListeners);
export const onDidSave = listenTo(saveListeners);
/** A document that just got its first unsaved change. */
export const onDidBecomeDirty = listenTo(dirtyListeners);

function attach(id: string, input: DocumentInput, text: Text) {
  texts.set(id, text);
  const refresh = () => {
    const wasDirty = documentState(id)?.dirty;
    if (documentState(id)?.live) text.savedVersion = text.model.getAlternativeVersionId();
    const dirty = text.model.getAlternativeVersionId() !== text.savedVersion;
    patch(id, { dirty });
    const state = documentState(id);
    if (!state) return;
    if (dirty) scheduleBackup(id, text.model.getValueLength(), () => backupOf(id));
    else deleteBackup(id);
    if (dirty && !wasDirty) for (const listener of dirtyListeners) listener(state);
  };
  text.model.onDidChangeContent(refresh);
  text.model.onDidChangeLanguage(({ newLanguage }) => patch(id, { language: newLanguage }));
  patch(id, { status: "ready", language: text.model.getLanguageId() });
  refresh();
  const state = documentState(id);
  if (state) for (const listener of openListeners) listener(state, text.model);
  return input;
}

function backupOf(id: string) {
  const text = texts.get(id);
  const state = documentState(id);
  if (!text || !state?.dirty) return undefined;
  return {
    input: state.input,
    text: text.model.getValue(),
    encoding: state.encoding,
    language: state.language,
    mtime: text.mtime,
  };
}
export type Backup = NonNullable<ReturnType<typeof backupOf>>;

const blank = (id: string, input: DocumentInput): DocumentState => ({
  id,
  input,
  status: "loading",
  binary: false,
  dirty: false,
  conflict: false,
  missing: false,
  readonly: false,
  live: false,
  encoding: "utf8",
  language: "plaintext",
});

/** Loads a document, or gives the one that is already open. `undefined` if it cannot be shown. */
export function openDocument(
  input: DocumentInput,
  backup?: Backup,
  /** What an untitled file begins with. It is not work of the user, so it may be thrown away. */
  start?: { text: string; language: string | undefined },
): Promise<monaco.editor.ITextModel | undefined> {
  const id = editorId(input);
  const open = texts.get(id);
  if (open) return Promise.resolve(open.model);
  const pending = loading.get(id);
  if (pending) return pending;
  useDocuments.setState(({ all }) => ({ all: { ...all, [id]: blank(id, input) } }));
  const load = (
    input.type === "file" ? loadFile(id, input, backup) : loadUntitled(id, input, backup, start)
  )
    .catch((error: unknown) => {
      patch(id, { status: "failed", problem: messageOf(error) });
      return undefined;
    })
    .finally(() => loading.delete(id));
  loading.set(id, load);
  return load;
}

async function loadUntitled(
  id: string,
  input: DocumentInput,
  backup?: Backup,
  start?: { text: string; language: string | undefined },
) {
  const { text = "", language } = backup ?? start ?? {};
  const model = monaco.editor.createModel(text, language, uriOf(input));
  attach(id, input, {
    model,
    // An empty untitled file has nothing to lose, but a restored one does.
    savedVersion: backup ? -1 : model.getAlternativeVersionId(),
    mtime: 0,
  });
  return model;
}

/** More than fits into one text. */
const TOO_LARGE = 400_000_000;
/** What is not text is noticed at its start, without reading all of a large file. */
const START = 8000;
const LARGE_FILE = 20_000_000;
const LONG_LINE = 100_000;

/**
 * Whether colours, outline and language help would make typing slow. Such files open as plain
 * text, and the status bar can still give them a language.
 */
export function isTooMuch(text: string): boolean {
  if (text.length > LARGE_FILE) return true;
  for (let start = 0; start + LONG_LINE < text.length;) {
    const end = text.lastIndexOf("\n", start + LONG_LINE);
    if (end < start) return true;
    start = end + 1;
  }
  return false;
}

async function loadFile(
  id: string,
  input: Extract<DocumentInput, { type: "file" }>,
  backup?: Backup,
) {
  const shared = await liveSource?.open(input.path, (waitsFor) => patch(id, { waitsFor }));
  if (shared) return loadLive(id, input, shared, backup);
  let decoded: ReturnType<typeof decode>;
  let mtime = 0;
  let missing = false;
  let readonly = false;
  try {
    const stat = await host.stat(input.path);
    ({ mtime, readonly } = stat);
    const isText =
      stat.size <= TOO_LARGE &&
      (stat.size < 100 * START || decode(await host.readPart(input.path, 0, START)));
    decoded = isText ? decode(await host.read(input.path)) : undefined;
  } catch (error) {
    // Unsaved text comes back even if its file is gone.
    if (!backup) throw error;
    missing = true;
    decoded = { text: "", encoding: backup.encoding };
  }
  if (!decoded) {
    patch(id, { binary: true });
    throw new Error("This file is not text, or too large to be edited.");
  }
  // If closeDocument(id) ran while host.read() was awaiting, abort so we don't leak a Monaco model.
  if (!useDocuments.getState().all[id]) return undefined;
  const uri = uriOf(input);
  const language = isTooMuch(decoded.text) ? "plaintext" : undefined;
  const model = monaco.editor.createModel(decoded.text, language, uri);
  patch(id, { encoding: decoded.encoding, missing, readonly });
  const text = { model, savedVersion: missing ? -1 : model.getAlternativeVersionId(), mtime };
  if (backup) {
    replaceText(model, backup.text);
    patch(id, { encoding: backup.encoding, conflict: !missing && backup.mtime !== mtime });
  }
  attach(id, input, text);
  return model;
}

async function loadLive(
  id: string,
  input: Extract<DocumentInput, { type: "file" }>,
  shared: LiveFile,
  backup?: Backup,
) {
  const language = isTooMuch(shared.text) ? "plaintext" : undefined;
  const model = monaco.editor.createModel(shared.text, language, uriOf(input));
  model.setEOL(monaco.editor.EndOfLineSequence.LF);
  const { encoding, readonly } = shared;
  patch(id, { encoding, readonly, live: true, waitsFor: undefined });
  attach(id, input, { model, savedVersion: model.getAlternativeVersionId(), mtime: 0 });
  shared.bind(model);
  // Unsaved text from before it was live, or from a crash, is the user's last word.
  if (backup && !readonly) replaceText(model, backup.text);
  return model;
}

/** An open file is now shared, with the text that `bind` gives it. */
export function becameLive(id: string, shared: LiveFile) {
  const text = texts.get(id);
  if (!text) return;
  text.model.setEOL(monaco.editor.EndOfLineSequence.LF);
  const { encoding, readonly } = shared;
  patch(id, { encoding, readonly, live: true, conflict: false, missing: false, dirty: false });
  text.savedVersion = text.model.getAlternativeVersionId();
  deleteBackup(id);
  shared.bind(text.model);
}

/** An open file is no longer shared. Its text stays, and is unsaved if the disk has another. */
export async function noLongerLive(id: string, crlf: boolean) {
  const text = texts.get(id);
  const state = documentState(id);
  if (!text || !state?.live || state.input.type !== "file") return;
  if (crlf) text.model.setEOL(monaco.editor.EndOfLineSequence.CRLF);
  text.savedVersion = text.model.getAlternativeVersionId();
  patch(id, { live: false, dirty: false, readonly: false });
  const { path } = state.input;
  try {
    const decoded = decode(await host.read(path));
    text.mtime = (await host.stat(path)).mtime;
    if (decoded?.text === text.model.getValue()) return;
  } catch {
    patch(id, { missing: true });
  }
  text.savedVersion = -1;
  patch(id, { dirty: true });
  scheduleBackup(id, text.model.getValueLength(), () => backupOf(id));
}

/** A shared file was deleted by someone. What is open stays, so that nothing is lost. */
export function liveFileGone(id: string) {
  const text = texts.get(id);
  if (!text) return;
  text.savedVersion = -1;
  patch(id, { live: false, missing: true, dirty: true });
  scheduleBackup(id, text.model.getValueLength(), () => backupOf(id));
}

/** Changes a model to a text as one step that can be undone. */
export function replaceText(model: monaco.editor.ITextModel, text: string) {
  const eol = model.getEOL();
  const wanted = text.replaceAll(/\r\n|\r|\n/g, eol);
  const change = difference(model.getValue(), wanted);
  if (!change) return;
  const range = monaco.Range.fromPositions(
    model.getPositionAt(change.start),
    model.getPositionAt(change.end),
  );
  // A line break of two characters cannot be split.
  const exact = model.getValueInRange(range).length === change.end - change.start;
  model.pushStackElement();
  model.pushEditOperations(
    null,
    [exact ? { range, text: change.text } : { range: model.getFullModelRange(), text: wanted }],
    () => null,
  );
  model.pushStackElement();
}

/** Lets go of a document that no tab shows. Its unsaved text is gone after this. */
export function closeDocument(id: string) {
  const text = texts.get(id);
  const state = documentState(id);
  if (text && state) for (const listener of closeListeners) listener(state, text.model);
  texts.delete(id);
  deleteBackup(id);
  useDocuments.setState(({ all: { [id]: _closed, ...all } }) => ({ all }));
  text?.model.dispose();
}

/** The file changed since it was last read or written here. */
export class SaveConflict extends Error {}

/** Writes a document to its file. Typing meanwhile is kept and stays unsaved. */
export async function saveDocument(id: string, { force = false } = {}) {
  const text = texts.get(id);
  const state = documentState(id);
  if (!text || state?.input.type !== "file") return;
  const { path } = state.input;
  if (state.live) {
    for (const listener of saveListeners) listener(state, text.model);
    return;
  }
  if (!force && !state.missing) {
    const now = await host.stat(path).catch((error: unknown) => {
      if (isHostError(error) && error.code === "EntryNotFound") return undefined;
      throw error;
    });
    if (now && now.mtime !== text.mtime) {
      patch(id, { conflict: true });
      throw new SaveConflict(`${baseName(path)} was changed by another program.`);
    }
  }
  const version = text.model.getAlternativeVersionId();
  await host.write(path, encode(text.model.getValue(), state.encoding), {
    create: true,
    overwrite: true,
  });
  text.mtime = (await host.stat(path)).mtime;
  text.savedVersion = version;
  const dirty = text.model.getAlternativeVersionId() !== version;
  patch(id, { dirty, conflict: false, missing: false });
  if (!dirty) deleteBackup(id);
  const saved = documentState(id);
  if (saved) for (const listener of saveListeners) listener(saved, text.model);
}

/** Takes the text of the file, which can be undone. */
export async function revertDocument(id: string) {
  const text = texts.get(id);
  const state = documentState(id);
  if (!text || !state) return;
  if (state.input.type === "file") {
    const { path } = state.input;
    const { mtime } = await host.stat(path);
    const decoded = decode(await host.read(path));
    if (!decoded) throw new Error("The file is no longer text.");
    replaceText(text.model, decoded.text);
    text.mtime = mtime;
    patch(id, { encoding: decoded.encoding });
  }
  text.savedVersion = text.model.getAlternativeVersionId();
  patch(id, { dirty: false, conflict: false, missing: false });
  deleteBackup(id);
}

/** Checks a document's file after something happened to it on the disk. */
async function check(id: string) {
  const text = texts.get(id);
  const state = documentState(id);
  if (!text || state?.input.type !== "file" || state.live) return;
  const savedTime = text.mtime;
  const current = () => {
    const latest = documentState(id);
    if (texts.get(id) === text && text.mtime === savedTime && !latest?.live) return latest;
  };
  let mtime: number;
  try {
    ({ mtime } = await host.stat(state.input.path));
  } catch (error) {
    if (!isHostError(error) || error.code !== "EntryNotFound") throw error;
    if (!current()) return;
    // The text is kept here, and now this is the only copy.
    text.savedVersion = -1;
    patch(id, { missing: true, dirty: true, conflict: false });
    scheduleBackup(id, text.model.getValueLength(), () => backupOf(id));
    return;
  }
  if (!current() || (mtime === savedTime && !documentState(id)?.missing)) return;
  const decoded = decode(await host.read(state.input.path));
  // The user may type while the read is in flight. Decide using the current buffer.
  const latest = current();
  if (!latest) return;
  if (latest.dirty || latest.missing) {
    if (decoded?.text !== text.model.getValue()) {
      patch(id, { missing: false, conflict: true });
      return;
    }
  } else {
    if (!decoded) {
      patch(id, { conflict: true });
      return;
    }
    replaceText(text.model, decoded.text);
  }
  text.mtime = mtime;
  text.savedVersion = text.model.getAlternativeVersionId();
  patch(id, {
    dirty: false,
    conflict: false,
    missing: false,
    ...(decoded ? { encoding: decoded.encoding } : {}),
  });
  deleteBackup(id);
}

/** Call with files that changed on the disk. */
export async function filesChanged(paths: string[]) {
  const changed = new Set(paths.map(pathKey));
  await Promise.all(
    Object.values(useDocuments.getState().all).map(async (state) => {
      if (state.input.type !== "file") return;
      const { path } = state.input;
      const affected = changed.has(pathKey(path)) || paths.some((folder) => isInside(path, folder));
      // A file being written can be unreadable for a moment. Its next change checks it again.
      if (affected) await check(state.id).catch((error: unknown) => console.warn(error));
    }),
  );
}

export function setEncoding(id: string, encoding: Encoding) {
  const text = texts.get(id);
  const state = documentState(id);
  if (!text || !state || state.encoding === encoding) return;
  if (state.live) throw new Error("Shared text files are always UTF-8.");
  text.savedVersion = -1;
  patch(id, { encoding, dirty: true });
}

export const dirtyDocuments = () =>
  Object.values(useDocuments.getState().all).filter(({ dirty }) => dirty);

/**
 * Opens a file that was moved, with the text and unsaved state of the document it came from. The
 * old document stays until its tabs point at the new one. Undo does not reach back past a move,
 * because Monaco ties it to the file's name.
 */
export async function openMoved(from: string, to: string) {
  const text = texts.get(from);
  const state = documentState(from);
  if (!text || !state) return;
  const input: DocumentInput = { type: "file", path: to };
  const { encoding, language } = state;
  const unsaved = { input, text: text.model.getValue(), encoding, language, mtime: text.mtime };
  await openDocument(input, state.dirty ? unsaved : undefined);
}
