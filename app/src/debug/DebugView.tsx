import {
  Circle,
  CircleDashed,
  CircleDot,
  Diamond,
  Plus,
  Settings,
  Square,
  SquareCheck,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";

import { IconButton } from "../components/IconButton";
import { Note } from "../components/Section";
import type { ViewProps } from "../components/Sidebar";
import { Tree, type TreeRow, useTreeSelection } from "../components/Tree";
import { runCommand } from "../commands/registry";
import { menuFor } from "../menus/registry";
import type { Places } from "../menus/places";
import { openFile } from "../stores/files";
import { run } from "../stores/notifications";
import { projectRoot, useProject } from "../stores/project";
import { baseName, relativeTo } from "../utils/paths";
import type { Breakpoint } from "./breakpoints";
import type { Scope, StackFrame, Variable } from "./dap";
import { describe, takenOf } from "./marks";
import {
  choose,
  currentSession,
  editConfigs,
  readChoices,
  removeAllBreakpoints,
  removeBreakpoint,
  setWatches,
  useDebug,
  type Watch,
} from "./store";
import {
  below,
  isScopeOpen,
  moment,
  refreshValues,
  refreshWatches,
  scopePath,
  toggleScope,
  toggleValue,
  useValues,
  watchPath,
} from "./values";
import type { Session } from "./session";

/** What a row stands for. */
type Thing =
  | { is: "part"; part: string }
  | { is: "scope"; scope: Scope }
  | { is: "value"; path: string; variable: Variable; parent: number }
  | { is: "watch"; watch: Watch; reference: number }
  | { is: "session"; session: Session }
  | { is: "thread"; session: Session; thread: number }
  | { is: "frame"; session: Session; frame: StackFrame }
  | { is: "exception"; sessionId: number; filter: string }
  | { is: "breakpoint"; breakpoint: Breakpoint };

const LONGEST = 300;
const short = (text: string) => {
  const line = text.replaceAll(/\s+/g, " ");
  return line.length > LONGEST ? `${line.slice(0, LONGEST)}…` : line;
};

const Value = ({ name, value, isError }: { name: string; value: string; isError?: boolean }) => (
  <span className="data">
    <span className="text-low">{name}</span>
    <span className="text-secondary">: </span>
    <span className={isError ? "text-secondary italic" : ""}>{short(value)}</span>
  </span>
);

function iconOf(one: Breakpoint) {
  const isRefused = takenOf(one)?.isVerified === false;
  const tint = one.isOn && !isRefused ? "var(--critical)" : "var(--text-secondary)";
  if (one.log !== undefined) return { icon: Diamond, tint };
  if (isRefused) return { icon: CircleDashed, tint };
  return { icon: one.condition || one.hits ? CircleDot : Circle, tint };
}

export function DebugView({ tools }: ViewProps) {
  const stack = useDebug(
    useShallow((state) => ({
      sessions: state.sessions,
      current: state.current,
      revision: state.revision,
    })),
  );
  const breakpoints = useDebug((state) => state.breakpoints);
  const watches = useDebug((state) => state.watches);
  const choices = useDebug((state) => state.choices);
  const selectedConfig = useDebug((state) => state.chosen);
  const busy = useDebug((state) => state.busy);
  const problems = useDebug((state) => state.problems);
  const values = useValues();
  const root = useProject((state) => state.root);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const selection = useTreeSelection();
  const now = moment();

  useEffect(() => void readChoices(), []);
  // oxlint-disable-next-line react/exhaustive-effect-dependencies -- another moment has other values
  useEffect(() => void refreshValues(), [now]);
  // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the store has them
  useEffect(() => void refreshWatches(), [watches]);

  const { rows, things } = useMemo(() => {
    const all: TreeRow[] = [];
    const found = new Map<string, Thing>();
    const add = (thing: Thing, row: TreeRow) => {
      found.set(row.id, thing);
      all.push(row);
    };
    const part = (name: string, more: Partial<TreeRow> = {}) => {
      const isOpen = !closed.has(name);
      add(
        { is: "part", part: name },
        { id: name, depth: 0, label: name, heading: true, expanded: isOpen, ...more },
      );
      return isOpen;
    };
    /** What is inside of a value, down to where it is closed. */
    const inside = (path: string, parent: number, depth: number) => {
      const known = values.inside[path];
      if (known === undefined) return;
      if (typeof known === "string") {
        all.push({ id: `${path} why`, depth, label: known, tone: "text-secondary" });
        return;
      }
      known.forEach((variable, index) => {
        const at = below(path, variable.name);
        const { name, value, type, variablesReference: reference } = variable;
        const isOpen = values.open.has(at);
        add(
          { is: "value", path: at, variable, parent },
          {
            // Two can have the same name, such as one that hides another.
            id: `${at} ${index}`,
            depth,
            label: `${name}: ${short(value)}`,
            content: <Value name={name} value={value} />,
            title: [type, value.slice(0, 2_000)].filter(Boolean).join("\n"),
            expanded: reference === 0 ? undefined : isOpen,
          },
        );
        if (reference !== 0 && isOpen) inside(at, reference, depth + 1);
      });
    };

    const session = currentSession();
    if (part("Variables") && now !== "") {
      for (const scope of values.scopes) {
        const path = scopePath(scope.name);
        const isOpen = isScopeOpen(values, scope) || values.open.has(path);
        add(
          { is: "scope", scope },
          { id: path, depth: 1, label: scope.name, expanded: isOpen, tone: "text-secondary" },
        );
        if (isOpen) inside(path, scope.variablesReference, 2);
      }
    }

    const adding = {
      label: "Add expression",
      icon: Plus,
      run: () => runCommand("workbench.debug.viewlet.action.addWatchExpression"),
    };
    if (part("Watch", { actions: [adding] })) {
      for (const watch of watches) {
        const path = watchPath(watch.id);
        const known = now === "" ? undefined : values.watched[watch.id];
        const value = known ? (known.error ?? known.value ?? "") : "not paused";
        const reference = known?.reference ?? 0;
        add(
          { is: "watch", watch, reference },
          {
            id: path,
            depth: 1,
            label: `${watch.text}: ${short(value)}`,
            content: <Value name={watch.text} value={value} isError={known?.value === undefined} />,
            title: value.slice(0, 2_000),
            expanded: reference === 0 ? undefined : values.open.has(path),
            actions: [
              {
                label: "Remove",
                icon: X,
                run: () => setWatches(useDebug.getState().watches.filter((one) => one !== watch)),
              },
            ],
          },
        );
        if (reference !== 0 && values.open.has(path)) inside(path, reference, 2);
      }
    }

    if (part("Call stack", session?.why ? { detail: session.why } : {})) {
      const hasMany = stack.sessions.length > 1;
      for (const one of stack.sessions) {
        const depth = hasMany ? 2 : 1;
        const isCurrent = one.id === stack.current;
        if (hasMany) {
          add(
            { is: "session", session: one },
            {
              id: `session ${one.id}`,
              depth: 1,
              label: one.launch.name,
              detail: one.state,
              tone: isCurrent ? "text-primary" : "text-secondary",
            },
          );
          if (!isCurrent) continue;
        }
        const isPaused = one.state === "paused";
        if (!isPaused && !hasMany) {
          all.push({ id: "state", depth, label: one.launch.name, detail: one.state });
        }
        if (!isPaused) continue;
        for (const thread of one.threads) {
          const isShown = thread.id === one.thread;
          const hasThreads = one.threads.length > 1;
          if (hasThreads) {
            add(
              { is: "thread", session: one, thread: thread.id },
              { id: `thread ${thread.id}`, depth, label: thread.name, expanded: isShown },
            );
          }
          if (!isShown) continue;
          for (const frame of one.frames) {
            const { source, line, name } = frame;
            add(
              { is: "frame", session: one, frame },
              {
                id: `frame ${frame.id}`,
                depth: hasThreads ? depth + 1 : depth,
                label: name,
                detail: source ? `${source.name ?? baseName(source.path ?? "")}:${line}` : "",
                tone:
                  frame === one.frame
                    ? "text-accent"
                    : source?.path === undefined || frame.presentationHint === "subtle"
                      ? "text-secondary"
                      : "",
                ...(source?.path === undefined ? {} : { title: source.path }),
              },
            );
          }
        }
      }
    }

    const clear = { label: "Remove all", icon: Trash2, run: removeAllBreakpoints };
    if (part("Breakpoints", breakpoints.length > 0 ? { actions: [clear] } : {})) {
      if (session && (session.state === "running" || session.state === "paused")) {
        for (const { filter, label } of session.can.exceptionBreakpointFilters ?? []) {
          const enabled = session.enabledExceptions.includes(filter);
          add(
            { is: "exception", sessionId: session.id, filter },
            {
              id: `exception ${filter}`,
              depth: 1,
              label,
              icon: enabled ? SquareCheck : Square,
              detail: enabled ? "On" : "Off",
              title: `Break on ${label}`,
            },
          );
        }
      }
      const sorted = breakpoints.toSorted(
        (a, b) => a.path.localeCompare(b.path) || a.line - b.line,
      );
      for (const one of sorted) {
        const { id, path, line, log, condition, hits } = one;
        add(
          { is: "breakpoint", breakpoint: one },
          {
            id: `breakpoint ${id}`,
            depth: 1,
            label: `${baseName(path)}:${line}`,
            detail: log ?? condition ?? hits ?? "",
            ...iconOf(one),
            title: `${relativeTo(path, root)}:${line}\n${describe(one, takenOf(one))}`,
            tone: one.isOn ? "" : "text-secondary",
            actions: [{ label: "Remove", icon: X, run: () => removeBreakpoint(id) }],
          },
        );
      }
    }
    return { rows: all, things: found };
    // The sessions change inside, which only the revision tells.
  }, [stack, breakpoints, watches, values, closed, root, now]);

  const toggle = (row: TreeRow) => {
    const thing = things.get(row.id);
    if (thing?.is === "part") {
      const next = new Set(closed);
      if (!next.delete(thing.part)) next.add(thing.part);
      setClosed(next);
    } else if (thing?.is === "scope") {
      const { scope } = thing;
      if (scope.expensive) toggleValue(scopePath(scope.name), scope.variablesReference);
      else toggleScope(scope);
    } else if (thing?.is === "value") toggleValue(thing.path, thing.variable.variablesReference);
    else if (thing?.is === "watch") toggleValue(watchPath(thing.watch.id), thing.reference);
    else if (thing?.is === "thread") run(() => thing.session.selectThread(thing.thread));
  };

  const open = (row: TreeRow, keep: boolean) => {
    const thing = things.get(row.id);
    if (thing?.is === "exception") {
      const { sessionId, filter } = thing;
      runCommand("marrow.debug.toggleException", { sessionId, filter });
    } else if (thing?.is === "frame") thing.session.selectFrame(thing.frame.id);
    else if (thing?.is === "session") {
      useDebug.setState({ current: thing.session.id });
    } else if (thing?.is === "breakpoint") {
      const { path, line } = thing.breakpoint;
      openFile(path, { line, column: 1, preview: !keep, focus: keep });
    } else if (keep && thing?.is === "watch") {
      runCommand("marrow.debug.editWatch", thing.watch);
    } else if (keep && thing?.is === "value") {
      const { variable, parent } = thing;
      runCommand("marrow.debug.setValue", { variable, parent } satisfies Places["debug.variable"]);
    }
  };

  const menu = (row: TreeRow | undefined) => {
    const thing = row && things.get(row.id);
    if (thing?.is === "value") {
      return menuFor("debug.variable", { variable: thing.variable, parent: thing.parent });
    }
    if (thing?.is === "watch") return menuFor("debug.watch", thing.watch);
    if (thing?.is === "breakpoint") return menuFor("debug.breakpoint", thing.breakpoint);
    if (thing?.is === "frame") return menuFor("debug.frame", thing.frame);
    return [];
  };

  if (projectRoot() === null) {
    return <p className="px-5 pt-1 text-secondary">Open a folder to run something.</p>;
  }
  const names = choices.map(({ config }) => config.name);
  const chosen = names.find((name) => name === selectedConfig) ?? names[0];
  return (
    <>
      {tools &&
        createPortal(
          <IconButton label="Edit launch.json" icon={Settings} onClick={() => run(editConfigs)} />,
          tools,
        )}
      <div className="flex flex-none items-center gap-1.5 px-3 pb-2">
        {chosen === undefined ? (
          <button type="button" className="button w-full" onClick={() => run(editConfigs)}>
            Write a configuration
          </button>
        ) : (
          <>
            <button
              type="button"
              className="button button-primary flex-none"
              disabled={busy !== undefined}
              onClick={() => {
                choose(chosen);
                runCommand("workbench.action.debug.start");
              }}
            >
              {busy === undefined ? "Start" : "Starting"}
            </button>
            <select
              aria-label="What to run"
              className="field h-6 min-w-0 flex-1"
              value={chosen}
              onChange={(event) => choose(event.target.value)}
            >
              {names.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </>
        )}
      </div>
      {problems.length > 0 && (
        <div className="flex-none space-y-1 px-3 pb-2">
          {problems.map((problem) => (
            <Note key={problem}>{problem}</Note>
          ))}
        </div>
      )}
      <Tree label="Debug" rows={rows} {...selection} onOpen={open} onToggle={toggle} menu={menu} />
    </>
  );
}
