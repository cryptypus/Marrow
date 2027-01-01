/**
 * The few parts of Monaco that Marrow needs and Monaco does not publish. They can change with any
 * version, so Monaco's version is pinned and everything that depends on them is in this file.
 */
// @ts-expect-error -- not published, so there are no types
import { KeyCodeUtils } from "monaco-editor/base/common/keyCodes";
// @ts-expect-error -- the same
import { CancellationToken } from "monaco-editor/base/common/cancellation";
// @ts-expect-error -- the same
import purify from "monaco-editor/base/browser/dompurify/dompurify";
// @ts-expect-error -- the same
import { parse } from "monaco-editor/base/common/marked/marked";
// @ts-expect-error -- the same
import { IEditorWorkerService } from "monaco-editor/editor/common/services/editorWorker";
// @ts-expect-error -- the same
import { IModelService } from "monaco-editor/editor/common/services/model";
// @ts-expect-error -- the same
import { ILanguageFeaturesService } from "monaco-editor/editor/common/services/languageFeatures";
// @ts-expect-error -- the same
import { OutlineModel } from "monaco-editor/editor/contrib/documentSymbols/browser/outlineModel";
// @ts-expect-error -- the same
import { rename } from "monaco-editor/editor/contrib/rename/browser/rename";
// @ts-expect-error -- the same
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
// @ts-expect-error -- the same
import { KeybindingsRegistry } from "monaco-editor/platform/keybinding/common/keybindingsRegistry";
// @ts-expect-error -- the same
import { IMarkerService } from "monaco-editor/platform/markers/common/markers";

import type { monaco } from "./monaco";

interface Chord {
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  keyCode: number;
}

/** Monaco's own shortcuts, as `[command, keys]`. */
export function editorKeybindings(): [string, string][] {
  const items = KeybindingsRegistry.getDefaultKeybindings() as {
    keybinding: { chords: Chord[] } | null;
    command: string | null;
  }[];
  return items.flatMap(({ keybinding, command }) => {
    if (!keybinding || !command) return [];
    const presses = keybinding.chords.map((chord) => {
      const key = String(KeyCodeUtils.toUserSettingsUS(chord.keyCode)).toLowerCase();
      const held = [
        chord.ctrlKey && "ctrl",
        chord.shiftKey && "shift",
        chord.altKey && "alt",
        chord.metaKey && "cmd",
      ].filter((name) => name !== false);
      return [...held, key].join("+");
    });
    return [[command, presses.join(" ")] satisfies [string, string]];
  });
}

/** Turns Markdown into elements without anything that could run, load or cover something. */
export function renderMarkdown(text: string): DocumentFragment {
  const content = purify.sanitize(parse(text, { gfm: true }), {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "button", "select", "textarea", "video", "audio", "source"],
    FORBID_ATTR: ["style", "id", "srcset", "background", "name"],
  }) as DocumentFragment;
  // The app's own classes would give a file the looks of a button or cover the window.
  for (const element of content.querySelectorAll<HTMLElement>("[class]")) {
    const language = /(?:^|\s)language-(\S+)/.exec(element.className)?.[1];
    if (language) element.dataset["language"] = language;
    element.removeAttribute("class");
  }
  return content;
}

/** Shows problems for a file, whether or not it is open. */
export function setMarkers(owner: string, uri: monaco.Uri, markers: monaco.editor.IMarkerData[]) {
  StandaloneServices.get(IMarkerService).changeOne(owner, uri, markers);
}

export interface Symbol {
  name: string;
  detail: string;
  kind: monaco.languages.SymbolKind;
  range: monaco.IRange;
  selectionRange: monaco.IRange;
  children?: Symbol[];
}

type Provider =
  | "definitionProvider"
  | "typeDefinitionProvider"
  | "implementationProvider"
  | "referenceProvider"
  | "renameProvider"
  | "codeActionProvider"
  | "documentFormattingEditProvider"
  | "documentRangeFormattingEditProvider";

/** Whether anything, such as a language server, can do this for a file. */
export function hasProvider(model: monaco.editor.ITextModel, name: Provider): boolean {
  return StandaloneServices.get(ILanguageFeaturesService)[name].has(model) === true;
}

/** The outline of a file, from whatever knows its language. */
export async function symbolsOf(model: monaco.editor.ITextModel): Promise<Symbol[]> {
  const registry = StandaloneServices.get(ILanguageFeaturesService).documentSymbolProvider;
  if (!registry.has(model)) return [];
  const outline = await OutlineModel.create(registry, model, CancellationToken.None);
  return outline.getTopLevelSymbols() as Symbol[];
}

/** New texts for every place a name is used. Language servers put them in place themselves. */
export async function renameEdits(
  model: monaco.editor.ITextModel,
  position: monaco.IPosition,
  name: string,
): Promise<monaco.languages.IWorkspaceTextEdit[]> {
  const registry = StandaloneServices.get(ILanguageFeaturesService).renameProvider;
  const { edits, rejectReason } = await rename(registry, model, position, name);
  if (rejectReason) throw new Error(rejectReason);
  return edits.filter((edit: object) => "textEdit" in edit);
}

/** Lines `[first, last]` on each side. `last` is before `first` where nothing is there. */
export interface LineChange {
  original: [number, number];
  modified: [number, number];
}

let count = 0;

/** Compares a text with a model in Monaco's worker, so that typing does not wait. */
export async function diffLines(
  text: string,
  model: monaco.editor.ITextModel,
): Promise<LineChange[]> {
  const models = StandaloneServices.get(IModelService);
  count += 1;
  const uri = model.uri.with({ scheme: "git", query: `gutter-${count}` });
  const original = models.createModel(text, null, uri) as monaco.editor.ITextModel;
  // The two have to end their lines the same way to be compared.
  original.setEOL(model.getEOL() === "\n" ? 0 : 1);
  try {
    const worker = StandaloneServices.get(IEditorWorkerService);
    const options = {
      ignoreTrimWhitespace: false,
      maxComputationTimeMs: 1_000,
      computeMoves: false,
    };
    const result = await worker.computeDiff(uri, model.uri, options, "legacy");
    interface Range {
      startLineNumber: number;
      endLineNumberExclusive: number;
    }
    const lines = ({ startLineNumber, endLineNumberExclusive }: Range): [number, number] =>
      startLineNumber === endLineNumberExclusive
        ? [startLineNumber - 1, startLineNumber - 2]
        : [startLineNumber, endLineNumberExclusive - 1];
    const changes = (result?.changes ?? []) as { original: Range; modified: Range }[];
    return changes.map((change) => ({
      original: lines(change.original),
      modified: lines(change.modified),
    }));
  } finally {
    original.dispose();
  }
}

export interface ModelUndoHandlers {
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  pushStackElement: (original: () => void) => void;
}

/**
 * Replaces Monaco's unpublished model undo/redo methods while a file is shared, and returns a
 * disposer that restores the original methods when leaving the live session.
 */
export function patchModelUndo(
  model: monaco.editor.ITextModel,
  handlers: ModelUndoHandlers,
): () => void {
  const target = model as unknown as Record<string, unknown>;
  const keys = ["undo", "redo", "canUndo", "canRedo", "pushStackElement"] as const;
  const saved = keys.map((key) => ({
    key,
    own: Object.prototype.hasOwnProperty.call(target, key),
    descriptor: Object.getOwnPropertyDescriptor(target, key),
  }));
  const originalPush = (target["pushStackElement"] as () => void).bind(model);
  target["undo"] = handlers.undo;
  target["redo"] = handlers.redo;
  target["canUndo"] = handlers.canUndo;
  target["canRedo"] = handlers.canRedo;
  target["pushStackElement"] = () => handlers.pushStackElement(originalPush);
  return () => {
    for (const { key, own, descriptor } of saved) {
      if (own && descriptor) Object.defineProperty(target, key, descriptor);
      else delete target[key];
    }
  };
}
