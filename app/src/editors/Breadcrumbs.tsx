import { ChevronRight } from "lucide-react";
import { Fragment } from "react";

import { runCommand } from "../commands/registry";
import { useProject } from "../stores/project";
import { revealInExplorer } from "../stores/tree";
import { fileIcon } from "../utils/fileIcons";
import { join, relativeTo } from "../utils/paths";
import { useActiveEditor } from "./active";
import { modelOf } from "../documents/documents";
import { symbolsAt, useSymbols } from "./symbols";

/** Where the file is in the project, and where the cursor is in the file. */
export function Breadcrumbs({ path, id }: { path: string; id: string }) {
  const root = useProject((state) => state.root);
  const line = useActiveEditor((state) => state.cursor?.line);
  const isActive = useActiveEditor((state) => state.editor?.getModel() === modelOf(id));
  const symbols = useSymbols(id);
  const relative = relativeTo(path, root);
  const inside = root !== null && relative !== path;
  const parts = relative.split(inside ? "/" : /[\\/]/).filter((part) => part !== "");
  const Icon = fileIcon(path);
  const around = isActive && line !== undefined ? symbolsAt(symbols, line) : [];
  return (
    <nav
      aria-label="Breadcrumbs"
      className="flex h-[22px] flex-none items-center gap-0.5 overflow-hidden pl-3.5 text-xs text-secondary"
    >
      {parts.map((part, index) => {
        const last = index === parts.length - 1;
        return (
          // oxlint-disable-next-line react/no-array-index-key -- a part is its position
          <Fragment key={index}>
            {index > 0 && <ChevronRight size={12} className="flex-none opacity-60" />}
            <button
              type="button"
              tabIndex={-1}
              className="flex min-w-0 items-center gap-1.5 truncate hover:text-primary"
              onClick={() => {
                if (inside) revealInExplorer(join(root, ...parts.slice(0, index + 1)));
              }}
            >
              {last && <Icon size={14} className="flex-none" />}
              <span className="truncate">{part}</span>
            </button>
          </Fragment>
        );
      })}
      {around.map((symbol) => (
        <Fragment key={`${symbol.name}:${symbol.range.startLineNumber}`}>
          <ChevronRight size={12} className="flex-none opacity-60" />
          <button
            type="button"
            tabIndex={-1}
            className="truncate hover:text-primary"
            onClick={() => runCommand("workbench.action.gotoSymbol")}
          >
            {symbol.name}
          </button>
        </Fragment>
      ))}
    </nav>
  );
}
