/** Running and debugging. Names and keys are VS Code's. */
import {
  addBreakpoint,
  type Ask,
  breakpointAt,
  currentSession,
  debugState,
  editConfigs,
  evaluateLine,
  removeAllBreakpoints,
  restart,
  runToCursor,
  setWatches,
  start,
  stop,
  switchBreakpoint,
  toggleBreakpoint,
  useDebug,
  watch,
  type Watch,
} from "../debug/store";
import { expressionAt } from "../debug/marks";
import { activeCodeEditor } from "../editors/active";
import type { Places } from "../menus/places";
import { activePath } from "../stores/editors";
import { askText } from "../stores/overlay";
import { projectRoot } from "../stores/project";
import { useShell } from "../stores/shell";
import { registerCommand, registerCommands } from "./registry";

const hasProject = () => projectRoot() !== null;
const isOn = () => currentSession() !== undefined;
const isPaused = () => debugState() === "stopped";
const session = () => currentSession();

/** The line of the cursor, in a file. */
function here(): { path: string; line: number } | undefined {
  const path = activePath();
  const line = activeCodeEditor()?.getPosition()?.lineNumber;
  return path === undefined || line === undefined ? undefined : { path, line };
}
const isHere = () => here() !== undefined;

/** What is selected, or else the name at the cursor. */
function expressionHere(): string | undefined {
  const editor = activeCodeEditor();
  const model = editor?.getModel();
  const selection = editor?.getSelection();
  if (!model || !selection) return undefined;
  const text = model.getValueInRange(selection).trim();
  const { lineNumber, column } = selection.getPosition();
  return text === "" ? expressionAt(model.getLineContent(lineNumber), column) : text;
}

const QUESTIONS = {
  condition: { title: "Stop only if this is true", placeholder: "i == 3" },
  hits: { title: "Stop after so many times", placeholder: "10" },
  log: { title: "Write this instead of stopping", placeholder: "i is {i}" },
} as const satisfies Record<keyof Ask, { title: string; placeholder: string }>;

/** Asks for one of the things a breakpoint can have. Nothing takes it away again. */
async function askFor(what: keyof typeof QUESTIONS, path: string, line: number) {
  const known = breakpointAt(path, line);
  const text = await askText({ ...QUESTIONS[what], value: known?.[what] ?? "", action: "Set" });
  if (text === undefined) return;
  const { condition, hits, log }: Ask = known ?? {};
  const next = Object.entries({ condition, hits, log, [what]: text.trim() || undefined });
  addBreakpoint(path, line, Object.fromEntries(next.filter(([, value]) => value !== undefined)));
}

async function askWatch(known?: Watch) {
  const text = await askText({
    title: known ? "Change the expression" : "Watch an expression",
    value: known?.text ?? "",
    action: known ? "Change" : "Watch",
  });
  const wanted = text?.trim();
  if (!wanted) return;
  if (!known) watch(wanted);
  else {
    const { watches } = useDebug.getState();
    setWatches(watches.map((one) => (one.id === known.id ? { ...one, text: wanted } : one)));
  }
}

const switchAll = (toOn: boolean) =>
  useDebug.getState().breakpoints.forEach(({ id }) => switchBreakpoint(id, toOn));

export function registerDebugCommands(showView: (view: "debug") => void) {
  registerCommand("marrow.debug.toggleException", {
    hidden: true,
    title: "Toggle Exception Breakpoint",
    run: ({ sessionId, filter }) =>
      useDebug
        .getState()
        .sessions.find(({ id }) => id === sessionId)
        ?.toggleException(filter),
  });
  registerCommands("Debug", {
    "workbench.view.debug": {
      title: "Show Run and Debug",
      keys: "mod+shift+d",
      run: () => showView("debug"),
    },
    "workbench.debug.action.toggleRepl": {
      title: "Debug Console",
      keys: "mod+shift+y",
      run: () => {
        useShell.getState().showPanel("console");
        requestAnimationFrame(() =>
          document.querySelector<HTMLElement>("[data-debug-input]")?.focus(),
        );
      },
    },
    "workbench.action.debug.start": {
      title: "Start Debugging",
      keys: "f5",
      when: "!inDebugMode",
      enabled: hasProject,
      run: () => start(true),
    },
    "workbench.action.debug.run": {
      title: "Run Without Debugging",
      keys: "mod+f5",
      enabled: hasProject,
      run: () => start(false),
    },
    "workbench.action.debug.selectandstart": {
      title: "Choose and Start Debugging",
      enabled: hasProject,
      run: () => start(true, true),
    },
    "workbench.action.debug.configure": {
      title: "Open launch.json",
      enabled: hasProject,
      run: editConfigs,
    },
    "workbench.action.debug.continue": {
      title: "Continue",
      keys: "f5",
      when: "debugState == stopped",
      enabled: isPaused,
      run: () => session()?.continue(),
    },
    "workbench.action.debug.pause": {
      title: "Pause",
      keys: "f6",
      when: "debugState == running",
      enabled: () => debugState() === "running",
      run: () => session()?.interrupt(),
    },
    "workbench.action.debug.stop": {
      title: "Stop",
      keys: "shift+f5",
      when: "inDebugMode",
      enabled: isOn,
      run: stop,
    },
    "workbench.action.debug.restart": {
      title: "Restart",
      keys: "mod+shift+f5",
      when: "inDebugMode",
      enabled: isOn,
      run: restart,
    },
    "workbench.action.debug.stepOver": {
      title: "Step Over",
      keys: "f10",
      when: "debugState == stopped",
      enabled: isPaused,
      run: () => session()?.stepOver(),
    },
    "workbench.action.debug.stepInto": {
      title: "Step Into",
      keys: "f11",
      // Otherwise it is full screen, which nobody wants in the middle of stepping.
      when: "inDebugMode",
      enabled: isPaused,
      run: () => session()?.stepInto(),
    },
    "workbench.action.debug.stepOut": {
      title: "Step Out",
      keys: "shift+f11",
      when: "debugState == stopped",
      enabled: isPaused,
      run: () => session()?.stepOut(),
    },
    "editor.debug.action.runToCursor": {
      title: "Run to Cursor",
      enabled: () => isPaused() && isHere(),
      run: runToCursor,
    },
    "editor.debug.action.toggleBreakpoint": {
      title: "Toggle Breakpoint",
      keys: "f9",
      when: "editorFocus",
      enabled: isHere,
      run: () => {
        const at = here();
        if (at) toggleBreakpoint(at.path, at.line);
      },
    },
    "editor.debug.action.conditionalBreakpoint": {
      title: "Breakpoint With a Condition",
      enabled: isHere,
      run: () => {
        const at = here();
        return at && askFor("condition", at.path, at.line);
      },
    },
    "editor.debug.action.addLogPoint": {
      title: "Log Instead of Stopping",
      enabled: isHere,
      run: () => {
        const at = here();
        return at && askFor("log", at.path, at.line);
      },
    },
    "workbench.debug.viewlet.action.removeAllBreakpoints": {
      title: "Remove All Breakpoints",
      enabled: () => useDebug.getState().breakpoints.length > 0,
      run: removeAllBreakpoints,
    },
    "workbench.debug.viewlet.action.enableAllBreakpoints": {
      title: "Turn On All Breakpoints",
      enabled: () => useDebug.getState().breakpoints.some((one) => !one.isOn),
      run: () => switchAll(true),
    },
    "workbench.debug.viewlet.action.disableAllBreakpoints": {
      title: "Turn Off All Breakpoints",
      enabled: () => useDebug.getState().breakpoints.some((one) => one.isOn),
      run: () => switchAll(false),
    },
    "workbench.debug.viewlet.action.addWatchExpression": {
      title: "Watch an Expression",
      enabled: hasProject,
      run: () => askWatch(),
    },
    "editor.debug.action.selectionToWatch": {
      title: "Watch This",
      enabled: () => expressionHere() !== undefined,
      run: () => {
        const text = expressionHere();
        if (text === undefined) return;
        watch(text);
        showView("debug");
      },
    },
    "editor.debug.action.selectionToRepl": {
      title: "Evaluate This",
      enabled: () => isPaused() && expressionHere() !== undefined,
      run: () => {
        const text = expressionHere();
        if (text === undefined) return undefined;
        useShell.getState().showPanel("console");
        return evaluateLine(text);
      },
    },
  });
  registerCommand("marrow.debug.editWatch", {
    category: "Debug",
    title: "Change a Watched Expression",
    hidden: true,
    run: (known) => askWatch(known),
  });
  registerCommand("marrow.debug.setValue", {
    category: "Debug",
    title: "Set a Value",
    hidden: true,
    run: async ({ variable, parent }: Places["debug.variable"]) => {
      const running = currentSession();
      if (running?.state !== "paused" || !running.can.supportsSetVariable) return;
      const text = await askText({
        title: `Set ${variable.name}`,
        value: variable.value,
        action: "Set",
      });
      if (text !== undefined) await running.setVariable(parent, variable.name, text);
    },
  });
  registerCommand("marrow.breakpoint.edit", {
    category: "Debug",
    title: "Change a Breakpoint",
    hidden: true,
    run: ({ what, path, line }) => askFor(what, path, line),
  });
}
