import { documentId, modelOf } from "../documents/documents";
import { applyEdits } from "../documents/edits";
import { activeCodeEditor } from "../editors/active";
import { activePath } from "../stores/editors";

export function captureSelection(writable: boolean) {
  const path = activePath();
  const editor = activeCodeEditor();
  const model = editor?.getModel();
  const range = editor?.getSelection();
  if (!path || !model || !range || modelOf(documentId(path)) !== model) {
    throw new Error("Open a text file before running this plugin command.");
  }
  if (writable && editor?.getRawOptions().readOnly) throw new Error("This editor is read-only.");
  return { path, range, model, editor, version: model.getVersionId() };
}

export async function replaceSelection(
  target: ReturnType<typeof captureSelection>,
  pluginId: string,
  label: string,
  text: string,
) {
  const { path, range, model, version, editor } = target;
  if (modelOf(documentId(path)) !== model || editor?.getRawOptions().readOnly) {
    throw new Error("The plugin's target is no longer writable.");
  }
  await applyEdits(`plugin:${pluginId}`, [{ path, range, text }], {
    label,
    versions: { [path]: version },
  });
}
