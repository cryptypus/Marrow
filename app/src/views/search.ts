/** Searching the project, and replacing what was found. */
import { create } from "zustand";

import { dirtyDocuments, modelOf, openDocument } from "../documents/documents";
import { applyEdits, type TextChange } from "../documents/edits";
import { type FileMatches, host, messageOf, nextId, type SearchScope } from "../host/bridge";
import { projectRoot } from "../stores/project";
import { setting } from "../stores/settings";
import { activePatterns, excluder, globToRegExp, typedPatterns } from "../utils/globs";
import { isInside, pathKey, relativeTo } from "../utils/paths";

const MAX_RESULTS = 20_000;
const MAX_FILE_SIZE = 20 * 1024 * 1024;

/** What Quick Open looks through. */
export function fileScope(folder: string): SearchScope {
  return {
    folder,
    includes: [],
    excludes: [
      ...activePatterns(setting("files.exclude")),
      ...activePatterns(setting("search.exclude")),
    ],
    useIgnoreFiles: setting("search.useIgnoreFiles"),
    followLinks: false,
  };
}

export interface Query {
  text: string;
  isRegex: boolean;
  matchCase: boolean;
  wholeWord: boolean;
  include: string;
  exclude: string;
}

interface SearchState extends Query {
  replacement: string;
  replacing: boolean;
  /** Shows the fields for files. */
  details: boolean;
  results: FileMatches[];
  /** The query that the results are for. */
  shownFor: Query | undefined;
  running: boolean;
  /** Stopped at the limit. */
  limited: boolean;
  problem: string | undefined;
}

export const useSearch = create<SearchState>()(() => ({
  text: "",
  isRegex: false,
  matchCase: false,
  wholeWord: false,
  include: "",
  exclude: "",
  replacement: "",
  replacing: false,
  details: false,
  results: [],
  shownFor: undefined,
  running: false,
  limited: false,
  problem: undefined,
}));

let running: number | undefined;

export function stopSearch() {
  if (running !== undefined) void host.cancelSearch(running);
  running = undefined;
  useSearch.setState({ running: false });
}

export async function search() {
  stopSearch();
  const folder = projectRoot();
  const { text, isRegex, matchCase, wholeWord, include, exclude } = useSearch.getState();
  const query = { text, isRegex, matchCase, wholeWord, include, exclude };
  if (text === "" || folder === null) {
    useSearch.setState({ results: [], shownFor: undefined, problem: undefined, limited: false });
    return;
  }
  const id = nextId();
  running = id;
  const base = fileScope(folder);
  const scope = {
    ...base,
    includes: typedPatterns(include),
    excludes: [...base.excludes, ...typedPatterns(exclude)],
  };
  // Drawing after every file would be slower than the search.
  let found: FileMatches[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const show = () => {
    clearTimeout(timer);
    timer = undefined;
    if (running === id) useSearch.setState({ results: found, shownFor: query });
  };
  useSearch.setState({ running: true, problem: undefined, limited: false });
  try {
    const limited = await host.searchText(
      id,
      scope,
      {
        pattern: text,
        isRegex,
        wholeWord,
        matchCase,
        multiline: isRegex && /\\n|\\s|\[\^/.test(text),
        maxResults: MAX_RESULTS,
        maxFileSize: MAX_FILE_SIZE,
      },
      (file) => {
        found = [...found, file];
        timer ??= setTimeout(show, 80);
      },
    );
    if (running !== id) return;
    // Unsaved text counts, not what is on the disk.
    found = withUnsaved(found, query, folder);
    useSearch.setState({ limited });
  } catch (error) {
    if (running === id) useSearch.setState({ problem: messageOf(error) });
  } finally {
    if (running === id) {
      show();
      running = undefined;
      useSearch.setState({ running: false });
    }
  }
}

function withUnsaved(found: FileMatches[], query: Query, folder: string): FileMatches[] {
  const isExcluded = excluder(
    { ...setting("files.exclude"), ...setting("search.exclude") },
    folder,
  );
  const includes = typedPatterns(query.include).map(globToRegExp);
  const excludes = typedPatterns(query.exclude).map(globToRegExp);
  let files = found;
  for (const { id, input } of dirtyDocuments()) {
    const model = modelOf(id);
    if (input.type !== "file" || !model || !isInside(input.path, folder)) continue;
    const { path } = input;
    const relative = relativeTo(path, folder);
    files = files.filter((file) => pathKey(file.path) !== pathKey(path));
    if (isExcluded(path) || excludes.some((one) => one.test(relative))) continue;
    if (includes.length > 0 && !includes.some((one) => one.test(relative))) continue;
    const matches = matchesInModel(model, query);
    if (matches.length > 0) files = [...files, { path, matches }];
  }
  return files;
}

type Model = NonNullable<ReturnType<typeof modelOf>>;
const SEPARATORS = "`~!@#$%^&*()-=+[{]}\\|;:'\",.<>/?";

const findIn = (model: Model, { text, isRegex, matchCase, wholeWord }: Query, captures: boolean) =>
  model.findMatches(text, false, isRegex, matchCase, wholeWord ? SEPARATORS : null, captures);

function matchesInModel(model: Model, query: Query): FileMatches["matches"] {
  return findIn(model, query, false).map(({ range }) => ({
    line: range.startLineNumber - 1,
    text: model.getValueInRange({
      ...range,
      startColumn: 1,
      endColumn: model.getLineMaxColumn(range.endLineNumber),
    }),
    ranges: [
      [0, range.startColumn - 1, range.endLineNumber - range.startLineNumber, range.endColumn - 1],
    ],
  }));
}

/** The replacement for one match, with `$1`, `$&` and `\n` filled in for regular expressions. */
export function expand(replacement: string, groups: string[], isRegex: boolean): string {
  if (!isRegex) return replacement;
  return replacement.replaceAll(/\\([\\nt])|\$(\$|&|\d{1,2})/g, (whole, escape, reference) => {
    if (escape) return escape === "n" ? "\n" : escape === "t" ? "\t" : "\\";
    if (reference === "$") return "$";
    return groups[reference === "&" ? 0 : Number(reference)] ?? whole;
  });
}

/**
 * Replaces in some of the files found. The files are opened and changed there, so nothing is
 * written until they are saved, and everything can be undone. Each file is searched again,
 * because it may have changed since. Resolves to how many places changed.
 */
export async function replaceIn(files: FileMatches[], only?: { line: number; column: number }) {
  const { replacement, shownFor } = useSearch.getState();
  if (!shownFor) return 0;
  const changes: TextChange[] = [];
  const versions: Record<string, number> = {};
  for (const { path } of files) {
    const model = await openDocument({ type: "file", path });
    if (!model) throw new Error(`${path} could not be opened, so nothing was replaced.`);
    versions[path] = model.getVersionId();
    for (const { range, matches } of findIn(model, shownFor, true)) {
      const isWanted =
        !only || (range.startLineNumber === only.line + 1 && range.startColumn === only.column + 1);
      if (!isWanted) continue;
      changes.push({ path, range, text: expand(replacement, matches ?? [], shownFor.isRegex) });
    }
  }
  if (changes.length > 0) {
    await applyEdits("search", changes, { label: `Replace “${shownFor.text}”`, versions });
  }
  return changes.length;
}
