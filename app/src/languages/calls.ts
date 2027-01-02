import type {
  CallHierarchyIncomingCall,
  CallHierarchyItem,
  CallHierarchyOutgoingCall,
  Range,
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
  sites: CallTarget[];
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
    rows: { item: CallHierarchyItem; ranges: Range[] }[],
    callerPath?: string,
  ): CallRelationship[] => {
    const byLocation = new Map<string, { symbol: ProjectSymbol; sites: Map<string, CallTarget> }>();
    for (const row of rows) {
      const symbol = resolve(row.item);
      if (!symbol) continue;
      const key = JSON.stringify([symbol.path, symbol.line, symbol.column, symbol.name]);
      const relationship = byLocation.get(key) ?? { symbol, sites: new Map<string, CallTarget>() };
      byLocation.set(key, relationship);
      for (const { start } of row.ranges) {
        if (!Number.isSafeInteger(start?.line) || start.line < 0) continue;
        if (!Number.isSafeInteger(start.character) || start.character < 0) continue;
        relationship.sites.set(`${start.line}:${start.character}`, {
          path: callerPath ?? symbol.path,
          line: start.line + 1,
          column: start.character + 1,
        });
      }
    }
    return [...byLocation.values()]
      .map(({ symbol, sites }) => ({
        symbol,
        sites: [...sites.values()].toSorted((a, b) => a.line - b.line || a.column - b.column),
      }))
      .toSorted((a, b) => a.symbol.name.localeCompare(b.symbol.name));
  };
  return {
    center,
    incoming:
      incoming.status === "fulfilled"
        ? relationships(
            (incoming.value ?? []).map(({ from, fromRanges }) => ({
              item: from,
              ranges: fromRanges,
            })),
          )
        : undefined,
    outgoing:
      outgoing.status === "fulfilled"
        ? relationships(
            (outgoing.value ?? []).map(({ to, fromRanges }) => ({ item: to, ranges: fromRanges })),
            center.path,
          )
        : undefined,
  };
}

export type CallGraph = Awaited<ReturnType<typeof loadCalls>>;
