/** What is debugged in this window: sessions, breakpoints, watched expressions and the console. */
import { create } from "zustand";

import { activeCodeEditor } from "../editors/active";
import { host, messageOf, nextId } from "../host/bridge";
import { activePath } from "../stores/editors";
import { openFile, saveAll } from "../stores/files";
import { inform, notify } from "../stores/notifications";
import { log } from "../stores/output";
import { ask, pick } from "../stores/overlay";
import { projectRoot, stateFolder, useProject } from "../stores/project";
import { isTrusted, rememberTrust } from "../stores/session";
import { setting } from "../stores/settings";
import { useShell } from "../stores/shell";
import { defaultShell, startDebugTerminal } from "../terminals/terminals";
import { join, samePath } from "../utils/paths";
import { type Breakpoint, parseBreakpoints } from "./breakpoints";
import {
  type Choice,
  fillIn,
  forSystem,
  fromCargo,
  fromFile,
  kindOf,
  launchFile,
  readLaunch,
  type RunConfig,
  toLaunch,
} from "./configs";
import type { Transport } from "./connection";
import type { StackFrame } from "./dap";
import { type Said, Session } from "./session";
import { readTasks, type Task, taskNamed } from "./tasks";

const MOST_LINES = 5_000;
const LONGEST_LINE = 10_000;
const SAVE_MS = 300;

export interface ConsoleLine extends Said {
  number: number;
}
export interface Watch {
  id: number;
  text: string;
}

interface DebugState {
  breakpoints: Breakpoint[];
  watches: Watch[];
  /** Only those that have not ended. */
  sessions: Session[];
  current: number | undefined;
  /** Counts changes inside the sessions, which are not copied for each. */
  revision: number;
  lines: ConsoleLine[];
  choices: Choice[];
  /** The name of what starts next. */
  chosen: string | undefined;
  /** What is wrong with `launch.json`. */
  problems: string[];
  /** What happens before the program starts. */
  busy: string | undefined;
}

export const useDebug = create<DebugState>()(() => ({
  breakpoints: [],
  watches: [],
  sessions: [],
  current: undefined,
  revision: 0,
  lines: [],
  choices: [],
  chosen: undefined,
  problems: [],
  busy: undefined,
}));

export const currentSession = (): Session | undefined => {
  const { sessions, current } = useDebug.getState();
  return sessions.find(({ id }) => id === current);
};

/** For the conditions of shortcuts, in VS Code's words. */
export function debugState() {
  switch (currentSession()?.state) {
    case "paused":
      return "stopped";
    case "running":
      return "running";
    case "starting":
      return "initializing";
    default:
      return "inactive";
  }
}

// The console

let waiting: ConsoleLine[] = [];
let frame = 0;
let lastLine = 0;
// oxlint-disable-next-line no-control-regex -- colours and the like, which mean nothing here
const ESCAPES = /\u001b(?:\[[\d;?]*[a-zA-Z]|\][^\u0007]*\u0007)/g;

function flush() {
  frame = 0;
  const more = waiting;
  waiting = [];
  useDebug.setState(({ lines }) => {
    const next = [...lines];
    for (const one of more) {
      const last = next.at(-1);
      // The rest of a line that came in parts.
      if (
        last &&
        last.kind === one.kind &&
        !last.text.endsWith("\n") &&
        last.text.length < LONGEST_LINE
      ) {
        next[next.length - 1] = { ...last, text: last.text + one.text };
      } else next.push(one);
    }
    return { lines: next.slice(-MOST_LINES) };
  });
}

export function say({ text, ...said }: Said) {
  // One row for each line, so that a long text costs no more than what is seen of it.
  for (const line of text.replaceAll(ESCAPES, "").match(/[^\n]*\n|[^\n]+/g) ?? []) {
    lastLine += 1;
    const isLong = line.length > LONGEST_LINE;
    waiting.push({
      ...said,
      text: isLong ? `${line.slice(0, LONGEST_LINE)}…\n` : line,
      number: lastLine,
    });
  }
  // Older ones would be dropped anyway.
  if (waiting.length > MOST_LINES) waiting.splice(0, waiting.length - MOST_LINES);
  frame ||= requestAnimationFrame(flush);
}
const note = (text: string) => say({ kind: "note", text: `${text}\n` });

export const clearConsole = () => useDebug.setState({ lines: [] });

/** Evaluates a line where the program is paused. */
export async function evaluateLine(text: string) {
  say({ kind: "input", text: `${text}\n` });
  const session = currentSession();
  if (session?.state !== "paused") {
    say({ kind: "error", text: "The program has to be paused for this.\n" });
    return;
  }
  try {
    const { result } = await session.evaluate(text, "repl");
    say({ kind: "result", text: `${result.trimEnd()}\n` });
    // It may have changed something.
    session.touch();
  } catch (error) {
    say({ kind: "error", text: `${messageOf(error)}\n` });
  }
}

// Breakpoints and watched expressions, which are kept

const stateFile = () => join(stateFolder(), "debug.json");
let saving: ReturnType<typeof setTimeout> | undefined;
let isLoaded = false;

function save() {
  if (!isLoaded) return;
  saving ??= setTimeout(() => {
    saving = undefined;
    const { breakpoints, watches, chosen } = useDebug.getState();
    const kept = {
      breakpoints: breakpoints.map((one) => ({ ...one, id: undefined })),
      watches: watches.map(({ text }) => text),
      chosen,
    };
    const bytes = new TextEncoder().encode(JSON.stringify(kept));
    host.write(stateFile(), bytes, { create: true, overwrite: true }).catch(console.warn);
  }, SAVE_MS);
}

let lastId = 0;
const newId = () => (lastId += 1);

function setBreakpoints(breakpoints: Breakpoint[], ...paths: string[]) {
  useDebug.setState({ breakpoints });
  save();
  for (const session of useDebug.getState().sessions) {
    for (const path of paths) {
      session.breakpointsChanged(path).catch((error: unknown) => note(messageOf(error)));
    }
  }
}

const own = () => useDebug.getState().breakpoints;
export const breakpointAt = (path: string, line: number) =>
  own().find((one) => one.line === line && samePath(one.path, path));

export type Ask = Pick<Breakpoint, "condition" | "hits" | "log">;

export function addBreakpoint(path: string, line: number, more: Ask = {}) {
  const others = own().filter((one) => one.line !== line || !samePath(one.path, path));
  setBreakpoints([...others, { id: newId(), path, line, isOn: true, ...more }], path);
}

export function removeBreakpoint(id: number) {
  const gone = own().find((one) => one.id === id);
  if (gone)
    setBreakpoints(
      own().filter((one) => one !== gone),
      gone.path,
    );
}

export function toggleBreakpoint(path: string, line: number) {
  const known = breakpointAt(path, line);
  if (known) removeBreakpoint(known.id);
  else addBreakpoint(path, line);
}

export function switchBreakpoint(id: number, isOn: boolean) {
  const known = own().find((one) => one.id === id);
  if (!known) return;
  setBreakpoints(
    own().map((one) => (one === known ? { ...one, isOn } : one)),
    known.path,
  );
}

export function removeAllBreakpoints() {
  setBreakpoints([], ...new Set(own().map(({ path }) => path)));
}

/** The text moved. A debugger knows only the old lines, which are those of the program that runs. */
export function keepMoved(breakpoints: Breakpoint[]) {
  if (breakpoints === own()) return;
  useDebug.setState({ breakpoints });
  save();
}

export function setWatches(watches: Watch[]) {
  useDebug.setState({ watches });
  save();
}
export const watch = (text: string) =>
  setWatches([...useDebug.getState().watches, { id: newId(), text }]);

/** Reads back what is kept for this project. */
export async function startDebugger() {
  if (projectRoot() === null) return;
  try {
    const text = new TextDecoder().decode(await host.read(stateFile()));
    const { breakpoints, watches, chosen } = JSON.parse(text) as Record<string, unknown>;
    useDebug.setState({
      breakpoints: parseBreakpoints(breakpoints).map((one) => ({ ...one, id: newId() })),
      watches: (Array.isArray(watches) ? watches : [])
        .filter((one) => typeof one === "string")
        .map((one) => ({ id: newId(), text: one })),
      chosen: typeof chosen === "string" ? chosen : undefined,
    });
  } catch {
    // Missing or damaged. The worst is that breakpoints have to be set again.
  }
  isLoaded = true;
}

// What can be run

const inEditorFolder = (name: string) => join(projectRoot() ?? "", ".vscode", name);
const readText = async (path: string) => {
  try {
    return new TextDecoder().decode(await host.read(path));
  } catch {
    return "";
  }
};

async function findInProject(root: string): Promise<RunConfig[]> {
  const isWindows = useProject.getState().boot.platform === "win32";
  const found = fromFile(activePath(), root);
  // Even asking Cargo can run code of the project, such as a toolchain it brings.
  if (isTrusted(root) && (await readText(join(root, "Cargo.toml"))) !== "") {
    const args = ["metadata", "--no-deps", "--format-version", "1", "--offline"];
    const output = await host.run({ program: "cargo", args, cwd: root }).catch(() => undefined);
    if (output?.code === 0) found.push(...fromCargo(output.stdout, isWindows));
  }
  return found;
}

export async function readChoices(): Promise<Choice[]> {
  const root = projectRoot();
  if (root === null) return [];
  const { configs, problems } = readLaunch(await readText(inEditorFolder("launch.json")));
  const found = await findInProject(root);
  const names = new Set(configs.map(({ name }) => name));
  const choices: Choice[] = [
    ...configs.map((config) => ({ config, from: "file" as const })),
    ...found
      .filter(({ name }) => !names.has(name))
      .map((config) => ({ config, from: "found" as const })),
  ];
  useDebug.setState({ choices, problems });
  return choices;
}

export function choose(name: string) {
  useDebug.setState({ chosen: name });
  save();
}

/** Opens `launch.json`, and makes it from what was found if there is none. */
export async function editConfigs() {
  if (projectRoot() === null) return;
  const path = inEditorFolder("launch.json");
  if ((await readText(path)).trim() === "") {
    const found = (await readChoices()).map(({ config }) => config);
    await host.write(path, new TextEncoder().encode(launchFile(found)), {
      create: true,
      overwrite: true,
    });
  }
  openFile(path);
}

// Starting

/** A run configuration is code of the project. */
async function mayRun(root: string): Promise<boolean> {
  if (isTrusted(root)) return true;
  const choice = await ask(
    "Do you trust the code in this folder?",
    "Running it can do everything that you can.",
    [{ id: "yes", label: "Trust this folder" }],
  );
  if (!choice) return false;
  await rememberTrust(root);
  return true;
}

async function runTask({ program, args, isShell, cwd, env }: Task, root: string) {
  const line = [program, ...args].join(" ");
  note(`> ${line}`);
  const shell = isShell ? defaultShell() : undefined;
  if (isShell && !shell) throw new Error("There is no shell to run the task in.");
  const how = /powershell|pwsh/i.test(shell?.path ?? "")
    ? ["-NoProfile", "-Command", line]
    : /cmd(?:\.exe)?$/i.test(shell?.path ?? "")
      ? ["/d", "/c", line]
      : ["-c", line];
  const { code, stdout, stderr } = await host.run({
    ...(shell ? { program: shell.path, args: how } : { program, args }),
    cwd: cwd === undefined ? root : /^(?:[a-z]:|\/)/i.test(cwd) ? cwd : join(root, cwd),
    ...(env ? { env } : {}),
  });
  if (stdout !== "") say({ kind: "output", text: `${stdout.trimEnd()}\n` });
  if (stderr !== "") say({ kind: code === 0 ? "note" : "error", text: `${stderr.trimEnd()}\n` });
  if (code !== 0) throw new Error(`“${line}” failed, so nothing was started.`);
}

function connect(program: Parameters<typeof host.startServer>[1]): Transport {
  let port: number | null = null;
  const over = (open: (id: number, listen: Parameters<Transport["open"]>[0]) => Promise<void>) => {
    const id = nextId();
    return {
      open: (listen: Parameters<Transport["open"]>[0]) => open(id, listen),
      send: (json: string) => host.sendToServer(id, json),
      close: () => host.stopServer(id),
    };
  };
  const again = (): Transport => ({
    ...over(async (id, listen) => {
      if (port === null) throw new Error("This debugger takes no second connection.");
      await host.connectToServer(id, port, listen);
    }),
    again,
  });
  return {
    ...over(async (id, listen) => void (port = await host.startServer(id, program, listen))),
    again,
  };
}

function show(place: StackFrame | undefined) {
  const path = place?.source?.path;
  if (path === undefined) return;
  openFile(path, { line: place!.line, column: Math.max(1, place!.column), preview: true });
}

function add(session: Session) {
  useDebug.setState(({ sessions }) => ({
    sessions: [...sessions, session],
    current: session.id,
  }));
}

function changed(session: Session) {
  useDebug.setState(({ sessions, current, revision }) => {
    if (session.state !== "ended") return { revision: revision + 1 };
    const left = sessions.filter((one) => one !== session);
    return {
      revision: revision + 1,
      sessions: left,
      current: current === session.id ? left.at(-1)?.id : current,
    };
  });
}

/** What restarts. */
let last: { config: RunConfig; isDebugging: boolean } | undefined;

async function begin(config: RunConfig, isDebugging: boolean) {
  const root = projectRoot();
  if (root === null || !isTrusted(root)) return;
  last = { config, isDebugging };
  const kind = kindOf(config.type);
  if (!kind) return;
  clearConsole();
  useShell.getState().showPanel("console");
  useDebug.setState({ busy: config.name });
  try {
    await saveAll();
    const { platform } = useProject.getState().boot;
    const editor = activeCodeEditor();
    const range = editor?.getSelection();
    const filled = fillIn(forSystem(config, platform), {
      root,
      file: activePath(),
      line: editor?.getPosition()?.lineNumber,
      selected: (range && editor?.getModel()?.getValueInRange(range)) ?? "",
      separator: platform === "win32" ? "\\" : "/",
    });
    const { preLaunchTask: label } = filled;
    if (typeof label === "string") {
      const task = taskNamed(label, readTasks(await readText(inEditorFolder("tasks.json"))));
      if (!task) throw new Error(`There is no task “${label}”.`);
      await runTask(
        fillIn(task, { root, file: activePath(), line: 1, selected: "", separator: "/" }),
        root,
      );
    }
    const { launch, ignored } = toLaunch(filled, root, isDebugging);
    if (ignored.length > 0) note(`Not used from the configuration: ${ignored.join(", ")}`);
    const program = await host.findDebugger(kind, root, setting("marrow.debuggers")[kind] ?? null);
    if (!program) {
      notify(`${config.name} needs a debugger that is not there.`, [
        { label: "Set it up", run: () => useShell.getState().showView("compilers") },
      ]);
      return;
    }
    const channel = `Debug: ${launch.adapterId}`;
    log(channel, `${launch.request === "attach" ? "Attaching" : "Starting"} ${launch.name}`);
    const session: Session = new Session(launch, connect({ ...program, cwd: root }), {
      breakpoints: () => (isDebugging ? own() : []),
      changed: () => useDebug.getState().sessions.forEach(changed),
      said: (entry) => {
        say(entry);
        if (entry.kind === "note" || entry.kind === "error") {
          log(channel, entry.text.slice(0, LONGEST_LINE));
        }
      },
      paused: show,
      child: add,
      terminal: async ({ title, cwd, args: [command, ...args], env }) => {
        const shell = useShell.getState();
        shell.showPanel("terminal");
        return startDebugTerminal(title ?? launch.name, {
          program: command,
          args,
          cwd: cwd || root,
          env: { TERM_PROGRAM: "Marrow", COLORTERM: "truecolor", ...env },
        });
      },
    });
    add(session);
    try {
      await session.start();
    } catch (error) {
      log(channel, messageOf(error));
      throw error;
    } finally {
      changed(session);
    }
  } catch (error) {
    say({ kind: "error", text: `${messageOf(error)}\n` });
    notify(messageOf(error));
  } finally {
    useDebug.setState({ busy: undefined });
  }
}

/** Starts what was chosen last. Asks if nothing was, or if it is gone. */
export async function start(isDebugging: boolean, isAsking = false) {
  const root = projectRoot();
  if (root === null) {
    inform("Open a folder to run something.");
    return;
  }
  if (useDebug.getState().busy !== undefined || !(await mayRun(root))) return;
  const choices = await readChoices();
  const { chosen, problems } = useDebug.getState();
  const [only] = choices;
  const known = choices.find(({ config }) => config.name === chosen);
  if (!only) {
    inform(problems[0] ?? "Nothing was found that Marrow can run.", {
      actions: [{ label: "Write a configuration", run: () => void editConfigs() }],
    });
    return;
  }
  const next = known ?? (choices.length === 1 ? only : undefined);
  if (next && !isAsking) return begin(next.config, isDebugging);
  pick(
    "What to run",
    choices.map(({ config, from }) => ({
      label: config.name,
      detail: from === "file" ? "launch.json" : config.type,
      run: () => {
        choose(config.name);
        void begin(config, isDebugging);
      },
    })),
  );
}

/** The first one, which the others belong to. */
const topOf = (session: Session): Session => (session.parent ? topOf(session.parent) : session);

export async function stop() {
  const session = currentSession();
  if (session) await topOf(session).stop();
}

export async function restart() {
  if (!last) return start(true);
  await stop();
  await begin(last.config, last.isDebugging);
}

/** Goes on until the cursor, with a breakpoint for only that. */
export async function runToCursor() {
  const session = currentSession();
  const path = activePath();
  const line = activeCodeEditor()?.getPosition()?.lineNumber;
  if (session?.state !== "paused" || path === undefined || line === undefined) return;
  if (breakpointAt(path, line)) return session.continue();
  const only: Breakpoint = { id: newId(), path, line, isOn: true };
  const { breakpoints } = useDebug.getState();
  useDebug.setState({ breakpoints: [...breakpoints, only] });
  const { pause } = session;
  await session.breakpointsChanged(path);
  await session.continue();
  const unsubscribe = useDebug.subscribe(() => {
    const isOver = session.state === "ended" || session.state === "paused";
    if (!isOver || session.pause === pause) return;
    unsubscribe();
    removeBreakpoint(only.id);
  });
}
