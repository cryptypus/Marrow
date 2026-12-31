/** Roles and workflows on the page for models. */
import { Pencil, Trash2 } from "lucide-react";
import { useId, useState } from "react";

import { IconButton } from "../components/IconButton";
import type { AgentMode, RoleJob } from "../host/agents";
import { run } from "../stores/notifications";
import { changeSetting, setting, useSetting } from "../stores/settings";
import { MODES } from "./actions";
import {
  BUILT_IN_ROLES,
  JOBS,
  mergeRoles,
  mergeWorkflows,
  ORDER,
  type Role,
  roleChange,
  workflowProblem,
} from "./roles";

function without<T>(all: Record<string, T>, name: string): Record<string, T> {
  const { [name]: _, ...rest } = all;
  return rest;
}

const resetRole = (name: string) => changeSetting("ai.roles", without(setting("ai.roles"), name));

export function RolesPart() {
  const roles = mergeRoles(useSetting("ai.roles"));
  const [editing, setEditing] = useState<string>();
  const done = () => setEditing(undefined);
  return (
    <section id="ai-roles" aria-label="Roles">
      <h2 className="mb-1.5 text-base font-semibold">Roles</h2>
      <p className="mb-2 text-secondary">
        For teams of agents. No role gets more than you allow Marrow&apos;s agents.
      </p>
      <ul className="divide-y divide-border border-y border-border">
        {roles.map((role) =>
          editing === role.name ? (
            <li key={role.name} className="py-2">
              <RoleForm role={role} done={done} />
            </li>
          ) : (
            <li key={role.name} className="flex items-center gap-1 py-1">
              <span className="min-w-0 flex-1 truncate">
                {role.name}
                <span className="ml-2 text-xs text-secondary">
                  {JOBS[role.job]}. {MODES[role.mode].label}. {role.model ?? "Usual model"}
                </span>
              </span>
              <IconButton
                label={`Change ${role.name}`}
                icon={Pencil}
                size={13}
                onClick={() => setEditing(role.name)}
              />
              {role.isOwn ? (
                <IconButton
                  label={`Delete ${role.name}`}
                  icon={Trash2}
                  size={13}
                  onClick={() => run(() => resetRole(role.name))}
                />
              ) : (
                role.isChanged && (
                  <button
                    type="button"
                    className="text-xs text-secondary hover:text-primary"
                    aria-label={`Reset ${role.name}`}
                    onClick={() => run(() => resetRole(role.name))}
                  >
                    Reset
                  </button>
                )
              )}
            </li>
          ),
        )}
      </ul>
      {editing === "" ? (
        <div className="mt-2">
          <RoleForm done={done} />
        </div>
      ) : (
        <button type="button" className="button mt-2" onClick={() => setEditing("")}>
          Add a role
        </button>
      )}
      <Workflows roles={roles} />
    </section>
  );
}

const grid = "grid grid-cols-[7rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1.5";
const cell = "contents [&>label]:text-secondary";

const Buttons = ({ isReady, done }: { isReady: boolean; done: () => void }) => (
  <div className="col-start-2 flex gap-1.5">
    <button type="submit" className="button button-primary" disabled={!isReady}>
      Save
    </button>
    <button type="button" className="button" onClick={done}>
      Cancel
    </button>
  </div>
);

function RoleForm({ role, done }: { role?: Role; done: () => void }) {
  const models = useSetting("ai.models");
  const field = useId();
  const [name, setName] = useState(role?.name ?? "");
  const [job, setJob] = useState<RoleJob>(role?.job ?? "build");
  const [instructions, setInstructions] = useState(role?.instructions ?? "");
  const [model, setModel] = useState(role?.model ?? "");
  const [mode, setMode] = useState<AgentMode>(role?.mode ?? "read");
  const own = name.trim();
  const isTaken = !role && (own in BUILT_IN_ROLES || own in setting("ai.roles"));
  const isReady = own !== "" && !isTaken;
  const save = async () => {
    const kept = roleChange({ name: own, job, instructions, model: model || undefined, mode });
    const others = without(setting("ai.roles"), own);
    await changeSetting("ai.roles", kept ? { ...others, [own]: kept } : others);
    done();
  };
  return (
    <form
      className={grid}
      onSubmit={(event) => {
        event.preventDefault();
        if (isReady) run(save);
      }}
    >
      {!role && (
        <>
          <div className={cell}>
            <label htmlFor={`${field}-name`}>Name</label>
            <input
              id={`${field}-name`}
              className="field"
              aria-invalid={isTaken}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className={cell}>
            <label htmlFor={`${field}-job`}>It</label>
            <select
              id={`${field}-job`}
              className="field"
              value={job}
              onChange={(event) => setJob(event.target.value as RoleJob)}
            >
              {ORDER.map((one) => (
                <option key={one} value={one}>
                  {JOBS[one]}
                </option>
              ))}
            </select>
          </div>
        </>
      )}
      <div className={cell}>
        <label htmlFor={`${field}-text`}>Instructions</label>
        <textarea
          id={`${field}-text`}
          className="field h-auto resize-y py-1"
          rows={4}
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
        />
      </div>
      <div className={cell}>
        <label htmlFor={`${field}-model`}>Model</label>
        <select
          id={`${field}-model`}
          className="field"
          value={model in models ? model : ""}
          onChange={(event) => setModel(event.target.value)}
        >
          <option value="">Usual model</option>
          {Object.keys(models).map((one) => (
            <option key={one}>{one}</option>
          ))}
        </select>
      </div>
      <div className={cell}>
        <label htmlFor={`${field}-mode`}>May</label>
        <select
          id={`${field}-mode`}
          className="field"
          title={MODES[mode].about}
          value={mode}
          onChange={(event) => setMode(event.target.value as AgentMode)}
        >
          {(Object.keys(MODES) as AgentMode[]).map((one) => (
            <option key={one} value={one}>
              {MODES[one].label}
            </option>
          ))}
        </select>
      </div>
      <Buttons isReady={isReady} done={done} />
    </form>
  );
}

function Workflows({ roles }: { roles: Role[] }) {
  const own = useSetting("ai.workflows");
  const [isAdding, setAdding] = useState(false);
  return (
    <>
      <h3 className="mt-4 mb-1.5 font-semibold">Workflows</h3>
      <ul className="divide-y divide-border border-y border-border">
        {Object.entries(mergeWorkflows(own)).map(([name, names]) => (
          <li key={name} className="flex items-center gap-1 py-1">
            <span className="min-w-0 flex-1 truncate">
              {name}
              <span className="ml-2 text-xs text-secondary">
                {workflowProblem(names, roles) ?? names.join(", ")}
              </span>
            </span>
            {name in own && (
              <IconButton
                label={`Delete ${name}`}
                icon={Trash2}
                size={13}
                onClick={() => run(() => changeSetting("ai.workflows", without(own, name)))}
              />
            )}
          </li>
        ))}
      </ul>
      {isAdding ? (
        <WorkflowForm roles={roles} done={() => setAdding(false)} />
      ) : (
        <button type="button" className="button mt-2" onClick={() => setAdding(true)}>
          Add a workflow
        </button>
      )}
    </>
  );
}

function WorkflowForm({ roles, done }: { roles: Role[]; done: () => void }) {
  const field = useId();
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<Partial<Record<RoleJob, string>>>({ build: "Builder" });
  const names = ORDER.flatMap((job) => chosen[job] || []);
  const isTaken = name.trim() in mergeWorkflows(setting("ai.workflows"));
  const isReady = name.trim() !== "" && !isTaken && workflowProblem(names, roles) === undefined;
  const save = async () => {
    await changeSetting("ai.workflows", { ...setting("ai.workflows"), [name.trim()]: names });
    done();
  };
  return (
    <form
      className={`mt-2 ${grid}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (isReady) run(save);
      }}
    >
      <div className={cell}>
        <label htmlFor={`${field}-name`}>Name</label>
        <input
          id={`${field}-name`}
          className="field"
          aria-invalid={isTaken}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      {ORDER.map((job) => (
        <div key={job} className={cell}>
          <label htmlFor={`${field}-${job}`}>{JOBS[job]}</label>
          <select
            id={`${field}-${job}`}
            className="field"
            value={chosen[job] ?? ""}
            onChange={(event) => setChosen({ ...chosen, [job]: event.target.value })}
          >
            {job !== "build" && <option value="">Nobody</option>}
            {roles
              .filter((role) => role.job === job)
              .map((role) => (
                <option key={role.name}>{role.name}</option>
              ))}
          </select>
        </div>
      ))}
      <Buttons isReady={isReady} done={done} />
    </form>
  );
}
