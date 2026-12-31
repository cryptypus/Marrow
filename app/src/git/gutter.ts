/** Marks lines beside the text that differ from what is staged. */
import { documentOf } from "../documents/documents";
import { activeCodeEditor, useActiveEditor } from "../editors/active";
import { diffLines, type LineChange } from "../editors/internals";
import { monaco } from "../editors/monaco";
import { useEditors } from "../stores/editors";
import { relativeTo } from "../utils/paths";
import { textInGit } from "./actions";
import { useGit } from "./store";

type CodeEditor = monaco.editor.IStandaloneCodeEditor;

const DELAY_MS = 250;
const { OverviewRulerLane, MinimapPosition } = monaco.editor;

interface Marks {
  changes: LineChange[];
  refresh: () => void;
}
const marks = new WeakMap<CodeEditor, Marks>();

function look(change: LineChange): monaco.editor.IModelDeltaDecoration {
  const [from, to] = change.modified;
  const removed = to < from;
  const added = change.original[1] < change.original[0];
  const kind = removed ? "removed" : added ? "added" : "modified";
  const color = getComputedStyle(document.documentElement)
    .getPropertyValue(kind === "removed" ? "--critical" : `--${kind}`)
    .trim();
  const line = Math.max(1, from);
  return {
    range: new monaco.Range(line, 1, removed ? line : to, 1),
    options: {
      isWholeLine: true,
      linesDecorationsClassName: `git-mark git-${kind}${removed && from === 0 ? " git-top" : ""}`,
      overviewRuler: { color, position: OverviewRulerLane.Left },
      minimap: { color, position: MinimapPosition.Gutter },
    },
  };
}

/** Follows one editor for as long as it lives. */
export function markChanges(editor: CodeEditor) {
  const decorations = editor.createDecorationsCollection();
  const own: Marks = { changes: [], refresh: () => undefined };
  marks.set(editor, own);
  let staged: { path: string; revision: number; text: string } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;

  const clear = () => {
    own.changes = [];
    decorations.clear();
  };
  const update = async () => {
    const turn = (latest += 1);
    const model = editor.getModel();
    const { status, top, revision } = useGit.getState();
    const document = model && documentOf(model);
    if (!model || !top || !status || document?.input.type !== "file") return clear();
    const { path } = document.input;
    const relative = relativeTo(path, top);
    const change = status.changes.find((one) => one.path === relative);
    // Nothing to compare a new file with.
    if (relative === path || change?.kind === "untracked" || change?.kind === "conflict") {
      return clear();
    }
    if (staged?.path !== path || staged.revision !== revision) {
      staged = { path, revision, text: await textInGit(relative, "staged") };
    }
    const changes = await diffLines(staged.text, model);
    if (turn !== latest || model.isDisposed() || editor.getModel() !== model) return;
    own.changes = changes;
    decorations.set(changes.map(look));
  };
  own.refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void update().catch(clear), DELAY_MS);
  };
  editor.onDidChangeModel(() => {
    clear();
    own.refresh();
  });
  editor.onDidChangeModelContent(own.refresh);
  const stop = useGit.subscribe((state, before) => {
    // Without a repository, or with source control off, `top` goes away.
    if (state.revision !== before.revision || state.top !== before.top) own.refresh();
  });
  editor.onMouseDown(({ target, event }) => {
    if (!event.leftButton) return;
    const { MouseTargetType } = monaco.editor;
    const isMark =
      target.type === MouseTargetType.GUTTER_LINE_DECORATIONS &&
      target.element?.classList.contains("git-mark") === true;
    const model = editor.getModel();
    const input = model ? documentOf(model)?.input : undefined;
    if (isMark && input?.type === "file") {
      useEditors.getState().open({ type: "diff", path: input.path, staged: false });
    }
  });
  editor.onDidDispose(() => {
    clearTimeout(timer);
    stop();
  });
}

/** The change that a line belongs to. */
export function changeAt(editor: CodeEditor, line: number): LineChange | undefined {
  return marks
    .get(editor)
    ?.changes.find(({ modified: [from, to] }) =>
      to < from ? Math.max(1, from) === line : from <= line && line <= to,
    );
}

const linesOf = (text: string, [from, to]: [number, number]) =>
  to < from ? [] : text.split(/\r?\n/).slice(from - 1, to);

/** What was there before a change, as it is staged. */
export async function textBefore(path: string, change: LineChange): Promise<string> {
  const { top } = useGit.getState();
  if (!top) return "";
  return linesOf(await textInGit(relativeTo(path, top), "staged"), change.original).join("\n");
}

/** Puts back what is staged, for one change. It can be undone like any edit. */
export async function takeBackChange(path: string, line: number) {
  const editor = activeCodeEditor();
  const model = editor?.getModel();
  const change = editor && changeAt(editor, line);
  if (!editor || !model || !change) return;
  const version = model.getVersionId();
  const before = await textBefore(path, change);
  // Somebody typed while Git was asked, so the lines may be others now.
  if (model.isDisposed() || model.getVersionId() !== version) return;
  const [from, to] = change.modified;
  const isRemoved = to < from;
  const isAdded = change.original[1] < change.original[0];
  const end = model.getEOL();
  const text = before.replaceAll("\n", end);
  const last = model.getLineCount();
  let range: monaco.Range;
  let words = text;
  if (isRemoved) {
    range = new monaco.Range(from + 1, 1, from + 1, 1);
    words = `${text}${end}`;
    if (from >= last) {
      const column = model.getLineMaxColumn(last);
      range = new monaco.Range(last, column, last, column);
      words = `${end}${text}`;
    }
  } else if (!isAdded) range = new monaco.Range(from, 1, to, model.getLineMaxColumn(to));
  else if (to < last) range = new monaco.Range(from, 1, to + 1, 1);
  else if (from > 1) {
    range = new monaco.Range(
      from - 1,
      model.getLineMaxColumn(from - 1),
      to,
      model.getLineMaxColumn(to),
    );
  } else range = model.getFullModelRange();
  editor.pushUndoStop();
  editor.executeEdits("git", [{ range, text: words }]);
  editor.pushUndoStop();
}

/** Moves the cursor to the next or previous change in the file. */
export function goToChange(step: 1 | -1) {
  const editor = activeCodeEditor();
  const changes = editor && marks.get(editor)?.changes;
  const line = useActiveEditor.getState().cursor?.line;
  if (!editor || !changes?.length || line === undefined) return;
  const starts = changes.map(({ modified }) => Math.max(1, modified[0]));
  const next =
    step === 1
      ? (starts.find((start) => start > line) ?? starts[0])
      : (starts.findLast((start) => start < line) ?? starts.at(-1));
  if (next === undefined) return;
  editor.setPosition({ lineNumber: next, column: 1 });
  editor.revealLineInCenterIfOutsideViewport(next);
}
