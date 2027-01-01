/** Searches the project's language servers and, when available, the local index. */
import { Box, Braces, Heading, Package, Pi, SquareFunction } from "lucide-react";
import { useEffect, useState } from "react";

import { agentHost, type IndexHit, type Model } from "../host/agents";
import { messageOf } from "../host/bridge";
import { searchWorkspaceSymbols } from "../languages/servers";
import { useLanguages } from "../languages/status";
import { mergeProjectSymbols, type ProjectSymbol } from "../languages/workspaceSymbols";
import { openFile } from "../stores/files";
import type { PickItem } from "../stores/overlay";
import { projectRoot, useProject } from "../stores/project";
import { setting } from "../stores/settings";
import { fileIcon } from "../utils/fileIcons";
import { join, relativeTo } from "../utils/paths";

/** What the first letter in the palette looks for. */
export const INDEX_MODES = { "#": "symbols", "%": "words", "~": "meaning" } as const;
export type IndexMode = (typeof INDEX_MODES)[keyof typeof INDEX_MODES];

const goTo = (path: string, line: number) => () =>
  openFile(join(projectRoot() ?? "", path), { line });

export const hitItem = ({ path, line, text }: IndexHit): PickItem => ({
  label: `${path}:${line}`,
  detail: text,
  icon: fileIcon(path),
  run: goTo(path, line),
});

const kinds: Record<string, typeof Braces> = {
  function: SquareFunction,
  type: Box,
  module: Package,
  constant: Pi,
  heading: Heading,
  2: Package,
  5: Box,
  6: SquareFunction,
  11: Box,
  12: SquareFunction,
  14: Pi,
  23: Box,
};

export function projectSymbolItem(symbol: ProjectSymbol, root: string | null): PickItem {
  return {
    label: symbol.name,
    detail: [symbol.container, `${relativeTo(symbol.path, root)}:${symbol.line}`]
      .filter(Boolean)
      .join(" · "),
    icon: kinds[String(symbol.kind)] ?? Braces,
    run: () =>
      openFile(symbol.path, {
        line: symbol.line,
        ...(symbol.column === undefined ? {} : { column: symbol.column }),
      }),
  };
}

/** The model for search by meaning, if one is chosen. */
function indexModel(): Model | null {
  const name = setting("ai.model.meaning");
  const known = setting("ai.models")[name];
  return known ? { ...known, name } : null;
}

export const chooseIndexModel = () => agentHost.indexModel(indexModel());

/** A model is asked for each text, so it waits until the typing stops. */
const PAUSE: Record<IndexMode, number> = { symbols: 60, words: 60, meaning: 400 };

export function useIndexItems(mode: IndexMode | undefined, text: string, hasIndex: boolean) {
  const [found, setFound] = useState<{ key: string; items: PickItem[]; empty: string }>();
  const wanted = text.trim();
  const root = useProject((state) => state.root);
  const servers = useLanguages((state) =>
    mode === "symbols"
      ? Object.entries(state.servers)
          .filter(([, server]) => server.state === "running")
          .map(([id]) => id)
          .join("\0")
      : "",
  );
  const key = JSON.stringify([root, mode, wanted, hasIndex, servers]);
  useEffect(() => {
    if (mode === undefined || wanted === "" || root === null) return;
    const cancel = new AbortController();
    const look = async () => {
      if (mode !== "symbols") {
        return {
          items: (await agentHost.searchIndex(mode, wanted)).map(hitItem),
          empty: "No results",
        };
      }
      const [languages, local] = await Promise.all([
        searchWorkspaceSymbols(root, wanted, cancel.signal),
        hasIndex ? agentHost.symbols(wanted).catch((error: unknown) => messageOf(error)) : [],
      ]);
      const indexed =
        typeof local === "string"
          ? []
          : local.map((hit) => ({ ...hit, path: join(root, hit.path) }));
      const items = mergeProjectSymbols(languages.symbols, indexed).map((symbol) =>
        projectSymbolItem(symbol, root),
      );
      const empty =
        languages.providers > 0 && languages.failed === languages.providers
          ? "Language servers did not return results"
          : !languages.providers && !hasIndex
            ? "Open a file with a language server that supports project symbol search"
            : typeof local === "string"
              ? local
              : "No results";
      return { items, empty };
    };
    const waiting = setTimeout(() => {
      look().then(
        (result) => !cancel.signal.aborted && setFound({ key, ...result }),
        (error: unknown) =>
          !cancel.signal.aborted && setFound({ key, items: [], empty: messageOf(error) }),
      );
    }, PAUSE[mode]);
    return () => {
      cancel.abort();
      clearTimeout(waiting);
    };
  }, [mode, wanted, root, hasIndex, key]);
  if (root === null) return { items: [], empty: "Open a folder first" };
  if (wanted === "") {
    const empty = mode === "symbols" ? "Type a name" : "Type what to look for";
    return { items: [], empty };
  }
  return found?.key === key ? found : { items: [], empty: "Searching" };
}
