import { ArrowRight, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { runCommand } from "../commands/registry";
import type { CallGraph, CallRelationship, CallTarget } from "../languages/calls";
import { inspectCalls } from "../languages/servers";
import { useLanguages } from "../languages/status";
import type { ProjectSymbol } from "../languages/workspaceSymbols";
import { messageOf } from "../host/bridge";
import { useProject } from "../stores/project";
import { relativeTo } from "../utils/paths";
import { useArchitecture } from "./commands";

function Source({ symbol, root }: { symbol: ProjectSymbol; root: string }) {
  return (
    <button
      type="button"
      className="min-w-0 text-left hover:text-accent"
      onClick={() =>
        runCommand("vscode.open", {
          path: symbol.path,
          line: symbol.line,
          column: symbol.column ?? 1,
        })
      }
    >
      <span className="block truncate font-semibold">{symbol.name}</span>
      <span className="block truncate text-xs text-secondary">
        {relativeTo(symbol.path, root)}:{symbol.line}
      </span>
    </button>
  );
}

function Connections({
  title,
  entries,
  root,
}: {
  title: string;
  entries: CallRelationship[] | undefined;
  root: string;
}) {
  return (
    <section className="min-w-0">
      <h2 className="mb-2 font-semibold">{title}</h2>
      {entries === undefined ? (
        <p className="text-secondary">The language server could not provide this direction.</p>
      ) : entries.length === 0 ? (
        <p className="text-secondary">No calls found in this project.</p>
      ) : (
        <ul className="space-y-1.5">
          {entries.map(({ symbol, sites }) => (
            <li
              key={JSON.stringify([symbol.name, symbol.path, symbol.line, symbol.column])}
              className="flex items-center justify-between gap-3 rounded border border-border bg-panel p-2"
            >
              <Source symbol={symbol} root={root} />
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-xs text-secondary">
                  {sites} {sites === 1 ? "site" : "sites"}
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Explore calls for ${symbol.name}`}
                  onClick={() =>
                    runCommand("marrow.architecture.calls", {
                      path: symbol.path,
                      line: symbol.line,
                      column: symbol.column ?? 1,
                    })
                  }
                >
                  <ArrowRight size={15} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function CallsEditor({ target }: { target: CallTarget }) {
  const root = useProject((state) => state.root);
  const revision = useArchitecture((state) => state.revision);
  const workspaceRevision = useLanguages((state) => state.workspaceRevision);
  const query = `${revision}:${workspaceRevision}`;
  const [answer, setAnswer] = useState<{ query: string; result: CallGraph | string }>();
  const result = answer?.result;
  useEffect(() => {
    if (root === null) return;
    const cancel = new AbortController();
    const pending = setTimeout(async () => {
      try {
        const graph = await inspectCalls(root, target, cancel.signal);
        if (!cancel.signal.aborted) setAnswer({ query, result: graph });
      } catch (error) {
        if (!cancel.signal.aborted) setAnswer({ query, result: messageOf(error) });
      }
    }, 120);
    return () => {
      clearTimeout(pending);
      cancel.abort();
    };
  }, [root, target, query]);

  return (
    <div className="h-full overflow-auto p-5 text-sm">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Call Hierarchy</h1>
          <p className="text-secondary">
            Static calls reported by the language server
            {answer && answer.query !== query && " · Updating"}
          </p>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Refresh call hierarchy"
          onClick={() => runCommand("marrow.architecture.refreshCalls")}
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {root === null ? (
        <p>Open a project folder to inspect calls.</p>
      ) : result === undefined ? (
        <p role="status">Reading call hierarchy…</p>
      ) : typeof result === "string" ? (
        <p role="status">{result}</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          <Connections title="Callers →" entries={result.incoming} root={root} />
          <section className="min-w-0">
            <h2 className="mb-2 font-semibold">Selected symbol</h2>
            <div className="rounded border border-control-border bg-panel p-2">
              <Source symbol={result.center} root={root} />
            </div>
          </section>
          <Connections title="→ Callees" entries={result.outgoing} root={root} />
        </div>
      )}
    </div>
  );
}
