/**
 * Keeps the text of an open file and the shared text the same. The shared text is a Yjs document
 * that everyone has a copy of, so what two people type at once comes out the same everywhere.
 *
 * Undo takes back only what was typed here, whatever others typed meanwhile.
 */
import * as Y from "yjs";

import { replaceText } from "../documents/documents";
import { monaco } from "../editors/monaco";

/** The name of the text in the document, as in `live/text.rs`. */
const KEY = "content";
const HERE = "here";

type Model = monaco.editor.ITextModel;
type Editor = monaco.editor.ICodeEditor;

/** What Monaco's own undo is replaced with while a file is shared. */
interface Undoing {
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  pushStackElement: () => void;
}

/** Where someone is in a view: what is at its top, and how far that is scrolled out of it. */
interface View {
  editor: Editor;
  selections: { anchor: Y.RelativePosition; head: Y.RelativePosition }[];
  top: Y.RelativePosition | undefined;
  offset: number;
}

const editorsOf = (model: Model) =>
  monaco.editor.getEditors().filter((editor) => editor.getModel() === model);

export class Binding {
  readonly doc = new Y.Doc();
  readonly text: Y.Text;
  private readonly manager: Y.UndoManager;
  private model: Model | undefined;
  private listener: monaco.IDisposable | undefined;
  private applying = false;
  private views: View[] = [];
  /** Called after someone else changed the text. */
  onRemoteChange: (() => void) | undefined;

  constructor(
    readonly file: string,
    readonly version: string,
    state: Uint8Array,
    /** Sends what was typed here. */
    private readonly send: (update: Uint8Array) => void,
  ) {
    this.text = this.doc.getText(KEY);
    Y.applyUpdate(this.doc, state, "others");
    this.manager = new Y.UndoManager(this.text, {
      trackedOrigins: new Set([HERE]),
      captureTimeout: 400,
    });
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === HERE || origin === this.manager) this.send(update);
    });
    this.text.observe((event, transaction) => {
      if (transaction.origin !== HERE) this.show(event, transaction.origin === this.manager);
    });
  }

  /** Attaches the text to a model. What the model has more is taken as typed here, if I may type. */
  bind(model: Model, mayEdit: boolean) {
    this.unbind();
    if (mayEdit) this.changeTo(model.getValue(monaco.editor.EndOfLinePreference.LF));
    else replaceText(model, this.text.toString());
    this.model = model;
    this.listener = model.onDidChangeContent((event) => {
      if (this.applying) return;
      if (event.isEolChange) {
        // The ends of lines belong to the file, not to its text.
        model.setEOL(monaco.editor.EndOfLineSequence.LF);
        return;
      }
      this.doc.transact(() => {
        for (const change of event.changes.toSorted((a, b) => b.rangeOffset - a.rangeOffset)) {
          if (change.rangeLength > 0) this.text.delete(change.rangeOffset, change.rangeLength);
          if (change.text) this.text.insert(change.rangeOffset, change.text);
        }
      }, HERE);
    });
    const undoing = model as unknown as Undoing;
    const push = undoing.pushStackElement.bind(model);
    undoing.undo = () => {
      this.rememberViews();
      this.manager.undo();
    };
    undoing.redo = () => {
      this.rememberViews();
      this.manager.redo();
    };
    undoing.canUndo = () => this.manager.canUndo();
    undoing.canRedo = () => this.manager.canRedo();
    undoing.pushStackElement = () => {
      this.manager.stopCapturing();
      push();
    };
  }

  /** Gives a model the shared text, before it is attached. */
  adopt(model: Model) {
    replaceText(model, this.text.toString());
  }

  /** The model stays as it is. Undo keeps working on it, without anyone else. */
  unbind() {
    this.listener?.dispose();
    this.listener = undefined;
    this.model = undefined;
  }

  /** Nothing is sent or shown any more. */
  destroy() {
    this.unbind();
    this.manager.destroy();
    this.doc.destroy();
  }

  receive(update: Uint8Array) {
    // Not in a listener for changes: reading what changed starts another one in Yjs.
    this.rememberViews();
    Y.applyUpdate(this.doc, update, "others");
  }

  /** Makes the shared text what is given, with one change where they differ. */
  private changeTo(wanted: string) {
    const now = this.text.toString();
    if (now === wanted) return;
    let start = 0;
    const most = Math.min(now.length, wanted.length);
    while (start < most && now[start] === wanted[start]) start += 1;
    let end = 0;
    while (end < most - start && now[now.length - 1 - end] === wanted[wanted.length - 1 - end]) {
      end += 1;
    }
    this.doc.transact(() => {
      this.text.delete(start, now.length - end - start);
      this.text.insert(start, wanted.slice(start, wanted.length - end));
    }, HERE);
  }

  // Positions that move with the text.

  position(offset: number): Uint8Array {
    return Y.encodeRelativePosition(this.relative(offset));
  }

  private relative = (offset: number) =>
    Y.createRelativePositionFromTypeIndex(this.text, Math.min(offset, this.text.length));

  /** Where a position is now, or nothing if it does not belong to this text. */
  offsetOf(position: Uint8Array): number | undefined {
    try {
      return this.indexOf(Y.decodeRelativePosition(position));
    } catch {
      // It came from someone else, and may be anything.
      return undefined;
    }
  }

  private indexOf(position: Y.RelativePosition): number | undefined {
    const found = Y.createAbsolutePositionFromRelativePosition(position, this.doc);
    return found?.type === this.text ? found.index : undefined;
  }

  // Showing changes by others.

  private rememberViews() {
    const { model } = this;
    if (!model) return;
    this.views = editorsOf(model).map((editor) => {
      const top = editor.getVisibleRanges()[0]?.startLineNumber;
      const start = top === undefined ? undefined : { lineNumber: top, column: 1 };
      const at = (line: number, column: number) =>
        this.relative(model.getOffsetAt({ lineNumber: line, column }));
      return {
        editor,
        selections: (editor.getSelections() ?? []).map((one) => ({
          anchor: at(one.selectionStartLineNumber, one.selectionStartColumn),
          head: at(one.positionLineNumber, one.positionColumn),
        })),
        top: start && this.relative(model.getOffsetAt(start)),
        offset: top === undefined ? 0 : editor.getScrollTop() - editor.getTopForLineNumber(top),
      };
    });
  }

  private show(event: Y.YTextEvent, isUndo: boolean) {
    const { model } = this;
    if (!model) return;
    /** In the text as it was before all of them. */
    let offset = 0;
    /** In the text as it is afterwards. */
    let after = 0;
    let last = 0;
    const edits: { start: number; end: number; text: string }[] = [];
    const editAt = () => {
      const open = edits.at(-1);
      if (open?.end === offset) return open;
      const next = { start: offset, end: offset, text: "" };
      edits.push(next);
      return next;
    };
    for (const part of event.delta) {
      if (part.retain !== undefined) {
        offset += part.retain;
        after += part.retain;
      } else if (part.delete !== undefined) {
        editAt().end += part.delete;
        offset += part.delete;
        last = after;
      } else if (typeof part.insert === "string") {
        editAt().text += part.insert;
        after += part.insert.length;
        last = after;
      }
    }
    if (edits.length === 0) return;
    this.applying = true;
    try {
      model.applyEdits(
        edits.map(({ start, end, text }) => ({
          range: monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end)),
          text,
        })),
      );
    } finally {
      this.applying = false;
    }
    this.keepViews(isUndo ? last : undefined);
    if (!isUndo) this.onRemoteChange?.();
  }

  /** Others never move what I look at, or my cursor. My own undo does. */
  private keepViews(cursor: number | undefined) {
    const { model } = this;
    if (!model) return;
    for (const { editor, selections, top, offset } of this.views) {
      if (editor.getModel() !== model) continue;
      if (cursor !== undefined && editor.hasTextFocus()) {
        const position = model.getPositionAt(cursor);
        editor.setPosition(position);
        editor.revealPositionInCenterIfOutsideViewport(position);
        continue;
      }
      const wanted = selections.flatMap(({ anchor, head }) => {
        const [from, to] = [this.indexOf(anchor), this.indexOf(head)];
        if (from === undefined || to === undefined) return [];
        const [start, end] = [model.getPositionAt(from), model.getPositionAt(to)];
        return [monaco.Selection.fromPositions(start, end)];
      });
      const now = editor.getSelections() ?? [];
      const isSame =
        now.length === wanted.length &&
        now.every((one, index) => one.equalsSelection(wanted[index]!));
      if (!isSame && wanted.length > 0) editor.setSelections(wanted, "live");
      const index = top && this.indexOf(top);
      if (index === undefined) continue;
      const line = model.getPositionAt(index).lineNumber;
      const scroll = editor.getTopForLineNumber(line) + offset;
      if (Math.abs(editor.getScrollTop() - scroll) >= 1) {
        editor.setScrollTop(scroll, monaco.editor.ScrollType.Immediate);
      }
    }
  }
}
