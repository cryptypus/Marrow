/** The code editor that commands act on: the one with the focus, or the last that had it. */
import { create } from "zustand";

import type { monaco } from "./monaco";

export type CodeEditor = monaco.editor.IStandaloneCodeEditor;

export interface CursorState {
  line: number;
  column: number;
  /** Characters selected, in all selections. */
  selected: number;
  cursors: number;
}

interface ActiveState {
  editor: CodeEditor | undefined;
  cursor: CursorState | undefined;
}

export const useActiveEditor = create<ActiveState>()(() => ({
  editor: undefined,
  cursor: undefined,
}));

export const activeCodeEditor = () => useActiveEditor.getState().editor;

/** By group, so that the editor of the active tab can be found. */
const byGroup = new Map<string, CodeEditor>();
export const editorOfGroup = (group: string) => byGroup.get(group);

export function registerEditor(group: string, editor: CodeEditor) {
  byGroup.set(group, editor);
  return () => {
    if (byGroup.get(group) === editor) byGroup.delete(group);
    if (activeCodeEditor() === editor) setActiveEditor(undefined);
  };
}

export function setActiveEditor(editor: CodeEditor | undefined) {
  if (activeCodeEditor() !== editor) useActiveEditor.setState({ editor });
  updateCursor();
}

export function updateCursor() {
  const editor = activeCodeEditor();
  const position = editor?.getPosition();
  const model = editor?.getModel();
  if (!editor || !position || !model) {
    useActiveEditor.setState({ cursor: undefined });
    return;
  }
  const selections = editor.getSelections() ?? [];
  const selected = selections.reduce((sum, one) => sum + model.getValueLengthInRange(one), 0);
  useActiveEditor.setState({
    cursor: {
      line: position.lineNumber,
      column: position.column,
      selected,
      cursors: selections.length,
    },
  });
}
