import type { MouseEvent, ReactNode } from "react";

import { Menu, type MenuEntry } from "../components/Menu";
import { documentOf } from "../documents/documents";
import { changeAt } from "../git/gutter";
import type { Places } from "../menus/places";
import { menuFor } from "../menus/registry";
import { useProblems } from "../panels/markers";
import { projectRoot } from "../stores/project";
import { samePath } from "../utils/paths";
import { activeCodeEditor, type CodeEditor } from "./active";
import { hasProvider } from "./internals";
import { monaco } from "./monaco";

const PROVIDERS = [
  "definitionProvider",
  "typeDefinitionProvider",
  "implementationProvider",
  "referenceProvider",
  "renameProvider",
  "codeActionProvider",
  "documentFormattingEditProvider",
  "documentRangeFormattingEditProvider",
] as const;

/** The worst problem at a place in a file. */
function problemAt(path: string | undefined, line: number, column: number) {
  const known = useProblems.getState().files.find((file) => path && samePath(file.path, path));
  const [worst] = (known?.markers ?? [])
    .filter((marker) =>
      new monaco.Range(
        marker.startLineNumber,
        marker.startColumn,
        marker.endLineNumber,
        marker.endColumn,
      ).containsPosition({ lineNumber: line, column }),
    )
    .toSorted((a, b) => b.severity - a.severity);
  return path && worst
    ? {
        path,
        line: worst.startLineNumber,
        message: worst.message,
        isError: worst.severity === monaco.MarkerSeverity.Error,
      }
    : undefined;
}

/** Numbers and marks are no names. */
function nameAt(model: monaco.editor.ITextModel, at: monaco.Position) {
  const word = model.getWordAtPosition(at)?.word;
  return word !== undefined && /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(word) ? word : undefined;
}

/** What an action is about if nothing was clicked: the text at the cursor. */
export function atCursor(): Places["editor"] | undefined {
  const editor = activeCodeEditor();
  const model = editor?.getModel();
  const input = model ? documentOf(model)?.input : undefined;
  return editor && inText(editor, input?.type === "file" ? input.path : undefined);
}

function inText(editor: CodeEditor, path: string | undefined): Places["editor"] | undefined {
  const model = editor.getModel();
  const selection = editor.getSelection();
  if (!model || !selection) return undefined;
  const { lineNumber, column } = selection.getPosition();
  return {
    path,
    line: lineNumber,
    hasSelection: !selection.isEmpty(),
    word: nameAt(model, selection.getPosition()),
    isReadOnly: editor.getRawOptions().readOnly === true,
    problem: problemAt(path, lineNumber, column),
    knows: new Set(PROVIDERS.filter((name) => hasProvider(model, name))),
  };
}

/** What was clicked: the text, a line's number, or the mark of a change beside it. */
function entries(target: Element, event: MouseEvent): MenuEntry[] {
  if (target.closest("input, textarea:not(.inputarea), .ai-edit")) return [];
  const editor = activeCodeEditor();
  const model = editor?.getModel();
  if (!editor || !model) return [];
  const input = documentOf(model)?.input;
  const path = input?.type === "file" ? input.path : undefined;
  // The menu key has no place of its own, so it means the cursor.
  const place = event.detail === 0 && event.button !== 2 ? null : spotOf(editor, event);
  if (place?.isBeside) {
    const change = path === undefined ? undefined : changeAt(editor, place.line);
    if (place.isMark && change && path !== undefined && projectRoot() !== null) {
      return menuFor("editor.change", { path, line: place.line });
    }
    return menuFor("editor.lines", { path, line: place.line });
  }
  const at = inText(editor, path);
  return at ? menuFor("editor", at) : [];
}

function spotOf(editor: CodeEditor, event: MouseEvent) {
  const target = editor.getTargetAtClientPoint(event.clientX, event.clientY);
  const line = target?.position?.lineNumber;
  if (!target || line === undefined) return null;
  const { MouseTargetType } = monaco.editor;
  const isBeside = [
    MouseTargetType.GUTTER_GLYPH_MARGIN,
    MouseTargetType.GUTTER_LINE_NUMBERS,
    MouseTargetType.GUTTER_LINE_DECORATIONS,
  ].includes(target.type);
  return {
    line,
    isBeside,
    isMark: target.element?.classList.contains("git-mark") === true,
  };
}

/** The context menu of code. Clicking outside of the selection moves the cursor there first. */
export function EditorMenu({ children }: { children: ReactNode }) {
  return (
    <Menu entries={entries} offersCopy={false}>
      {children}
    </Menu>
  );
}
