import { create } from "zustand";
import { registerCommand } from "../commands/registry";
import { activeCodeEditor } from "../editors/active";
import type { CallTarget } from "../languages/calls";
import { callHierarchyAvailable } from "../languages/servers";
import { activePath, useEditors } from "../stores/editors";
import { projectRoot } from "../stores/project";

export const useArchitecture = create<{ revision: number }>()(() => ({ revision: 0 }));

function atCursor(): CallTarget | undefined {
  const path = activePath();
  const editor = activeCodeEditor();
  const position = editor?.getPosition();
  if (!path || !position || editor?.getModel()?.uri.scheme !== "file") return undefined;
  return { path, line: position.lineNumber, column: position.column };
}

export function registerArchitectureCommands() {
  registerCommand("marrow.architecture.calls", {
    category: "Architecture",
    title: "Explore Calls at Cursor",
    enabled: () => projectRoot() !== null,
    run: (where) => {
      const target = where ?? atCursor();
      if (!target) throw new Error("Place the cursor on a function in a project file.");
      if (!callHierarchyAvailable(target.path)) {
        throw new Error("No running language server provides a call hierarchy for this file.");
      }
      useEditors.getState().open({ type: "calls", target });
    },
  });
  registerCommand("marrow.architecture.refreshCalls", {
    title: "Refresh Call Hierarchy",
    hidden: true,
    run: () => useArchitecture.setState(({ revision }) => ({ revision: revision + 1 })),
  });
}
