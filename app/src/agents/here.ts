/** What an AI action is about when it comes from a shortcut or the palette, so without a click. */
import { atCursor } from "../editors/EditorMenu";
import { useGit } from "../git/store";
import { projectRoot } from "../stores/project";
import { useTree } from "../stores/tree";
import { lastFailure } from "../terminals/failures";
import { terminalOf, terminalText, useTerminals } from "../terminals/terminals";
import { samePath } from "../utils/paths";
import type { Clicked } from "./actionList";

type Part = "editor" | "explorer" | "terminal";

let part: Part = "editor";
/** Fields and lists over the window are not what an action is about. */
export function watchFocus() {
  document.addEventListener("focusin", ({ target }) => {
    if (!(target instanceof Element) || target.closest('[role="dialog"], [role="menu"]')) return;
    if (target.closest('[data-view="explorer"]')) part = "explorer";
    else if (target.closest("[data-terminal]")) part = "terminal";
    else if (target.closest(".monaco-editor")) part = "editor";
  });
}

function inTerminal(): Clicked | undefined {
  const { pane } = useTerminals.getState();
  if (pane === undefined) return undefined;
  const selected = terminalOf(pane)?.xterm.getSelection() ?? "";
  const error = lastFailure(selected || terminalText(pane, 60));
  return {
    place: "terminal",
    at: { terminal: pane, selected, ...(error === undefined ? {} : { error }) },
  };
}

function inExplorer(): Clicked | undefined {
  const { selected, folders } = useTree.getState();
  const [first] = selected;
  if (first === undefined) return undefined;
  if (selected.length > 1) return { place: "explorer.many", at: { paths: selected } };
  const isFolder = Object.values(folders)
    .flat()
    .some((entry) => entry.isFolder && samePath(entry.path, first));
  return { place: isFolder ? "explorer.folder" : "explorer.file", at: { paths: [first] } };
}

/** The likeliest first: what has the focus, the text, what changed, and the project. */
export function thingsHere(): Clicked[] {
  const text = atCursor();
  const changes = useGit.getState().status?.changes ?? [];
  const root = projectRoot();
  const editor: Clicked[] = text ? [{ place: "editor", at: text }] : [];
  const terminal = inTerminal();
  const chosen = inExplorer();
  return [
    ...(part === "terminal" && terminal ? [terminal] : []),
    ...(part === "explorer" && chosen ? [chosen] : []),
    ...editor,
    ...(changes.length > 0 ? [{ place: "git.change", at: { changes } } satisfies Clicked] : []),
    ...(terminal ? [terminal] : []),
    ...(root === null
      ? []
      : [{ place: "explorer.empty", at: { paths: [root] } } satisfies Clicked]),
  ];
}
