import { useEditors } from "../stores/editors";
import { openFile } from "../stores/files";
import type { Change } from "./parse";
import { pathInProject } from "./store";

export function openChange(change: Change, keep = false) {
  const path = pathInProject(change);
  // Nothing to compare a new file with, and a conflict is solved in the file itself.
  if (change.kind === "untracked" || change.kind === "conflict") {
    openFile(path, { preview: !keep, focus: keep });
    return;
  }
  useEditors.getState().open({ type: "diff", path, staged: change.staged }, { preview: !keep });
}
