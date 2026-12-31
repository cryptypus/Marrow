import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  type LucideIcon,
  Regex,
  Replace,
  ReplaceAll,
  RotateCw,
  WholeWord,
  X,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { IconButton } from "../components/IconButton";
import type { ViewProps } from "../components/Sidebar";
import { Tree, type TreeRow, useTreeSelection } from "../components/Tree";
import type { FileMatches } from "../host/bridge";
import { openFile } from "../stores/files";
import { confirmDone, run } from "../stores/notifications";
import { ask } from "../stores/overlay";
import { useProject } from "../stores/project";
import { fileIcon } from "../utils/fileIcons";
import { baseName, parentOf, relativeTo } from "../utils/paths";
import { menuFor } from "../menus/registry";
import { replaceIn, search, stopSearch, useSearch } from "./search";

const DELAY_MS = 250;

type Hit = { file: FileMatches; at?: { line: number; column: number; end: [number, number] } };

/** Finds text in the whole project, and replaces it. */
const replace = (chosen: FileMatches[], at?: Hit["at"]) =>
  run(async () => {
    const changed = await replaceIn(chosen, at);
    confirmDone(changed === 1 ? "Replaced 1 match" : `Replaced ${changed} matches`);
    await search();
  });

export function SearchView({ tools }: ViewProps) {
  const state = useSearch();
  const { text, isRegex, matchCase, wholeWord, include, exclude, results, shownFor } = state;
  const root = useProject((project) => project.root);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const selection = useTreeSelection();

  useEffect(() => {
    // Results of the same search are still there when the view is shown again.
    const same =
      shownFor?.text === text &&
      shownFor.isRegex === isRegex &&
      shownFor.matchCase === matchCase &&
      shownFor.wholeWord === wholeWord &&
      shownFor.include === include &&
      shownFor.exclude === exclude;
    if (same) return;
    const timer = setTimeout(() => {
      setDismissed(new Set());
      void search();
    }, DELAY_MS);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-deps, react/exhaustive-effect-dependencies -- the results do not start a search
  }, [text, isRegex, matchCase, wholeWord, include, exclude]);

  const { rows, hits, count, files } = useMemo(() => {
    const all: TreeRow[] = [];
    const found = new Map<string, Hit>();
    let total = 0;
    const shown = results
      .filter(({ path }) => !dismissed.has(path))
      .toSorted((a, b) => a.path.localeCompare(b.path));
    for (const file of shown) {
      const { path, matches } = file;
      const icon = fileIcon(path);
      const isOpen = !collapsed.has(path);
      const places = matches.flatMap((match, index) =>
        match.ranges.map((range, position) => ({
          id: `${path}:${index}:${position}`,
          line: match.line + range[0],
          range,
          text: match.text,
        })),
      );
      total += places.length;
      found.set(path, { file });
      const folder = relativeTo(parentOf(path), root);
      all.push({
        id: path,
        depth: 0,
        label: baseName(path),
        detail: folder === parentOf(path) ? "" : folder,
        icon,
        title: path,
        expanded: isOpen,
        badge: String(places.length),
        actions: [
          ...(state.replacing
            ? [{ label: "Replace in this file", icon: ReplaceAll, run: () => replace([file]) }]
            : []),
          {
            label: "Dismiss",
            icon: X,
            run: () => setDismissed((old) => new Set([...old, path])),
          },
        ],
      });
      if (!isOpen) continue;
      for (const { id, line, range, text: words } of places) {
        const [first, start, last, end] = range;
        const at = { line, column: start, end: [line + last - first, end] as [number, number] };
        found.set(id, { file, at });
        const row = words.split(/\r?\n/)[first] ?? "";
        all.push({
          id,
          depth: 1,
          label: row.trim(),
          content: (
            <Found text={row} start={start} end={last > first ? row.length : end}>
              {state.replacing && state.replacement}
            </Found>
          ),
          title: `Line ${line + 1}`,
          ...(state.replacing
            ? {
                actions: [{ label: "Replace", icon: Replace, run: () => replace([file], at) }],
              }
            : {}),
        });
      }
    }
    return { rows: all, hits: found, count: total, files: shown };
  }, [results, collapsed, dismissed, root, state.replacing, state.replacement]);

  const replaceEverything = () =>
    run(async () => {
      const { replacement } = useSearch.getState();
      const places = `${count} ${count === 1 ? "match" : "matches"}`;
      const where = `${files.length} ${files.length === 1 ? "file" : "files"}`;
      const message = replacement === "" ? "They are removed." : `They become “${replacement}”.`;
      const note = "The files open with the changes, not saved yet.";
      const choice = await ask(`Replace ${places} in ${where}?`, `${message} ${note}`, [
        { id: "replace", label: "Replace", primary: true },
      ]);
      if (choice) replace(files);
    });

  const toggle = ({ id }: TreeRow) =>
    setCollapsed((old) =>
      old.has(id) ? new Set([...old].filter((one) => one !== id)) : new Set([...old, id]),
    );

  const open = (row: TreeRow, keep: boolean) => {
    const hit = hits.get(row.id);
    if (!hit?.at) return;
    const { line, column, end } = hit.at;
    openFile(hit.file.path, {
      range: {
        startLineNumber: line + 1,
        startColumn: column + 1,
        endLineNumber: end[0] + 1,
        endColumn: end[1] + 1,
      },
      preview: !keep,
      focus: keep,
    });
  };

  if (root === null) return <p className="px-5 pt-1 text-secondary">No folder is open.</p>;
  return (
    <>
      {tools &&
        createPortal(
          <>
            <IconButton
              label="Search again"
              icon={RotateCw}
              onClick={() => void search()}
              disabled={text === ""}
            />
            <IconButton
              label="Files to search"
              icon={Ellipsis}
              pressed={state.details}
              onClick={() => useSearch.setState({ details: !state.details })}
            />
          </>,
          tools,
        )}
      <div className="flex flex-none gap-1 pr-3 pb-2 pl-1.5">
        <button
          type="button"
          aria-label="Replace"
          aria-expanded={state.replacing}
          className="grid w-4 flex-none place-items-center rounded-[3px] text-secondary hover:bg-hover hover:text-primary"
          onClick={() => useSearch.setState({ replacing: !state.replacing })}
        >
          {state.replacing ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <div className="min-w-0 flex-1 space-y-1.5">
          <Field
            label="Search"
            value={text}
            autofocus
            onChange={(value) => useSearch.setState({ text: value })}
            onEnter={() => void search()}
          >
            <Option
              label="Match case"
              icon={CaseSensitive}
              on={matchCase}
              toggle={() => useSearch.setState({ matchCase: !matchCase })}
            />
            <Option
              label="Match whole word"
              icon={WholeWord}
              on={wholeWord}
              toggle={() => useSearch.setState({ wholeWord: !wholeWord })}
            />
            <Option
              label="Use regular expression"
              icon={Regex}
              on={isRegex}
              toggle={() => useSearch.setState({ isRegex: !isRegex })}
            />
          </Field>
          {state.replacing && (
            <div className="flex gap-1">
              <Field
                label="Replace"
                value={state.replacement}
                onChange={(value) => useSearch.setState({ replacement: value })}
              />
              <IconButton
                label="Replace all"
                icon={ReplaceAll}
                disabled={count === 0 || state.running}
                onClick={replaceEverything}
              />
            </div>
          )}
          {state.details && (
            <>
              <Field
                label="Files to include"
                placeholder="Include, such as src, *.ts"
                value={include}
                onChange={(value) => useSearch.setState({ include: value })}
              />
              <Field
                label="Files to leave out"
                placeholder="Leave out, such as *.test.ts"
                value={exclude}
                onChange={(value) => useSearch.setState({ exclude: value })}
              />
            </>
          )}
        </div>
      </div>
      {state.problem && (
        <p role="alert" className="px-5 pb-1 text-critical wrap-anywhere select-text">
          {state.problem}
        </p>
      )}
      {text !== "" && shownFor && !state.problem && (
        <output className="flex flex-none items-center gap-2 px-5 pb-1 text-xs text-secondary">
          {count === 0
            ? state.running
              ? "Searching"
              : "No results. Ignored files are not searched."
            : `${count} in ${files.length} ${files.length === 1 ? "file" : "files"}${state.limited ? ", stopped at the limit" : ""}`}
          {state.running && (
            <button type="button" className="hover:text-primary" onClick={stopSearch}>
              Stop
            </button>
          )}
        </output>
      )}
      {rows.length > 0 && (
        <Tree
          label="Results"
          rows={rows}
          {...selection}
          onOpen={open}
          onToggle={toggle}
          menu={(row) => {
            const hit = row && hits.get(row.id);
            return hit
              ? menuFor("search.result", {
                  path: hit.file.path,
                  text: row.label,
                  line: hit.at && hit.at.line + 1,
                })
              : [];
          }}
        />
      )}
    </>
  );
}

/** Longer lines are cut around what was found. */
const BEFORE = 24;

function Found(props: { text: string; start: number; end: number; children: ReactNode }) {
  const { text, start, end, children } = props;
  const indent = text.length - text.trimStart().length;
  const from = Math.max(Math.min(indent, start), start - BEFORE);
  return (
    <span className="data">
      {from > indent && "…"}
      {text.slice(from, start)}
      <mark className={`text-primary ${children ? "bg-critical/20 line-through" : "bg-medium/30"}`}>
        {text.slice(start, end)}
      </mark>
      {children && <ins className="bg-added/25 no-underline">{children}</ins>}
      {text.slice(end, end + 200)}
    </span>
  );
}

interface FieldProps {
  label: string;
  placeholder?: string;
  value: string;
  autofocus?: boolean;
  onChange: (value: string) => void;
  onEnter?: () => void;
  children?: ReactNode;
}

function Field({ label, placeholder, value, autofocus, onChange, onEnter, children }: FieldProps) {
  return (
    <div className="relative min-w-0 flex-1">
      <input
        aria-label={label}
        placeholder={placeholder ?? label}
        spellCheck={false}
        {...(autofocus ? { "data-autofocus": true } : {})}
        className={`field w-full bg-editor ${children ? "pr-[74px]" : ""}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event: KeyboardEvent) => event.key === "Enter" && onEnter?.()}
      />
      {children && <div className="absolute inset-y-0 right-1 flex items-center">{children}</div>}
    </div>
  );
}

interface OptionProps {
  label: string;
  icon: LucideIcon;
  on: boolean;
  toggle: () => void;
}

const Option = ({ label, icon, on, toggle }: OptionProps) => (
  <span className="*:size-[22px]">
    <IconButton label={label} icon={icon} pressed={on} onClick={toggle} />
  </span>
);
