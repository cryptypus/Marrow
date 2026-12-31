/** What to ask before changes are thrown away. New files are the only copy, so they need care. */
import type { Choice } from "../stores/overlay";
import { baseName } from "../utils/paths";
import type { Change } from "./parse";

type Question =
  | { refusal: string }
  | { title: string; message: string; choices: (Choice & { id: "discard" | "delete" })[] };

const files = (count: number, kind = "") => `${count} ${kind}${count === 1 ? "file" : "files"}`;

export function discardQuestion(changes: Change[], hasCommit: boolean): Question | undefined {
  const [first] = changes;
  if (!first) return undefined;
  const added = changes.filter(({ kind }) => kind === "untracked").length;
  const changed = changes.length - added;
  // To Git every file is new here, so this would empty the project.
  if (!hasCommit && added > 1) {
    return {
      refusal: `Nothing is committed yet, so Git has no copy of these ${added} files. Commit them first, or delete files in the explorer.`,
    };
  }
  const remove = added === 1 && changed === 0 ? `“${baseName(first.path)}”` : files(added, "new ");
  if (changed === 0) {
    return {
      title: `Delete ${remove}?`,
      message: `Git has no copy of ${added === 1 ? "it. It goes" : "them. They go"} to the bin.`,
      // Not primary, so that Enter alone deletes nothing.
      choices: [{ id: "delete", label: `Delete ${remove}` }],
    };
  }
  const what = changed === 1 && added === 0 ? baseName(first.path) : files(changed);
  return {
    title: `Discard changes in ${what}?`,
    message: `The changes cannot be brought back.${added > 0 ? ` ${files(added, "new ")} can stay or go to the bin.` : ""}`,
    choices: [
      ...(added > 0
        ? [{ id: "delete" as const, label: `Also delete ${files(added, "new ")}` }]
        : []),
      { id: "discard", label: "Discard", primary: true },
    ],
  };
}
