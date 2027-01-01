/** What the palette offers for a text: files, commands, lines or symbols. */
import { Braces } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { INDEX_MODES, useIndexItems } from "../agents/indexSearch";
import { useAgents } from "../agents/store";
import { allCommands, runCommand } from "../commands/registry";
import { shortcutFor, useShortcuts } from "../commands/shortcuts";
import { keysLabel } from "../commands/keys";
import { activeCodeEditor } from "../editors/active";
import { type Symbol, symbolsOf } from "../editors/internals";
import { monaco } from "../editors/monaco";
import { flatSymbols } from "../editors/symbols";
import { host, nextId } from "../host/bridge";
import { useEditors } from "../stores/editors";
import { openFile } from "../stores/files";
import type { PickItem } from "../stores/overlay";
import { isMac, projectRoot } from "../stores/project";
import { fuzzyFilter } from "../utils/fuzzy";
import { fileIcon } from "../utils/fileIcons";
import { baseName, isInside, parentOf, pathKey, relativeTo } from "../utils/paths";
import { fileScope } from "../views/search";

const LIMIT = 100;
/** Above this, the Rust side searches again for each text instead of listing all files once. */
const LISTED = 30_000;

interface Offer {
  items: PickItem[];
  /** Shown when there are no items. */
  empty: string;
}

export function usePalette(text: string): Offer {
  const hasIndex = useAgents((state) => state.isOn);
  const mode = (hasIndex ? /^[>@:#%~]/ : /^[>@:#]/).exec(text)?.[0];
  const indexMode = INDEX_MODES[mode as keyof typeof INDEX_MODES] as
    | (typeof INDEX_MODES)[keyof typeof INDEX_MODES]
    | undefined;
  const rest = mode ? text.slice(1) : text;
  const files = useFiles(mode === undefined, rest);
  const commands = useCommands(mode === ">", rest);
  const symbols = useSymbolItems(mode === "@", rest);
  const indexed = useIndexItems(indexMode, rest, hasIndex);
  if (indexMode) return indexed;
  if (mode === ">") return { items: commands, empty: "No command matches" };
  if (mode === "@") return symbols;
  if (mode === ":") return lineOffer(rest);
  return files;
}

function lineOffer(text: string): Offer {
  const editor = activeCodeEditor();
  const count = editor?.getModel()?.getLineCount();
  if (!editor || !count) return { items: [], empty: "Open a file first" };
  const [line = NaN, column = 1] = text.split(/[:,]/).map(Number);
  if (!Number.isInteger(line) || line < 1) {
    return { items: [], empty: `Type a line from 1 to ${count}` };
  }
  const target = { lineNumber: Math.min(line, count), column: Math.max(1, column || 1) };
  const run = () => {
    editor.setPosition(target);
    editor.revealPositionInCenter(target);
    editor.focus();
  };
  return { items: [{ label: `Go to line ${target.lineNumber}`, run }], empty: "" };
}

/** Commands run through the palette since startup, most recent first. */
const recentCommands: string[] = [];

function useCommands(on: boolean, text: string): PickItem[] {
  const rules = useShortcuts((state) => state.rules);
  const items = useMemo(() => {
    if (!on) return [];
    const mac = isMac();
    const known = new Set(allCommands().map(({ id }) => id));
    const own = allCommands()
      .filter(({ hidden, enabled }) => !hidden && enabled?.() !== false)
      .map(({ id, title, category }) => ({
        id,
        label: category ? `${category}: ${title}` : title,
        act: () => runCommand(id),
      }));
    const editor = activeCodeEditor();
    const more = (editor?.getSupportedActions() ?? [])
      .filter(({ id, label }) => !known.has(id) && label !== "")
      .map((action) => ({
        id: action.id,
        label: action.label,
        act: () => void action.run(),
      }));
    const rank = (id: string) => recentCommands.indexOf(id) + 1 || Infinity;
    return [...own, ...more]
      .toSorted((a, b) => {
        const [first, second] = [rank(a.id), rank(b.id)];
        return first === second ? a.label.localeCompare(b.label) : first - second;
      })
      .map(({ id, label, act }) => {
        const keys = shortcutFor(id, rules);
        return {
          label,
          ...(keys ? { hint: keysLabel(keys, mac) } : {}),
          run: () => {
            recentCommands.splice(
              0,
              recentCommands.length,
              ...[id, ...recentCommands.filter((other) => other !== id)].slice(0, 12),
            );
            act();
          },
        };
      });
  }, [on, rules]);
  return on ? fuzzyFilter(text, items, ({ label }) => label).slice(0, LIMIT) : [];
}

function useSymbolItems(on: boolean, text: string): Offer {
  const [symbols, setSymbols] = useState<Symbol[]>();
  useEffect(() => {
    const model = activeCodeEditor()?.getModel();
    if (!on || !model) return;
    let current = true;
    symbolsOf(model).then(
      (found) => current && setSymbols(found),
      () => current && setSymbols([]),
    );
    return () => {
      current = false;
    };
  }, [on]);
  if (!on) return { items: [], empty: "" };
  if (!activeCodeEditor()) return { items: [], empty: "Open a file first" };
  if (!symbols) return { items: [], empty: "Reading the file" };
  const items = flatSymbols(symbols).map(({ symbol, depth }) => ({
    label: symbol.name,
    detail: [monaco.languages.SymbolKind[symbol.kind]?.toLowerCase(), symbol.detail]
      .filter(Boolean)
      .join(" "),
    hint: depth === 0 ? "" : " ",
    icon: Braces,
    run: () => {
      const editor = activeCodeEditor();
      editor?.setSelection(symbol.selectionRange);
      editor?.revealRangeInCenter(symbol.range);
      editor?.focus();
    },
  }));
  return {
    items: fuzzyFilter(text, items, ({ label }) => label).slice(0, LIMIT),
    empty: symbols.length === 0 ? "No symbols found" : "No results",
  };
}

interface Listed {
  paths: string[];
  /** There are more files than were listed. */
  more: boolean;
  text: string;
}

function useFiles(on: boolean, text: string): Offer {
  const [listed, setListed] = useState<Listed>();
  const root = projectRoot();
  // `file.ts:12` opens the file at that line.
  const [, name = text, line] = /^(.*?)(?::(\d+))?$/.exec(text) ?? [];
  const wanted = listed?.more ? name : "";
  useEffect(() => {
    if (!on || root === null) return;
    const id = nextId();
    let current = true;
    host.searchFiles(id, fileScope(root), wanted, wanted === "" ? LISTED : LIMIT).then(
      ([paths, more]) => {
        if (current)
          setListed((old) => ({ paths, more: more || old?.more === true, text: wanted }));
      },
      () => current && setListed({ paths: [], more: false, text: wanted }),
    );
    return () => {
      current = false;
      void host.cancelSearch(id);
    };
  }, [on, root, wanted]);

  const recent = useEditors((state) => state.history);
  return useMemo(() => {
    if (!on) return { items: [], empty: "" };
    const opened = recent
      .toReversed()
      .flatMap((input) => (input.type === "file" ? [input.path] : []));
    const seen = new Set<string>();
    const all = [...opened, ...(listed?.paths ?? [])].filter((path) => {
      const key = pathKey(path);
      return !seen.has(key) && Boolean(seen.add(key));
    });
    const found =
      name.trim() === "" ? all.slice(0, LIMIT) : rankFiles(name, all, root).slice(0, LIMIT);
    const items = found.map((path) => {
      const icon = fileIcon(path);
      const folder = relativeTo(parentOf(path), root);
      const inside = root !== null && isInside(path, root) && folder !== parentOf(path);
      return {
        label: baseName(path),
        detail: inside || root === null ? folder : isInside(path, root) ? "" : folder,
        icon,
        run: () => openFile(path, line ? { line: Number(line) } : {}),
      };
    });
    const empty =
      root === null ? "Open a folder first" : listed ? "No file matches" : "Listing files";
    return { items, empty };
  }, [on, recent, listed, name, line, root]);
}

/** Names count more than folders. */
export function rankFiles(text: string, paths: string[], root: string | null): string[] {
  const byName = fuzzyFilter(text, paths, baseName);
  const seen = new Set(byName);
  const others = paths.filter((path) => !seen.has(path));
  const byPath = fuzzyFilter(text.replaceAll("\\", "/"), others, (path) => relativeTo(path, root));
  return [...byName, ...byPath];
}
