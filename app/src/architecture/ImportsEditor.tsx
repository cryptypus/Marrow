import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { runCommand } from "../commands/registry";
import { host, messageOf, type ImportEdge, type ImportView } from "../host/bridge";
import { useLanguages } from "../languages/status";
import { useProject } from "../stores/project";
import { isInside, join, relativeTo } from "../utils/paths";
import { useArchitecture } from "./commands";

const destinationText = {
  ambiguous: "Multiple local matches",
  unresolved: "No local match",
  bare: "Bare specifier",
  omitted: "Specifier omitted",
} as const;

function Edges({
  view,
  root,
  path,
}: {
  view: Extract<ImportView, { state: "ready" }>;
  root: string;
  path: string;
}) {
  return (
    <>
      {view.summary && view.summary.indexedFiles > 0 && (
        <div className="mb-4 flex flex-wrap gap-3 rounded border border-border bg-panel px-3 py-2 text-xs text-secondary">
          <span>
            <strong className="text-primary">{view.summary.indexedFiles}</strong> indexed modules
          </span>
          <span>
            <strong className="text-primary">{view.summary.totalLocalEdges}</strong> local edges
          </span>
          <span>
            <strong className={view.summary.cycleCount > 0 ? "text-medium" : "text-primary"}>
              {view.summary.cycleCount}
            </strong>{" "}
            {view.summary.cycleCount === 1 ? "cycle group" : "cycle groups"}
          </span>
        </div>
      )}
      {view.incomplete && (
        <p role="status">Source has syntax errors. The import list may be incomplete.</p>
      )}
      {view.truncated && (
        <p role="status">Only the first {view.edges.length} requests are shown.</p>
      )}
      <h2 className="mb-2 text-xs font-semibold tracking-wide text-secondary uppercase">
        Outgoing ({view.edges.length})
      </h2>
      {view.edges.length === 0 && <p>No static import or re-export requests found.</p>}
      <ul className="space-y-1.5">
        {view.edges.map(({ request, destination }: ImportEdge) => (
          <li
            key={`${request.line}:${request.column}`}
            className="grid gap-1 rounded border border-border bg-panel p-2 sm:grid-cols-2"
          >
            <button
              type="button"
              className="min-w-0 text-left hover:text-accent"
              onClick={() =>
                runCommand("vscode.open", { path, line: request.line, column: request.column })
              }
            >
              <span className="data block truncate">
                {request.specifier ?? "Omitted specifier"}
              </span>
              <span className="text-xs text-secondary">
                {request.reexport ? "Re-export" : "Import"} · {request.line}:{request.column}
              </span>
            </button>
            {typeof destination === "object" ? (
              <button
                type="button"
                className="data min-w-0 truncate text-left hover:text-accent"
                onClick={() => runCommand("vscode.open", { path: join(root, destination.local) })}
              >
                {destination.local}
              </button>
            ) : (
              <span className="text-secondary">{destinationText[destination]}</span>
            )}
          </li>
        ))}
      </ul>
      <h2 className="mt-5 mb-2 text-xs font-semibold tracking-wide text-secondary uppercase">
        Incoming ({view.incoming?.length ?? 0})
      </h2>
      {(!view.incoming || view.incoming.length === 0) && (
        <p className="text-secondary">No indexed project files import this file.</p>
      )}
      {view.incoming && view.incoming.length > 0 && (
        <ul className="space-y-1.5">
          {view.incoming.map(({ source, request }) => (
            <li
              key={`${source}:${request.line}:${request.column}`}
              className="flex items-center justify-between gap-2 rounded border border-border bg-panel p-2"
            >
              <button
                type="button"
                className="data min-w-0 truncate text-left hover:text-accent"
                onClick={() =>
                  runCommand("vscode.open", {
                    path: join(root, source),
                    line: request.line,
                    column: request.column,
                  })
                }
              >
                {source}
              </button>
              <span className="flex-none text-xs text-secondary">
                {request.reexport ? "Re-export" : "Import"} · {request.line}:{request.column}
              </span>
            </li>
          ))}
        </ul>
      )}
      {view.cycles && view.cycles.length > 0 && (
        <>
          <h2 className="mt-5 mb-2 text-xs font-semibold tracking-wide text-medium uppercase">
            Circular dependencies ({view.cycles.length})
          </h2>
          <ul className="space-y-1.5">
            {view.cycles.map((cycle) => (
              <li
                key={cycle.join("->")}
                className="flex flex-wrap items-center gap-1 rounded border border-medium/40 bg-panel p-2 text-xs"
              >
                {cycle.map((file, idx) => (
                  <span key={`${file}-${idx}`} className="inline-flex items-center gap-1">
                    {idx > 0 && <span className="text-secondary">→</span>}
                    <button
                      type="button"
                      className="data hover:text-accent"
                      onClick={() => runCommand("vscode.open", { path: join(root, file) })}
                    >
                      {file}
                    </button>
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

export default function ImportsEditor({ path }: { path: string }) {
  const root = useProject((state) => state.root);
  const revision = useArchitecture((state) => state.revision);
  const workspaceRevision = useLanguages((state) => state.workspaceRevision);
  const source = root && isInside(path, root) ? relativeTo(path, root) : null;
  const query = JSON.stringify([root, source, revision, workspaceRevision]);
  const [answer, setAnswer] = useState<{ query: string; result: ImportView | string }>();

  useEffect(() => {
    if (!source) return;
    const cancel = new AbortController();
    const deadline = Date.now() + 15_000;
    let timer: number | undefined;
    const load = async () => {
      try {
        const result = await host.projectImports(source);
        if (cancel.signal.aborted) return;
        if (result.state === "indexing" && Date.now() < deadline) {
          timer = window.setTimeout(() => void load(), 300);
          return;
        }
        setAnswer({ query, result });
      } catch (error) {
        if (!cancel.signal.aborted) setAnswer({ query, result: messageOf(error) });
      }
    };
    void load();
    return () => {
      cancel.abort();
      window.clearTimeout(timer);
    };
  }, [source, query]);

  const result = answer?.query === query ? answer.result : undefined;
  let message: string | undefined;
  if (!source) message = "Open a source file in the current project.";
  else if (result === undefined) message = "Indexing imports…";
  else if (typeof result === "string") message = result;
  else if (result.state === "unsupported")
    message = "Import inspection supports JavaScript, TypeScript and Python files.";
  else if (result.state === "unavailable")
    message = "This file is missing, excluded, or too large to index.";
  else if (result.state === "indexing")
    message = "The index did not return imports. Refresh to try again.";

  return (
    <div className="h-full overflow-auto p-5 text-sm">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Imports</h1>
          <p className="data text-secondary">{source}</p>
          <p className="text-secondary">
            Static requests on disk. Relative file links are inferred.
          </p>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Refresh imports"
          onClick={() => runCommand("marrow.architecture.refreshImports")}
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {message && <p role="status">{message}</p>}
      {root && result && typeof result !== "string" && result.state === "ready" && (
        <Edges view={result} root={root} path={path} />
      )}
    </div>
  );
}
