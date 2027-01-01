import type {
  CallHierarchyIncomingCall,
  CallHierarchyItem,
  CallHierarchyOutgoingCall,
} from "vscode-languageserver-protocol";
import type { Connection } from "./connection";
import { projectSymbol, type ProjectSymbol } from "./workspaceSymbols";

export interface CallTarget {
  path: string;
  line: number;
  column: number;
}

export interface CallRelationship {
  symbol: ProjectSymbol;
  sites: number;
}

export async function loadCalls(
  connection: Pick<Connection, "request">,
  toFilePath: (uri: string) => string | undefined,
  root: string,
  target: CallTarget,
  uri: string,
  cancel: AbortSignal,
) {
  const resolve = (item: CallHierarchyItem) =>
    projectSymbol(
      {
        name: item.name,
        kind: item.kind,
        location: { uri: item.uri, range: item.selectionRange },
        ...(item.detail ? { containerName: item.detail } : {}),
      },
      toFilePath,
      root,
    );
  const prepared = await connection.request<CallHierarchyItem[] | null>(
    "textDocument/prepareCallHierarchy",
    { textDocument: { uri }, position: { line: target.line - 1, character: target.column - 1 } },
    cancel,
  );
  const item = prepared?.find((entry) => resolve(entry)?.path !== undefined);
  const center = item && resolve(item);
  if (!item || !center) throw new Error("The language server found no callable symbol here.");
  const answers = await Promise.allSettled([
    connection.request<CallHierarchyIncomingCall[] | null>(
      "callHierarchy/incomingCalls",
      { item },
      cancel,
    ),
    connection.request<CallHierarchyOutgoingCall[] | null>(
      "callHierarchy/outgoingCalls",
      { item },
      cancel,
    ),
  ] as const);
  const [incoming, outgoing] = answers;
  const relationships = (
    rows: { item: CallHierarchyItem; sites: number }[],
  ): CallRelationship[] => {
    const byLocation = new Map<string, CallRelationship>();
    for (const row of rows) {
      const symbol = resolve(row.item);
      if (!symbol) continue;
      const key = JSON.stringify([symbol.path, symbol.line, symbol.column, symbol.name]);
      const existing = byLocation.get(key);
      if (existing) existing.sites += row.sites;
      else byLocation.set(key, { symbol, sites: row.sites });
    }
    return [...byLocation.values()].toSorted((a, b) => a.symbol.name.localeCompare(b.symbol.name));
  };
  return {
    center,
    incoming:
      incoming.status === "fulfilled"
        ? relationships(
            (incoming.value ?? []).map(({ from, fromRanges }) => ({
              item: from,
              sites: fromRanges.length,
            })),
          )
        : undefined,
    outgoing:
      outgoing.status === "fulfilled"
        ? relationships(
            (outgoing.value ?? []).map(({ to, fromRanges }) => ({
              item: to,
              sites: fromRanges.length,
            })),
          )
        : undefined,
  };
}

export type CallGraph = Awaited<ReturnType<typeof loadCalls>>;
