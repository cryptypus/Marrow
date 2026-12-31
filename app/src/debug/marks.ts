/** Breakpoints beside the text, and the line where the program is paused. */
import { documentOf } from "../documents/documents";
import { type CodeEditor } from "../editors/active";
import { monaco } from "../editors/monaco";
import { samePath } from "../utils/paths";
import { type Breakpoint, inFile, moved, type Taken } from "./breakpoints";
import { currentSession, keepMoved, toggleBreakpoint, useDebug } from "./store";

type Decoration = monaco.editor.IModelDeltaDecoration;
const { TrackedRangeStickiness, MouseTargetType } = monaco.editor;

/** What became of one in the session that is shown. */
export const takenOf = ({ id }: Breakpoint): Taken | undefined => currentSession()?.taken.get(id);

export const describe = ({ condition, hits, log, isOn }: Breakpoint, taken?: Taken) =>
  [
    log === undefined ? (isOn ? "Breakpoint" : "Breakpoint, off") : `Logs “${log}”`,
    ...(condition === undefined ? [] : [`if ${condition}`]),
    ...(hits === undefined ? [] : [`after ${hits} times`]),
    ...(taken && !taken.isVerified ? [taken.why ?? "The debugger did not take it"] : []),
  ].join(", ");

export function lookOf(one: Breakpoint, taken?: Taken) {
  const kind = one.log === undefined ? (one.condition || one.hits ? "asks" : "stops") : "logs";
  const state = !one.isOn
    ? " breakpoint-off"
    : taken?.isVerified === false
      ? " breakpoint-not"
      : "";
  return `breakpoint breakpoint-${kind}${state}`;
}

function look(one: Breakpoint): Decoration {
  const taken = takenOf(one);
  return {
    range: new monaco.Range(one.line, 1, one.line, 1),
    options: {
      stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      glyphMarginClassName: lookOf(one, taken),
      glyphMarginHoverMessage: { value: describe(one, taken) },
    },
  };
}

export function attachDebugLayer(editor: CodeEditor): () => void {
  const points = editor.createDecorationsCollection();
  const line = editor.createDecorationsCollection();
  const hint = editor.createDecorationsCollection();
  let shown: Breakpoint[] = [];

  const pathOf = () => {
    const model = editor.getModel();
    const input = model ? documentOf(model)?.input : undefined;
    return input?.type === "file" ? input.path : undefined;
  };
  const draw = () => {
    const path = pathOf();
    const count = editor.getModel()?.getLineCount() ?? 0;
    shown = path === undefined ? [] : inFile(useDebug.getState().breakpoints, path);
    shown = shown.filter((one) => one.line <= count);
    points.set(shown.map(look));
    const session = currentSession();
    const { frame } = session ?? {};
    const isHere =
      path !== undefined && frame?.source?.path !== undefined && samePath(frame.source.path, path);
    if (!isHere || !frame || frame.line < 1 || frame.line > count) line.clear();
    else {
      // The top is where it goes on. Further down it waits for something to come back.
      const isTop = session?.frames[0] === frame;
      const place = new monaco.Range(frame.line, 1, frame.line, 1);
      line.set([
        {
          range: place,
          options: {
            isWholeLine: true,
            className: isTop ? "paused-line" : "paused-caller",
            glyphMarginClassName: isTop ? "paused-arrow" : "paused-arrow paused-arrow-caller",
          },
        },
      ]);
    }
  };

  const changes = editor.onDidChangeModelContent(() => {
    if (shown.length === 0) return;
    const path = pathOf();
    if (path === undefined) return;
    const lines = new Map<number, number>();
    points.getRanges().forEach((range, index) => {
      const one = shown[index];
      if (one) lines.set(one.id, range.startLineNumber);
    });
    keepMoved(moved(useDebug.getState().breakpoints, path, lines));
  });
  const models = editor.onDidChangeModel(draw);
  const clicks = editor.onMouseDown(({ target, event }) => {
    const path = pathOf();
    if (!event.leftButton || target.type !== MouseTargetType.GUTTER_GLYPH_MARGIN) return;
    if (path !== undefined) toggleBreakpoint(path, target.position.lineNumber);
  });
  const moves = editor.onMouseMove(({ target }) => {
    const isBeside = target.type === MouseTargetType.GUTTER_GLYPH_MARGIN;
    const at = isBeside && pathOf() !== undefined ? target.position.lineNumber : undefined;
    if (at === undefined || shown.some((one) => one.line === at)) return hint.clear();
    hint.set([
      {
        range: new monaco.Range(at, 1, at, 1),
        options: { glyphMarginClassName: "breakpoint breakpoint-hint" },
      },
    ]);
  });
  const leaves = editor.onMouseLeave(() => hint.clear());
  const stop = useDebug.subscribe((now, before) => {
    if (
      now.breakpoints !== before.breakpoints ||
      now.revision !== before.revision ||
      now.current !== before.current
    ) {
      draw();
    }
  });
  draw();
  return () => {
    stop();
    for (const one of [changes, models, clicks, moves, leaves]) one.dispose();
  };
}

/** The whole name before and at a place, such as `list.length`, but not what comes after it. */
export function expressionAt(line: string, column: number): string | undefined {
  const names = line.matchAll(
    /[\p{L}_$][\p{L}\p{N}_$]*(?:(?:\.|->|::)[\p{L}_$][\p{L}\p{N}_$]*)*/gu,
  );
  for (const { 0: whole, index } of names) {
    if (column - 1 < index || column - 1 > index + whole.length) continue;
    const rest = whole.slice(column - 1 - index);
    return whole.slice(
      0,
      whole.length - rest.length + (/^[\p{L}\p{N}_$]*/u.exec(rest)?.[0].length ?? 0),
    );
  }
  return undefined;
}

/** Shows the value of a name that is pointed at. */
export function registerDebugHover() {
  monaco.languages.registerHoverProvider("*", {
    provideHover: async (model, position) => {
      const session = currentSession();
      if (session?.state !== "paused" || !session.can.supportsEvaluateForHovers) return null;
      const text = expressionAt(model.getLineContent(position.lineNumber), position.column);
      if (text === undefined || documentOf(model)?.input.type !== "file") return null;
      try {
        const { result, type } = await session.evaluate(text, "hover");
        const value = result.length > 2_000 ? `${result.slice(0, 2_000)}…` : result;
        // As code, so that nothing in it is Markdown.
        const fence = "`".repeat(
          Math.max(3, ...(value.match(/`+/g) ?? []).map((run) => run.length + 1)),
        );
        return {
          contents: [{ value: `${fence}\n${text}${type ? `: ${type}` : ""} = ${value}\n${fence}` }],
        };
      } catch {
        // Most words are no values.
        return null;
      }
    },
  });
}
