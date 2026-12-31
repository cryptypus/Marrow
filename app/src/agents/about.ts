/** What an AI action is about: its name, and what goes along to the model. */
import { describe } from "../debug/marks";
import { currentSession } from "../debug/store";
import { documentOf, openDocument } from "../documents/documents";
import { activeCodeEditor } from "../editors/active";
import { type Symbol, symbolsOf } from "../editors/internals";
import type { monaco } from "../editors/monaco";
import type { Change } from "../git/parse";
import { git, gitOk, pathInProject, useGit } from "../git/store";
import { agentHost, type SentAlong } from "../host/agents";
import { textOfVersion } from "../live/history";
import type { Places, Problem } from "../menus/places";
import { type Marker, useProblems } from "../panels/markers";
import { projectRoot } from "../stores/project";
import { terminalText, useTerminals } from "../terminals/terminals";
import { relativeTo, samePath } from "../utils/paths";
import { useSearch } from "../views/search";
import type { Clicked, Spot } from "./actionList";
import { blockAt } from "./blocks";
import { LONGEST } from "./context";

export interface About {
  /** How it is called in a wish. */
  it: string;
  context: SentAlong[];
  /** Files that models may not see. */
  left: string[];
  /** The text that an edit is for. */
  target?: { path: string | undefined; range: monaco.IRange };
  /** The name that was clicked. */
  cursor?: monaco.IPosition;
}

/** Lines before and after a place that go along with it. */
const NEAR = 40;
const TERMINAL_LINES = 120;
/** A model reads the rest itself. */
const MOST_FILES = 8;
const MOST_LINES = 300;

export const nameOf = (path: string) => relativeTo(path, projectRoot()).replaceAll("\\", "/");
const cut = (text: string, most = LONGEST) =>
  text.length > most ? `${text.slice(0, most)}\n[cut, there is more]` : text;
const span = (name: string, from: number, to: number) =>
  from === to ? `${name}:${from}` : `${name}:${from}-${to}`;

type Loose = Omit<About, "left">;

function here() {
  const model = activeCodeEditor()?.getModel();
  const input = model ? documentOf(model)?.input : undefined;
  if (!model || !input) return undefined;
  const path = input.type === "file" ? input.path : undefined;
  return { model, path, name: path === undefined ? "the text" : nameOf(path) };
}

function piece(
  model: monaco.editor.ITextModel,
  path: string | undefined,
  [from, to]: [number, number],
): SentAlong {
  const [first, last] = [Math.max(1, from), Math.min(model.getLineCount(), to)];
  const name = path === undefined ? "the text" : nameOf(path);
  const lines = model.getLinesContent().slice(first - 1, last);
  return {
    label: span(name, first, last),
    path: path === undefined ? null : name,
    text: cut(lines.join("\n")),
  };
}

/** The smallest thing with a name around a place, and whether the place is on its name. */
function symbolAt(symbols: Symbol[], line: number, column: number): Symbol | undefined {
  const isIn = ({ startLineNumber, startColumn, endLineNumber, endColumn }: monaco.IRange) =>
    (startLineNumber < line || (startLineNumber === line && startColumn <= column)) &&
    (line < endLineNumber || (endLineNumber === line && column <= endColumn));
  const around = symbols.find(({ range }) => isIn(range));
  return around && (symbolAt(around.children ?? [], line, column) ?? around);
}

async function inEditor(at: Places["editor"], spot: Spot): Promise<Loose> {
  const found = here();
  const editor = activeCodeEditor();
  if (!found || !editor) throw new Error("No text is open.");
  const { model, path, name } = found;
  if (spot === "problem" && at.problem) return aboutProblem(at.problem);
  const selection = editor.getSelection();
  if (spot === "selection" && selection && !selection.isEmpty()) {
    const { startLineNumber: from, endLineNumber, endColumn } = selection;
    // A selection of whole lines ends at the beginning of the next one.
    const to = endColumn === 1 && endLineNumber > from ? endLineNumber - 1 : endLineNumber;
    const own = { ...piece(model, path, [from, to]), text: cut(model.getValueInRange(selection)) };
    const around = piece(model, path, [from - NEAR, to + NEAR]);
    return {
      it: own.label,
      context: around.text === own.text ? [own] : [own, around],
      target: { path, range: selection },
    };
  }
  if (spot === "symbol" && at.word !== undefined) {
    const { lineNumber: line, column } = selection?.getPosition() ?? { lineNumber: 1, column: 1 };
    // Without a language server the indentation has to do.
    const symbol = symbolAt(await symbolsOf(model).catch(() => []), line, column);
    const range: [number, number] = symbol
      ? [symbol.range.startLineNumber, symbol.range.endLineNumber]
      : blockAt(model.getLinesContent(), line);
    const own = piece(model, path, range);
    const target = {
      startLineNumber: range[0],
      startColumn: 1,
      endLineNumber: range[1],
      endColumn: model.getLineMaxColumn(range[1]),
    };
    return {
      it: `${at.word} in ${name}:${line}`,
      context: [own, piece(model, path, [line - NEAR, line + NEAR])].filter(
        (one, index, all) => all.findIndex(({ label }) => label === one.label) === index,
      ),
      target: { path, range: target },
      cursor: { lineNumber: line, column },
    };
  }
  const { line } = at;
  return {
    it: name,
    context: [{ label: name, path: path === undefined ? null : name, text: cut(model.getValue()) }],
    target: {
      path,
      range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 },
    },
  };
}

async function aboutProblem({ path, line, message }: Problem): Promise<Loose> {
  const model = await openDocument({ type: "file", path });
  const name = nameOf(path);
  const place = { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 2 };
  return {
    it: `${name}:${line}: ${message}`,
    context: [
      { label: "The problem", path: name, text: `${name}:${line}: ${message}` },
      ...(model ? [piece(model, path, [line - NEAR, line + NEAR])] : []),
    ],
    target: { path, range: place },
  };
}

/** Two messages of one kind differ in names and numbers. */
export const kindOf = (message: string) =>
  message.replaceAll(/(['"`‘“]).*?['"`’”]/g, "‘’").replaceAll(/\d+/g, "0");

const codeOf = ({ code }: Marker) => (typeof code === "object" ? code.value : code);

/** The problems of the same kind in the whole project, this one too. */
export function similarTo({ path, line, message }: Problem) {
  const all = useProblems
    .getState()
    .files.filter(({ uri }) => uri.scheme === "file")
    .flatMap((file) => file.markers.map((marker) => ({ path: file.path, marker })));
  const own = all.find(
    (one) =>
      samePath(one.path, path) &&
      one.marker.startLineNumber === line &&
      one.marker.message === message,
  );
  const code = own && codeOf(own.marker);
  return all.filter(({ marker }) =>
    code
      ? codeOf(marker) === code && marker.source === own.marker.source
      : kindOf(marker.message) === kindOf(message),
  );
}

export async function aboutSimilar(problem: Problem): Promise<About> {
  const lines = new Map<string, string[]>();
  for (const { path, marker } of similarTo(problem)) {
    const name = nameOf(path);
    const line = `${name}:${marker.startLineNumber}: ${marker.message}`;
    lines.set(name, [...(lines.get(name) ?? []), line]);
  }
  const count = [...lines.values()].flat().length;
  return keepSecrets({
    it: count > 1 ? `“${problem.message}”, ${count} in all` : `“${problem.message}”`,
    context: [...lines].map(([name, text]) => ({
      label: `Problems in ${name}`,
      path: name,
      text: cut(text.slice(0, MOST_LINES).join("\n")),
    })),
  });
}

async function aboutFiles(paths: string[], isFolder: boolean): Promise<Loose> {
  const names = paths.map((path) => nameOf(path) || ".");
  const it = names[0] === "." ? "this project" : names.join(", ");
  if (isFolder) return { it, context: [{ label: it, path: null, text: names.join("\n") }] };
  const context = await Promise.all(
    paths.slice(0, MOST_FILES).map(async (path): Promise<SentAlong> => {
      const name = nameOf(path);
      const model = await openDocument({ type: "file", path }).catch(() => undefined);
      const text = model ? cut(model.getValue()) : "[This is no text.]";
      return { label: name, path: name, text };
    }),
  );
  return { it, context };
}

/** What changed, for each file, so that a secret one can be left out. */
async function aboutChanges(changes: Change[]): Promise<Loose> {
  const files = await Promise.all(
    changes.slice(0, MOST_LINES).map(async (change): Promise<SentAlong> => {
      const path = pathInProject(change);
      const name = nameOf(path);
      if (change.kind === "untracked" || change.kind === "conflict") {
        const [file] = (await aboutFiles([path], false)).context;
        return { ...file!, label: change.kind === "untracked" ? `${name}, new` : name };
      }
      const which = change.staged ? ["--cached"] : [];
      const { stdout } = await git(["diff", ...which, "--", change.path]);
      return { label: `Changes in ${name}`, path: name, text: cut(stdout) };
    }),
  );
  const [first] = changes;
  const it = changes.length === 1 && first ? nameOf(pathInProject(first)) : "these changes";
  return { it, context: files };
}

async function aboutCommit({ hash, title }: Places["git.commit"]): Promise<Loose> {
  const list = await gitOk(["show", "--format=", "--name-only", "-z", "--first-parent", hash]);
  const paths = list.split("\0").filter((path) => path.trim() !== "");
  const words = await gitOk(["show", "--no-patch", "--format=%B", hash]);
  const files = await Promise.all(
    paths.slice(0, 50).map(async (path): Promise<SentAlong> => {
      const text = await gitOk(["show", "--format=", "--first-parent", hash, "--", `:/${path}`]);
      const name = nameOf(pathInProject({ path }));
      return { label: `Changes in ${name}`, path: name, text: cut(text, LONGEST / 4) };
    }),
  );
  const more = paths.slice(50).map((path) => path);
  return {
    it: `the commit “${title}”`,
    context: [
      { label: `Commit ${hash.slice(0, 7)}`, path: null, text: words.trim() },
      ...files,
      ...(more.length > 0
        ? [{ label: "More files", path: null, text: more.slice(0, MOST_LINES).join("\n") }]
        : []),
    ],
  };
}

async function aboutResults(at: Places["search.result"]): Promise<Loose> {
  const { results, shownFor } = useSearch.getState();
  const context = results.map(({ path, matches }): SentAlong => {
    const name = nameOf(path);
    const lines = matches.map(({ line, text }) => `${name}:${line + 1}: ${text.slice(0, 300)}`);
    return { label: `Found in ${name}`, path: name, text: cut(lines.join("\n"), LONGEST / 4) };
  });
  const [own] = at.line === undefined ? [] : (await aboutProblemLine(at.path, at.line)).context;
  return {
    it: `what the search for “${shownFor?.text ?? ""}” found`,
    context: [...(own ? [own] : []), ...context.slice(0, 200)],
  };
}

async function aboutProblemLine(path: string, line: number): Promise<Loose> {
  const model = await openDocument({ type: "file", path });
  return { it: "", context: model ? [piece(model, path, [line - NEAR / 2, line + NEAR / 2])] : [] };
}

const MOST_FRAMES = 30;
const MOST_VALUES = 100;
const LONGEST_VALUE = 300;

/** Where the program is paused: the calls, the values there, and the code around it. */
async function pausedHere(): Promise<SentAlong[]> {
  const session = currentSession();
  const { frame } = session ?? {};
  if (session?.state !== "paused" || !frame) return [];
  const calls = session.frames
    .slice(0, MOST_FRAMES)
    .map(({ name, source, line }) => `${name} ${source?.path ? nameOf(source.path) : "?"}:${line}`);
  const scopes = (await session.scopes(frame.id)).filter(({ expensive }) => expensive !== true);
  const inside = await Promise.all(
    scopes.map(async ({ name, variablesReference }) =>
      (await session.variables(variablesReference))
        .slice(0, MOST_VALUES)
        .map((one) => `${name}: ${one.name} = ${one.value.slice(0, LONGEST_VALUE)}`),
    ),
  );
  const { path } = frame.source ?? {};
  const code = path === undefined ? [] : (await aboutProblemLine(path, frame.line)).context;
  return [
    { label: "Calls", path: null, text: [`Stopped: ${session.why}`, ...calls].join("\n") },
    { label: `Values in ${frame.name}`, path: null, text: cut(inside.flat().join("\n")) },
    ...code,
  ];
}

async function aboutBreakpoint(at: Places["debug.breakpoint"]): Promise<Loose> {
  const taken = currentSession()?.taken.get(at.id);
  const place = `${nameOf(at.path)}:${at.line}`;
  return {
    it: `why the program does or does not stop at ${place} (${describe(at, taken)})`,
    context: [...(await aboutProblemLine(at.path, at.line)).context, ...(await pausedHere())],
  };
}

async function aboutConflict(at: Places["conflict"]): Promise<Loose> {
  const texts = await Promise.all([at.before, at.mine, at.theirs].map(textOfVersion));
  const names = ["before", "mine", `from ${at.by}`];
  return {
    it: `what happened to ${at.path}, which two people changed at the same time`,
    context: texts.flatMap((text, index) =>
      text === undefined
        ? []
        : [{ label: `${at.path}, ${names[index]}`, path: at.path, text: cut(text, LONGEST / 3) }],
    ),
  };
}

async function aboutWork({ id, name, intent }: Places["work"]): Promise<Loose> {
  const { files } = await agentHost.work(id);
  return {
    it: `what ${name} did: ${intent}`,
    context: files.map(({ path, before, after, isBinary }) => ({
      label: path,
      path,
      text: isBinary
        ? "[This is no text.]"
        : cut(`Before:\n${before ?? "[There was none.]"}\n\nAfter:\n${after ?? "[It is gone.]"}`),
    })),
  };
}

function aboutTerminal({ terminal, selected, error }: Places["terminal"], spot: Spot): Loose {
  const name = useTerminals.getState().all[terminal]?.name ?? "";
  const text = selected || terminalText(terminal, TERMINAL_LINES).trim();
  const [first = ""] = (error ?? "").trim().split("\n");
  return {
    it: spot === "failure" && first ? first : `the output of the terminal ${name}`,
    context: text === "" ? [] : [{ label: `Terminal ${name}`, path: null, text: cut(text) }],
  };
}

function loose({ place, at }: Clicked, spot: Spot): Loose | Promise<Loose> {
  switch (place) {
    case "editor":
      return inEditor(at, spot);
    case "editor.lines":
      return inEditor(
        {
          ...at,
          hasSelection: false,
          word: undefined,
          isReadOnly: false,
          problem: undefined,
          knows: new Set(),
        },
        "space",
      );
    case "tab":
      return aboutFiles("path" in at.tab.input ? [at.tab.input.path] : [], false);
    case "explorer.file":
      return aboutFiles(at.paths, false);
    case "explorer.many":
    case "explorer.folder":
    case "explorer.empty":
      return aboutFiles(at.paths, true);
    case "terminal":
      return aboutTerminal(at, spot);
    case "editor.change": {
      const own = useGit
        .getState()
        .status?.changes.filter((one) => samePath(pathInProject(one), at.path));
      return aboutChanges(own ?? []);
    }
    case "git.change":
      return aboutChanges(at.changes);
    case "git.commit":
      return aboutCommit(at);
    case "search.result":
      return aboutResults(at);
    case "debug.variable": {
      const { name, value, evaluateName } = at.variable;
      const it = `why ${evaluateName ?? name} is ${value.slice(0, LONGEST_VALUE)}`;
      return pausedHere().then((context) => ({ it, context }));
    }
    case "debug.watch":
      return pausedHere().then((context) => ({ it: `why ${at.text} has its value`, context }));
    case "debug.frame": {
      const why = currentSession()?.why ?? "paused";
      const it = `why the program is in ${at.name} at line ${at.line} (${why})`;
      return pausedHere().then((context) => ({ it, context }));
    }
    case "debug.breakpoint":
      return aboutBreakpoint(at);
    case "problem":
      return aboutProblem(at);
    case "conflict":
      return aboutConflict(at);
    case "agent":
      return {
        it: `the agent ${at.name}`,
        context: [{ label: at.name, path: null, text: `${at.name}: ${at.mood}, ${at.doing}` }],
      };
    case "task":
      return {
        it: `task ${at.number}, “${at.title}”`,
        context: [
          {
            label: `Task ${at.number}`,
            path: null,
            text: [at.title, at.detail, ...at.paths, ...at.notes].filter(Boolean).join("\n"),
          },
        ],
      };
    case "work":
      return aboutWork(at);
    default:
      return { it: "this", context: [] };
  }
}

/** Takes out what models may not see. The Rust side refuses it too. */
async function keepSecrets(about: Loose): Promise<About> {
  const paths = [...new Set(about.context.flatMap(({ path }) => path ?? []))];
  if (paths.length === 0) return { ...about, left: [] };
  const allowed = new Set(await agentHost.allowed(paths));
  const left = paths.filter((path) => !allowed.has(path));
  const context = about.context.filter(({ path }) => path === null || allowed.has(path));
  if (left.length > 0 && context.length === 0) {
    throw new Error(`Models may not see ${left.join(", ")}.`);
  }
  return { ...about, context, left };
}

export const aboutOf = async (clicked: Clicked, spot: Spot) =>
  keepSecrets(await loose(clicked, spot));
