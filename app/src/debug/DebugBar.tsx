import {
  ArrowDownToDot,
  ArrowUpFromDot,
  Pause,
  Play,
  RedoDot,
  RotateCcw,
  Square,
} from "lucide-react";

import { IconButton } from "../components/IconButton";
import { currentSession, useDebug } from "./store";

/** Floats over the text while something runs. */
export function DebugBar() {
  // The sessions change inside, which only the revision tells.
  useDebug(({ revision }) => revision);
  const sessions = useDebug((state) => state.sessions);
  const current = useDebug((state) => state.current);
  const session = currentSession();
  if (!session) return null;
  const isPaused = session.state === "paused";
  return (
    <div
      role="toolbar"
      aria-label="Debug"
      className="absolute top-1 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-[4px] border border-border bg-overlay p-0.5 shadow-(--shadow)"
    >
      {sessions.length > 1 && (
        <select
          aria-label="Session"
          className="field h-6 max-w-40"
          value={current}
          onChange={(event) => useDebug.setState({ current: Number(event.target.value) })}
        >
          {sessions.map(({ id, launch }) => (
            <option key={id} value={id}>
              {launch.name}
            </option>
          ))}
        </select>
      )}
      {isPaused ? (
        <IconButton label="Continue" icon={Play} command="workbench.action.debug.continue" />
      ) : (
        <IconButton
          label="Pause"
          icon={Pause}
          command="workbench.action.debug.pause"
          disabled={session.state !== "running"}
        />
      )}
      <IconButton
        label="Step over"
        icon={RedoDot}
        command="workbench.action.debug.stepOver"
        disabled={!isPaused}
      />
      <IconButton
        label="Step into"
        icon={ArrowDownToDot}
        command="workbench.action.debug.stepInto"
        disabled={!isPaused}
      />
      <IconButton
        label="Step out"
        icon={ArrowUpFromDot}
        command="workbench.action.debug.stepOut"
        disabled={!isPaused}
      />
      <IconButton label="Restart" icon={RotateCcw} command="workbench.action.debug.restart" />
      <IconButton label="Stop" icon={Square} command="workbench.action.debug.stop" />
    </div>
  );
}
