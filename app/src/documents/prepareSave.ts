/** Tidies a file before it is saved, as the settings ask. */
import { monaco } from "../editors/monaco";
import { setting } from "../stores/settings";
import { modelOf } from "./documents";

type Formatter = (
  model: monaco.editor.ITextModel,
) => Promise<monaco.languages.TextEdit[] | undefined>;

let format: Formatter = () => Promise.resolve(undefined);
/** Set by the languages, which know how to format a file. */
export function setFormatter(formatter: Formatter) {
  format = formatter;
}

export async function prepareSave(id: string) {
  const model = modelOf(id);
  if (!model) return;
  if (setting("editor.formatOnSave")) {
    const version = model.getVersionId();
    const edits = await format(model).catch(() => undefined);
    // Typing while the server was thinking makes its answer useless.
    if (edits && model.getVersionId() === version) apply(model, edits);
  }
  const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
  if (setting("files.trimTrailingWhitespace")) {
    for (let line = 1; line <= model.getLineCount(); line += 1) {
      const last = model.getLineLastNonWhitespaceColumn(line) || 1;
      const end = model.getLineMaxColumn(line);
      if (last < end) edits.push({ range: new monaco.Range(line, last, line, end), text: "" });
    }
  }
  const lines = model.getLineCount();
  if (setting("files.insertFinalNewline") && model.getLineLength(lines) > 0) {
    const end = model.getLineMaxColumn(lines);
    edits.push({ range: new monaco.Range(lines, end, lines, end), text: model.getEOL() });
  }
  apply(model, edits);
}

function apply(
  model: monaco.editor.ITextModel,
  edits: { range: monaco.IRange; text: string | null }[],
) {
  if (edits.length === 0) return;
  model.pushStackElement();
  model.pushEditOperations(
    null,
    edits.map(({ range, text }) => ({ range: monaco.Range.lift(range), text: text ?? "" })),
    () => null,
  );
  model.pushStackElement();
}
