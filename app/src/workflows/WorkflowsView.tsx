import { Plus, RefreshCw, Workflow } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { runCommand } from "../commands/registry";
import type { ViewProps } from "../components/Sidebar";
import { openFile } from "../stores/files";
import { useProject } from "../stores/project";
import { baseName, relativeTo } from "../utils/paths";
import { findWorkflowFiles } from "./analyze";
import { useWorkflowRefresh } from "./WorkflowEditor";

export function WorkflowsView({ tools }: ViewProps) {
  const root = useProject((s) => s.root);
  const revision = useWorkflowRefresh((s) => s.revision);
  const [files, setFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (revision < 0) return;
    let cancelled = false;
    async function scan() {
      if (!root) {
        if (!cancelled) {
          setFiles([]);
          setLoading(false);
        }
        return;
      }
      try {
        const found = await findWorkflowFiles(root);
        if (!cancelled) {
          setFiles(found);
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setFiles([]);
          setLoading(false);
        }
      }
    }
    void scan();
    return () => {
      cancelled = true;
    };
  }, [root, revision]);

  const refresh = () => {
    setLoading(true);
    useWorkflowRefresh.setState((s) => ({ revision: s.revision + 1 }));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col text-xs">
      {tools &&
        createPortal(
          <>
            <button
              type="button"
              className="icon-button"
              onClick={() => runCommand("marrow.workflows.new")}
              title="New workflow (.workflow.json)"
            >
              <Plus size={14} />
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={refresh}
              title="Refresh workflow files"
            >
              <RefreshCw size={13} />
            </button>
          </>,
          tools,
        )}

      <div className="space-y-1.5 border-b border-border p-3">
        <button
          type="button"
          className="button button-primary w-full justify-center text-xs"
          disabled={!root}
          onClick={() => runCommand("marrow.workflows.atlas")}
        >
          <Workflow size={14} className="flex-none" />
          <span>Open Project Atlas</span>
        </button>
        <button
          type="button"
          className="button w-full justify-center text-xs"
          disabled={!root}
          onClick={() => runCommand("marrow.workflows.new")}
        >
          <Plus size={13} className="flex-none" />
          <span>New .workflow.json</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto py-2">
        <div className="px-3 pb-1 text-[11px] font-semibold tracking-wide text-secondary uppercase">
          Saved workflows ({files.length})
        </div>
        {!root ? (
          <p className="px-3 py-2 text-secondary">Open a folder to generate or save workflows.</p>
        ) : loading ? (
          <p className="px-3 py-2 text-secondary">Scanning for .workflow.json files…</p>
        ) : files.length === 0 ? (
          <p className="px-3 py-2 text-secondary">
            No saved workflows yet. Open Project Atlas to auto-generate one, or create a custom .workflow.json file.
          </p>
        ) : (
          files.map((abs) => (
            <button
              key={abs}
              type="button"
              className="flex h-6 w-full items-center gap-2 px-3 text-left hover:bg-hover"
              onClick={() => openFile(abs)}
              title={relativeTo(abs, root)}
            >
              <Workflow size={14} className="flex-none text-accent" />
              <span className="truncate text-primary">{baseName(abs)}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
