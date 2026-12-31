/** What can go along with a message: the open file, the selection, problems, terminal output. */
import { documentOf } from "../documents/documents";
import { activeCodeEditor } from "../editors/active";
import type { SentAlong } from "../host/agents";
import { useProblems } from "../panels/markers";
import { projectRoot } from "../stores/project";
import { terminalText, useTerminals } from "../terminals/terminals";
import { relativeTo, samePath } from "../utils/paths";

/** Longer files are read by the model itself, in parts. */
export const LONGEST = 60_000;
const TERMINAL_LINES = 120;

export type ContextKind = "file" | "selection" | "problems" | "terminal";

const nameOf = (path: string) => relativeTo(path, projectRoot()).replaceAll("\\", "/");

function shownFile() {
  const editor = activeCodeEditor();
  const model = editor?.getModel();
  const input = model ? documentOf(model)?.input : undefined;
  if (!editor || !model || input?.type !== "file") return undefined;
  return { editor, model, path: input.path, name: nameOf(input.path) };
}

export function currentContext(kind: ContextKind): SentAlong | undefined {
  switch (kind) {
    case "file": {
      const file = shownFile();
      if (!file) return undefined;
      const text = file.model.getValue();
      const isCut = text.length > LONGEST;
      return {
        label: file.name,
        path: file.name,
        text: isCut ? `${text.slice(0, LONGEST)}\n[cut, the file is longer]` : text,
      };
    }
    case "selection": {
      const file = shownFile();
      const range = file?.editor.getSelection();
      if (!file || !range || range.isEmpty()) return undefined;
      const { startLineNumber: from, endLineNumber: to } = range;
      return {
        label: from === to ? `${file.name}:${from}` : `${file.name}:${from}-${to}`,
        path: file.name,
        text: file.model.getValueInRange(range).slice(0, LONGEST),
      };
    }
    case "problems": {
      const file = shownFile();
      const known = useProblems
        .getState()
        .files.find(({ path }) => file && samePath(path, file.path));
      if (!file || !known || known.markers.length === 0) return undefined;
      const lines = known.markers.map(
        ({ startLineNumber, message }) => `${file.name}:${startLineNumber}: ${message}`,
      );
      return {
        label: lines.length === 1 ? "1 problem" : `${lines.length} problems`,
        path: file.name,
        text: lines.join("\n"),
      };
    }
    case "terminal": {
      const { pane, all } = useTerminals.getState();
      const info = pane === undefined ? undefined : all[pane];
      const text = pane === undefined ? "" : terminalText(pane, TERMINAL_LINES).trim();
      if (!info || text === "") return undefined;
      return { label: `Terminal ${info.name}`, path: null, text };
    }
  }
}
