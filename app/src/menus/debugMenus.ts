import {
  breakpointAt,
  currentSession,
  removeBreakpoint,
  setWatches,
  switchBreakpoint,
  toggleBreakpoint,
  useDebug,
  watch,
} from "../debug/store";
import { projectRoot } from "../stores/project";
import { copy } from "../utils/copy";
import type { Places } from "./places";
import { defineMenu, type MenuItem } from "./registry";

type Line = Places["editor.lines"];
const at = ({ path, line }: Line) => (path === undefined ? undefined : breakpointAt(path, line));
const isInProject = ({ path }: Line) => path !== undefined && projectRoot() !== null;

/** The three questions, for a line or for a breakpoint that is there. */
const questions = <At extends { path: string | undefined; line: number }>(
  when: (at: At) => boolean,
): MenuItem<At>[] => [
  {
    command: "marrow.breakpoint.edit",
    label: "Stop on a condition",
    when,
    with: ({ path, line }) => ({ what: "condition", path, line }),
  },
  {
    command: "marrow.breakpoint.edit",
    label: "Stop after so many times",
    when,
    with: ({ path, line }) => ({ what: "hits", path, line }),
  },
  {
    command: "marrow.breakpoint.edit",
    label: "Log instead of stopping",
    when,
    with: ({ path, line }) => ({ what: "log", path, line }),
  },
];

export function defineDebugMenus() {
  defineMenu("editor.lines", [
    {
      command: "marrow.breakpoint.toggle",
      label: (line) => (at(line) ? "Remove breakpoint" : "Add breakpoint"),
      when: isInProject,
      run: ({ path, line }) => toggleBreakpoint(path!, line),
    },
    {
      command: "marrow.breakpoint.switchHere",
      label: (line) => (at(line)?.isOn ? "Turn breakpoint off" : "Turn breakpoint on"),
      when: (line) => at(line) !== undefined,
      run: (line) => {
        const known = at(line);
        if (known) switchBreakpoint(known.id, !known.isOn);
      },
    },
    ...questions<Line>(isInProject),
  ]);

  defineMenu("editor", [
    { command: "editor.debug.action.runToCursor", submenu: "Debug", label: "Run to here" },
    {
      command: "editor.debug.action.selectionToWatch",
      submenu: "Debug",
      label: "Watch this",
      when: () => currentSession() !== undefined,
    },
    { command: "editor.debug.action.selectionToRepl", submenu: "Debug", label: "Evaluate this" },
  ]);

  defineMenu(
    "debug.variable",
    [
      {
        command: "marrow.debug.setValue",
        label: "Set value",
        when: ({ parent }) => parent !== 0 && currentSession()?.can.supportsSetVariable === true,
        with: (variable) => variable,
      },
      {
        command: "marrow.debug.watchValue",
        label: "Watch",
        run: ({ variable }) => watch(variable.evaluateName ?? variable.name),
      },
    ],
    [
      {
        command: "marrow.debug.copyValue",
        label: "Copy value",
        run: ({ variable }) => copy(variable.value, "value"),
      },
      {
        command: "marrow.debug.copyName",
        label: "Copy as expression",
        run: ({ variable }) => copy(variable.evaluateName ?? variable.name, "expression"),
      },
    ],
  );

  defineMenu("debug.watch", [
    { command: "marrow.debug.editWatch", label: "Change", with: (one) => one },
    {
      command: "marrow.debug.copyWatch",
      label: "Copy expression",
      run: ({ text }) => copy(text, "expression"),
    },
    {
      command: "marrow.debug.removeWatch",
      label: "Remove",
      run: ({ id }) => setWatches(useDebug.getState().watches.filter((one) => one.id !== id)),
    },
  ]);

  defineMenu("debug.frame", [
    {
      command: "marrow.debug.copyStack",
      label: "Copy call stack",
      run: () =>
        copy(
          (currentSession()?.frames ?? [])
            .map(({ name, source, line }) => `${name} ${source?.path ?? ""}:${line}`)
            .join("\n"),
          "call stack",
        ),
    },
  ]);

  defineMenu(
    "debug.breakpoint",
    [
      {
        command: "marrow.breakpoint.switch",
        label: ({ isOn }) => (isOn ? "Turn off" : "Turn on"),
        run: ({ id, isOn }) => switchBreakpoint(id, !isOn),
      },
      ...questions<Places["debug.breakpoint"]>(() => true),
    ],
    [
      {
        command: "marrow.breakpoint.remove",
        label: "Remove",
        run: ({ id }) => removeBreakpoint(id),
      },
    ],
  );
}
