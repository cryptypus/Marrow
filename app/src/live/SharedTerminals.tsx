/** Every terminal that is shared in the live project, and who may do what in mine. */
import { Eye, Keyboard, Plus, Radio, SquareTerminal, X } from "lucide-react";
import { createPortal } from "react-dom";

import { runCommand } from "../commands/registry";
import { IconButton } from "../components/IconButton";
import { Menu } from "../components/Menu";
import type { Access, LiveProject, SharedTerminal } from "../host/bridge";
import { run } from "../stores/notifications";
import { menuFor } from "../menus/registry";
import { Face } from "./Faces";
import { others, useCurrentProject, useLive } from "./store";
import {
  askToType,
  changeSharing,
  setAccess,
  stopSharing,
  titleOf,
  watchTerminal,
} from "./terminals";

const WORDS: Record<Access, string> = { none: "Not see", watch: "Watch", type: "Type" };

export function SharedTerminals({ tools }: { tools: HTMLElement | null }) {
  const project = useCurrentProject();
  const terminals = useLive((state) => state.terminals);
  if (!project) {
    return (
      <p className="px-4 pt-2 text-secondary">
        Not live.{" "}
        <button
          type="button"
          className="text-primary underline"
          onClick={() => runCommand("marrow.live.go")}
        >
          Go live
        </button>
      </p>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
      {tools &&
        createPortal(
          <IconButton
            label="New shared terminal"
            icon={Plus}
            command="marrow.terminal.newShared"
          />,
          tools,
        )}
      {terminals.length === 0 && (
        <p className="pt-2 text-secondary">
          No shared terminals.{" "}
          <button
            type="button"
            className="text-primary underline"
            onClick={() => runCommand("marrow.terminal.share")}
          >
            Share one
          </button>
        </p>
      )}
      <ul>
        {terminals.map((terminal) => (
          <Row key={terminal.id} terminal={terminal} project={project} />
        ))}
      </ul>
    </div>
  );
}

function Row({ terminal, project }: { terminal: SharedTerminal; project: LiveProject }) {
  const owner = project.people.find(({ id }) => id === terminal.owner);
  const watchers = project.people.filter(({ id }) => terminal.watchers.includes(id));
  const typing = project.people.find(({ id }) => id === terminal.typing);
  const { sharing } = terminal;
  return (
    <Menu entries={() => menuFor("terminal.shared", terminal)}>
      <li className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-1.5 last:border-0">
        <button
          type="button"
          className="flex min-w-48 flex-1 items-center gap-2 text-left"
          onClick={() => watchTerminal(terminal)}
        >
          {sharing ? (
            <Radio size={14} className="flex-none text-added" />
          ) : (
            <SquareTerminal size={14} className="flex-none text-secondary" />
          )}
          {owner && <Face person={owner} size={18} />}
          <span className="min-w-0">
            <span className="block truncate leading-4">{titleOf(terminal)}</span>
            <span className="block truncate text-xs leading-4 text-secondary">
              {sharing ? "Yours" : (owner?.name ?? "Someone")}, {terminal.shell} on {owner?.device}
              {!terminal.isRunning && ", ended"}
            </span>
          </span>
        </button>
        <span className="flex items-center gap-1.5 text-xs text-secondary">
          <Eye size={13} />
          {watchers.length === 0
            ? "No viewers"
            : watchers.map((person) => <Face key={person.id} person={person} size={16} />)}
        </span>
        {typing && (
          <span className="flex items-center gap-1.5 text-xs">
            <Keyboard size={13} className="text-medium" />
            {typing.name} is typing
          </span>
        )}
        {sharing ? (
          <Rules terminal={terminal} project={project} />
        ) : (
          <span className="flex items-center gap-2">
            <span className="text-xs text-secondary">
              {terminal.access === "type" ? "You may type" : "You may watch"}
            </span>
            {terminal.access === "watch" && (
              <button
                type="button"
                className="button h-6 px-2"
                onClick={() => run(() => askToType(terminal))}
              >
                Request to type
              </button>
            )}
          </span>
        )}
      </li>
    </Menu>
  );
}

function Rules({ terminal, project }: { terminal: SharedTerminal; project: LiveProject }) {
  const { sharing } = terminal;
  if (!sharing) return null;
  const people = [...new Map(others(project).map((person) => [person.login, person])).values()];
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <Choice
        label="Everyone may"
        value={sharing.everyone}
        choose={(access) => run(() => changeSharing(terminal, { everyone: access }))}
      />
      {people.map((person) => (
        <Choice
          key={person.login}
          label={`${person.name} may`}
          value={sharing.people[person.login] ?? "usual"}
          hasUsual
          choose={(access) => run(() => setAccess(terminal, person.login, access))}
        />
      ))}
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={sharing.earlierOutput}
          onChange={(event) =>
            run(() => changeSharing(terminal, { earlierOutput: event.target.checked }))
          }
        />
        Earlier output
      </label>
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={sharing.agentsMayType}
          onChange={(event) =>
            run(() => changeSharing(terminal, { agentsMayType: event.target.checked }))
          }
        />
        Agents may type
      </label>
      <button
        type="button"
        className="button flex h-6 items-center gap-1 px-2"
        onClick={() => run(() => stopSharing(terminal.id))}
      >
        <X size={12} /> Stop sharing
      </button>
    </span>
  );
}

interface ChoiceProps<T extends string> {
  label: string;
  value: T;
  choose: (value: T) => void;
  hasUsual?: boolean;
}

function Choice<T extends Access | "usual">({ label, value, choose, hasUsual }: ChoiceProps<T>) {
  return (
    <label className="flex items-center gap-1.5">
      <span className="text-secondary">{label}</span>
      <select
        className="field h-6"
        value={value}
        onChange={(event) => choose(event.target.value as T)}
      >
        {hasUsual && <option value="usual">the same</option>}
        {(["none", "watch", "type"] as const).map((access) => (
          <option key={access} value={access}>
            {WORDS[access].toLowerCase()}
          </option>
        ))}
      </select>
    </label>
  );
}
