/** Searching the project's index from the palette. There is none while AI is off. */
import { Box, Braces, Heading, Package, Pi, SquareFunction } from "lucide-react";
import { useEffect, useState } from "react";

import { agentHost, type IndexHit, type IndexSymbol, type Model } from "../host/agents";
import { messageOf } from "../host/bridge";
import { openFile } from "../stores/files";
import type { PickItem } from "../stores/overlay";
import { projectRoot } from "../stores/project";
import { setting } from "../stores/settings";
import { fileIcon } from "../utils/fileIcons";
import { join } from "../utils/paths";

/** What the first letter in the palette looks for. */
export const INDEX_MODES = { "#": "symbols", "%": "words", "~": "meaning" } as const;
export type IndexMode = (typeof INDEX_MODES)[keyof typeof INDEX_MODES];

const KINDS = {
  function: SquareFunction,
  type: Box,
  module: Package,
  constant: Pi,
  heading: Heading,
} as const;

const goTo = (path: string, line: number) => () =>
  openFile(join(projectRoot() ?? "", path), { line });

export const symbolItem = ({ name, kind, path, line }: IndexSymbol): PickItem => ({
  label: name,
  detail: `${path}:${line}`,
  icon: KINDS[kind] ?? Braces,
  run: goTo(path, line),
});

export const hitItem = ({ path, line, text }: IndexHit): PickItem => ({
  label: `${path}:${line}`,
  detail: text,
  icon: fileIcon(path),
  run: goTo(path, line),
});

/** The model for search by meaning, if one is chosen. */
function indexModel(): Model | null {
  const name = setting("ai.model.meaning");
  const known = setting("ai.models")[name];
  return known ? { ...known, name } : null;
}

export const chooseIndexModel = () => agentHost.indexModel(indexModel());

/** A model is asked for each text, so it waits until the typing stops. */
const PAUSE: Record<IndexMode, number> = { symbols: 60, words: 60, meaning: 400 };

export function useIndexItems(mode: IndexMode | undefined, text: string) {
  const [found, setFound] = useState<{ items: PickItem[]; empty: string }>();
  const wanted = text.trim();
  useEffect(() => {
    if (mode === undefined || wanted === "") return;
    let isCurrent = true;
    const look = async () => {
      if (mode === "symbols") return (await agentHost.symbols(wanted)).map(symbolItem);
      return (await agentHost.searchIndex(mode, wanted)).map(hitItem);
    };
    const waiting = setTimeout(() => {
      look().then(
        (items) => isCurrent && setFound({ items, empty: "No results" }),
        (error: unknown) => isCurrent && setFound({ items: [], empty: messageOf(error) }),
      );
    }, PAUSE[mode]);
    return () => {
      isCurrent = false;
      clearTimeout(waiting);
    };
  }, [mode, wanted]);
  if (wanted === "") {
    const empty = mode === "symbols" ? "Type a name" : "Type what to look for";
    return { items: [], empty };
  }
  return found ?? { items: [], empty: "Searching" };
}
