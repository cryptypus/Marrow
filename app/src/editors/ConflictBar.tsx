import { TriangleAlert } from "lucide-react";

import { type DocumentState, revertDocument, saveDocument } from "../documents/documents";
import { useEditors } from "../stores/editors";
import { run } from "../stores/notifications";

/** Says that the file on the disk is not what was opened, and lets the user decide. */
export function ConflictBar({ document }: { document: DocumentState }) {
  const { id, input, missing } = document;
  if (input.type !== "file") return null;
  const { path } = input;
  return (
    <div role="alert" className="flex flex-none items-center gap-2 bg-panel py-1 pr-2 pl-3.5">
      <TriangleAlert size={14} className="flex-none text-medium" />
      <p className="min-w-0 flex-1 truncate">
        {missing
          ? "This file was deleted from the disk. The text here is the only copy."
          : "Another program changed this file. Your text here is not saved."}
      </p>
      {!missing && (
        <>
          <button
            type="button"
            className="button"
            onClick={() => useEditors.getState().open({ type: "compare", path })}
          >
            Compare
          </button>
          <button type="button" className="button" onClick={() => run(() => revertDocument(id))}>
            Use the disk's
          </button>
        </>
      )}
      <button
        type="button"
        className="button"
        onClick={() => run(() => saveDocument(id, { force: true }))}
      >
        {missing ? "Save it again" : "Overwrite"}
      </button>
    </div>
  );
}
