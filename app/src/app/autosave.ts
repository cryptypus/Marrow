/** Writes changes to their files by itself, if the settings say so. */
import { useDocuments } from "../documents/documents";
import { save } from "../stores/files";
import { messageOf } from "../host/bridge";
import { notify } from "../stores/notifications";
import { setting } from "../stores/settings";

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Files that can be saved without asking anything. */
const saveable = () =>
  Object.values(useDocuments.getState().all).filter(
    ({ dirty, input, conflict, missing, readonly }) =>
      dirty && input.type === "file" && !conflict && !missing && !readonly,
  );

const saveQuietly = (id: string) =>
  save(id).catch((error: unknown) => notify(`Autosave failed: ${messageOf(error)}`));

/** Call after each change to a document. */
export function documentEdited(id: string) {
  if (setting("files.autoSave") !== "afterDelay") return;
  clearTimeout(timers.get(id));
  const later = () => {
    timers.delete(id);
    if (saveable().some((one) => one.id === id)) void saveQuietly(id);
  };
  timers.set(id, setTimeout(later, setting("files.autoSaveDelay")));
}

export function watchFocus() {
  window.addEventListener("blur", () => {
    const mode = setting("files.autoSave");
    if (mode !== "onWindowChange" && mode !== "onFocusChange") return;
    for (const { id } of saveable()) void saveQuietly(id);
  });
}
