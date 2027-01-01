import type { SymbolInformation } from "vscode-languageserver-protocol";
import { isInside, pathKey } from "../utils/paths";

export interface ProjectSymbol {
  name: string;
  path: string;
  line: number;
  column?: number;
  container?: string;
  kind?: number | string;
}

export function projectSymbol(
  symbol: SymbolInformation,
  toFilePath: (uri: string) => string | undefined,
  root: string,
): ProjectSymbol | undefined {
  const { uri, range } = symbol.location ?? {};
  if (!uri?.startsWith("file:") || !range?.start || !symbol.name) return undefined;
  const path = toFilePath(uri);
  const { line, character } = range.start;
  if (
    !path ||
    /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path) ||
    !isInside(path, root) ||
    !Number.isSafeInteger(line) ||
    line < 0 ||
    !Number.isSafeInteger(character) ||
    character < 0
  )
    return undefined;
  return {
    name: symbol.name,
    path,
    line: line + 1,
    column: character + 1,
    kind: symbol.kind,
    ...(symbol.containerName ? { container: symbol.containerName } : {}),
  };
}

/** Keep server-provided positions when the local index found the same definition. */
export function mergeProjectSymbols(
  precise: ProjectSymbol[],
  indexed: ProjectSymbol[],
  limit = 100,
): ProjectSymbol[] {
  const seen = new Map<string, Set<number | undefined>>();
  const result: ProjectSymbol[] = [];
  for (const entry of [...precise, ...indexed]) {
    const key = JSON.stringify([pathKey(entry.path), entry.name, entry.line]);
    const columns = seen.get(key) ?? new Set<number | undefined>();
    if (columns.has(entry.column) || (entry.column === undefined && columns.size > 0)) continue;
    columns.add(entry.column);
    seen.set(key, columns);
    result.push(entry);
    if (result.length === limit) break;
  }
  return result;
}
