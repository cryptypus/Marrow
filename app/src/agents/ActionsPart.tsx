/** The page for AI actions: which there are, where, in what order, with which model. */
import { ArrowDown, ArrowUp, Eye, EyeOff, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import { useId, useState } from "react";

import { runCommand } from "../commands/registry";
import { useShortcut } from "../commands/shortcuts";
import { IconButton } from "../components/IconButton";
import { ask } from "../stores/overlay";
import { run } from "../stores/notifications";
import { changeSetting, setting, useSetting } from "../stores/settings";
import {
  type ActionSetting,
  type AiAction,
  canEdit,
  isSpot,
  mergeActions,
  type Spot,
  SPOTS,
} from "./actionList";
import { commandOf } from "./doAction";

/** `undefined` takes a change back. */
type Change = { [K in keyof ActionSetting]?: ActionSetting[K] | undefined };

const change = (id: string, what: Change | undefined) => {
  const all = { ...setting("ai.actions") };
  if (what === undefined) delete all[id];
  else {
    const next = Object.entries({ ...all[id], ...what }).filter(([, value]) => value !== undefined);
    if (next.length === 0) delete all[id];
    else all[id] = Object.fromEntries(next);
  }
  return changeSetting("ai.actions", all);
};

const ALL_SPOTS = Object.keys(SPOTS) as Spot[];

export function ActionsPart() {
  const changes = useSetting("ai.actions");
  const [spot, setSpot] = useState<Spot>("selection");
  const [editing, setEditing] = useState<string>();
  const place = useId();
  const actions = mergeActions(changes);
  const shown = actions.filter(({ on }) => on.includes(spot));
  /** Between the two that will be around it. */
  const move = (index: number, by: 1 | -1) => {
    const [near, far] = [shown[index + by], shown[index + 2 * by]];
    const own = shown[index];
    if (!own || near?.order === undefined) return;
    const order = far?.order === undefined ? near.order + by : (near.order + far.order) / 2;
    run(() => change(own.id, { order }));
  };
  return (
    <section id="ai-actions" aria-label="Actions in menus">
      <h2 className="mb-1.5 text-base font-semibold">Actions in menus</h2>
      <div className="mb-2 flex items-center gap-2">
        <label htmlFor={place} className="text-secondary">
          For
        </label>
        <select
          id={place}
          className="field w-60"
          value={spot}
          onChange={(event) => isSpot(event.target.value) && setSpot(event.target.value)}
        >
          {ALL_SPOTS.map((one) => (
            <option key={one} value={one}>
              {SPOTS[one]}
            </option>
          ))}
        </select>
      </div>
      <ul className="divide-y divide-border border-y border-border">
        {shown.map((action, index) =>
          editing === action.id ? (
            <li key={action.id} className="py-2">
              <ActionForm id={action.id} spot={spot} done={() => setEditing(undefined)} />
            </li>
          ) : (
            <Row
              key={action.id}
              action={action}
              isFirst={index === 0}
              isLast={index === shown.length - 1}
              move={(by) => move(index, by)}
              edit={() => setEditing(action.id)}
              isChanged={action.id in changes}
            />
          ),
        )}
      </ul>
      {editing === "" ? (
        <div className="mt-2">
          <ActionForm id="" spot={spot} done={() => setEditing(undefined)} />
        </div>
      ) : (
        <button type="button" className="button mt-2" onClick={() => setEditing("")}>
          Add an action
        </button>
      )}
    </section>
  );
}

interface RowProps {
  action: AiAction;
  isFirst: boolean;
  isLast: boolean;
  isChanged: boolean;
  move: (by: 1 | -1) => void;
  edit: () => void;
}

function Row({ action, isFirst, isLast, isChanged, move, edit }: RowProps) {
  const { id, label, isHidden = false, isOwn = false, top = [], on, does, model } = action;
  const models = useSetting("ai.models");
  const shortcut = useShortcut(commandOf(action));
  const isTop = top.length > 0;
  const remove = async () => {
    const choice = await ask(`Delete “${label}”?`, "It leaves the menus.", [
      { id: "yes", label: "Delete" },
    ]);
    if (choice) await change(id, undefined);
  };
  return (
    <li className="flex items-center gap-1 py-1">
      <span className={`min-w-0 flex-1 truncate ${isHidden ? "text-secondary line-through" : ""}`}>
        {label}
        {shortcut && <span className="ml-2 text-xs text-secondary">{shortcut}</span>}
      </span>
      {(does !== "own" || on.some((spot) => spot !== "agent" && spot !== "task")) && (
        <select
          aria-label={`Model for ${label}`}
          className="h-6 w-32 rounded-[3px] bg-sidebar px-1 text-xs"
          value={model !== undefined && model in models ? model : ""}
          onChange={(event) => run(() => change(id, { model: event.target.value || undefined }))}
        >
          <option value="">Usual model</option>
          {Object.keys(models).map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      )}
      <IconButton
        label={isTop ? `Put ${label} in the submenu` : `Put ${label} at the top level`}
        icon={isTop ? PinOff : Pin}
        size={13}
        onClick={() => run(() => change(id, { isTop: !isTop }))}
      />
      <IconButton
        label={`Move ${label} up`}
        icon={ArrowUp}
        size={13}
        disabled={isFirst}
        onClick={() => move(-1)}
      />
      <IconButton
        label={`Move ${label} down`}
        icon={ArrowDown}
        size={13}
        disabled={isLast}
        onClick={() => move(1)}
      />
      <IconButton
        label={isHidden ? `Show ${label}` : `Hide ${label}`}
        icon={isHidden ? EyeOff : Eye}
        size={13}
        onClick={() => run(() => change(id, { isHidden: isHidden ? undefined : true }))}
      />
      {isOwn ? (
        <>
          <IconButton label={`Change ${label}`} icon={Pencil} size={13} onClick={edit} />
          <IconButton
            label={`Delete ${label}`}
            icon={Trash2}
            size={13}
            onClick={() => run(remove)}
          />
        </>
      ) : (
        isChanged && (
          <button
            type="button"
            className="text-xs text-secondary hover:text-primary"
            aria-label={`Reset ${label}`}
            onClick={() => run(() => change(id, undefined))}
          >
            Reset
          </button>
        )
      )}
    </li>
  );
}

const WAYS = { ask: "Answers", edit: "Changes the text", agent: "Starts an agent" } as const;
type OwnWay = keyof typeof WAYS;

/** A name in the settings that nothing else has. */
export function idFor(name: string, taken: string[]) {
  const plain = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
  const base = `my-${plain || "action"}`;
  let id = base;
  for (let count = 2; taken.includes(id); count += 1) id = `${base}-${count}`;
  return id;
}

function ActionForm({ id, spot, done }: { id: string; spot: Spot; done: () => void }) {
  const known = setting("ai.actions")[id];
  const [name, setName] = useState(known?.name ?? "");
  const [wish, setWish] = useState(known?.wish ?? "");
  const [does, setDoes] = useState<OwnWay>(known?.does ?? "ask");
  const [on, setOn] = useState<string[]>(known?.on ?? [spot]);
  const field = useId();
  const spots = ALL_SPOTS.filter((one) => does !== "edit" || canEdit(one));
  const chosen = on.filter((one) => spots.includes(one as Spot));
  const isReady = name.trim() !== "" && chosen.length > 0;
  const save = async () => {
    const own = id || idFor(name, Object.keys(setting("ai.actions")));
    await change(own, { name: name.trim(), wish: wish.trim(), does, on: chosen });
    done();
  };
  const row = "contents [&>label]:text-secondary";
  return (
    <form
      className="grid grid-cols-[7rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (isReady) run(save);
      }}
    >
      <div className={row}>
        <label htmlFor={`${field}-name`}>Name</label>
        <input
          id={`${field}-name`}
          className="field"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className={row}>
        <label htmlFor={`${field}-wish`}>Instruction</label>
        <textarea
          id={`${field}-wish`}
          className="field h-auto resize-y py-1"
          rows={3}
          placeholder="{it} is what was clicked. Leave it empty to be asked."
          value={wish}
          onChange={(event) => setWish(event.target.value)}
        />
      </div>
      <div className={row}>
        <label htmlFor={`${field}-does`}>It</label>
        <select
          id={`${field}-does`}
          className="field"
          value={does}
          onChange={(event) => setDoes(event.target.value as OwnWay)}
        >
          {Object.entries(WAYS).map(([way, label]) => (
            <option key={way} value={way}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="contents">
        <legend className="float-left text-secondary">For</legend>
        <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
          {spots.map((one) => (
            <label key={one} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={on.includes(one)}
                onChange={({ target }) =>
                  setOn(target.checked ? [...on, one] : on.filter((other) => other !== one))
                }
              />
              {SPOTS[one]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="col-start-2 flex gap-1.5">
        <button type="submit" className="button button-primary" disabled={!isReady}>
          Save
        </button>
        <button type="button" className="button" onClick={done}>
          Cancel
        </button>
        {id !== "" && (
          <button
            type="button"
            className="button"
            onClick={() => runCommand("workbench.action.openGlobalKeybindings")}
          >
            Shortcut…
          </button>
        )}
      </div>
    </form>
  );
}
