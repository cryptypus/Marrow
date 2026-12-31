import { FileJson, RotateCcw } from "lucide-react";
import { Fragment, useId, useRef, useState } from "react";
import { create } from "zustand";

import { runCommand } from "../commands/registry";
import { IconButton } from "../components/IconButton";
import { togglePart } from "../components/parts";
import { type Bar, barOf, type Part, PART_NAMES, PARTS, partsOf } from "../layout/parts";
import { run } from "../stores/notifications";
import { useProject } from "../stores/project";
import { changeSetting, useSettings } from "../stores/settings";
import { browseForShell, setDefaultShell, shellFor } from "../terminals/terminals";
import { useScrollMemory } from "../utils/scrollMemory";
import { type Definition, problemWith, type SettingKey, SETTINGS, type Settings } from "./schema";

/** What is typed into the field above the settings. */
export const useSettingsSearch = create<{ text: string }>()(() => ({ text: "" }));

const ALL = Object.entries(SETTINGS) as [SettingKey, Definition][];
const GROUPS = [...new Set(ALL.map(([, { group }]) => group))];

/** Every setting, with the user's `settings.json` behind it. */
export function SettingsEditor() {
  const { values, own, problems, locked } = useSettings();
  const text = useSettingsSearch((state) => state.text);
  const scroller = useRef<HTMLDivElement>(null);
  useScrollMemory("settings", scroller);
  const wanted = text.trim().toLowerCase().split(/\s+/);
  const shown = ALL.filter(([key, { title, description, group }]) => {
    const words = `${key} ${title} ${description} ${group}`.toLowerCase();
    return wanted.every((word) => words.includes(word));
  });
  return (
    <div className="@container flex h-full flex-col">
      <div className="flex flex-none items-center gap-2 px-6 pt-4 pb-3 @3xl:pl-56">
        <input
          type="search"
          data-autofocus
          aria-label="Search settings"
          placeholder="Search settings"
          className="field w-full max-w-xl"
          value={text}
          onChange={(event) => useSettingsSearch.setState({ text: event.target.value })}
        />
        <IconButton
          label="Open settings.json"
          icon={FileJson}
          command="workbench.action.openSettingsJson"
        />
      </div>
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Groups" className="hidden w-56 flex-none px-6 @3xl:block">
          {GROUPS.map((group) => (
            <button
              key={group}
              type="button"
              className="block h-7 text-secondary hover:text-primary"
              onClick={() => {
                useSettingsSearch.setState({ text: "" });
                requestAnimationFrame(() =>
                  document.getElementById(`settings-${group}`)?.scrollIntoView(),
                );
              }}
            >
              {group}
            </button>
          ))}
        </nav>
        <div ref={scroller} className="min-w-0 flex-1 overflow-y-auto px-6 pb-10 @3xl:pl-0">
          <div className="max-w-2xl">
            {problems.length > 0 && (
              <div role="alert" className="mb-4 space-y-1 text-medium">
                {problems.map((problem) => (
                  <p key={problem} className="wrap-anywhere">
                    {problem}
                  </p>
                ))}
              </div>
            )}
            {GROUPS.map((group) => {
              const inside = shown.filter(([, definition]) => definition.group === group);
              if (inside.length === 0) return null;
              return (
                <section key={group} id={`settings-${group}`} className="pb-5">
                  <h2 className="pb-1 text-base font-semibold">{group}</h2>
                  {inside.map(([key, definition]) => (
                    <Fragment key={key}>
                      <Setting
                        name={key}
                        definition={definition}
                        value={values[key]}
                        changed={key in own}
                        disabled={locked}
                      />
                      {key === "workbench.hiddenParts" && <PartsSetting disabled={locked} />}
                    </Fragment>
                  ))}
                </section>
              );
            })}
            {shown.length === 0 && <p className="text-secondary">No setting matches</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A tick for each part of the window. */
function PartsSetting({ disabled }: { disabled: boolean }) {
  const hidden = useSettings((state) => state.values["workbench.hiddenParts"]);
  const tick = (part: Part, isBar = false) => (
    <label key={part} className={`flex h-6 items-center gap-2 ${isBar ? "" : "pl-6"}`}>
      <input
        type="checkbox"
        className="size-4 accent-accent"
        checked={hidden[part] !== true}
        // Without its bar it cannot be seen either.
        disabled={disabled || (!isBar && hidden[barOf(part)] === true)}
        onChange={() => run(() => togglePart(part))}
      />
      {PART_NAMES[part]}
    </label>
  );
  return (
    <div className="gap-6 pb-3 @xl:columns-2">
      {(Object.keys(PARTS) as Bar[]).map((bar) => {
        const [, ...parts] = partsOf(bar);
        return (
          <fieldset key={bar} aria-label={PARTS[bar].title} className="break-inside-avoid pb-2">
            {tick(bar, true)}
            {parts.map((part) => tick(part))}
          </fieldset>
        );
      })}
    </div>
  );
}

interface SettingProps {
  name: SettingKey;
  definition: Definition;
  value: Settings[SettingKey];
  changed: boolean;
  disabled: boolean;
}

function Setting({ name, definition, value, changed, disabled }: SettingProps) {
  const id = useId();
  const change = (next: unknown) => void changeSetting(name, next as Settings[SettingKey]);
  const { title, description, type } = definition;
  const models = useSettings((state) => state.values["ai.models"]);
  return (
    <div className="group flex min-h-12 items-center gap-4 py-1.5">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} title={name}>
          {title}
        </label>
        <p className="text-xs text-secondary">{description}</p>
      </div>
      {changed && !disabled && (
        <span className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
          <IconButton
            label="Back to the default"
            icon={RotateCcw}
            onClick={() => void changeSetting(name, undefined)}
          />
        </span>
      )}
      {type === "boolean" && (
        <input
          id={id}
          type="checkbox"
          className="size-4 accent-accent"
          checked={value === true}
          disabled={disabled}
          onChange={(event) => change(event.target.checked)}
        />
      )}
      {type === "choice" && (
        <select
          id={id}
          className="field w-52"
          value={String(value)}
          disabled={disabled}
          onChange={(event) => change(event.target.value)}
        >
          {Object.entries(definition.options).map(([option, label]) => (
            <option key={option} value={option}>
              {label}
            </option>
          ))}
        </select>
      )}
      {type === "shell" && <ShellSetting id={id} value={String(value)} disabled={disabled} />}
      {(type === "string" || type === "number") && (
        <TextSetting
          // Starts again with a value that was changed elsewhere.
          key={String(value)}
          id={id}
          name={name}
          value={value as string | number}
          disabled={disabled}
          change={change}
        />
      )}
      {type === "model" && (
        <select
          id={id}
          className="field w-52"
          value={String(value)}
          disabled={disabled}
          onChange={(event) => change(event.target.value)}
        >
          <option value="">
            {name === "ai.model.completions" || name === "ai.model.meaning" ? "Off" : "None"}
          </option>
          {Object.keys(models).map((one) => (
            <option key={one} value={one}>
              {one}
            </option>
          ))}
        </select>
      )}
      {type === "models" && (
        <button
          id={id}
          type="button"
          className="button w-52"
          onClick={() => runCommand("marrow.ai.setUp")}
        >
          Set up models
        </button>
      )}
      {name !== "workbench.hiddenParts" &&
        ["patterns", "servers", "tools", "lists", "actions", "roles", "texts"].includes(type) && (
          <button
            id={id}
            type="button"
            className="button w-52"
            onClick={() => runCommand("workbench.action.openSettingsJson")}
          >
            Edit in settings.json
          </button>
        )}
    </div>
  );
}

/** The shells of this computer, and a way to use any other program. */
function ShellSetting({ id, value, disabled }: { id: string; value: string; disabled: boolean }) {
  const shells = useProject((state) => state.shells);
  const chosen = value.trim() === "" ? undefined : shellFor(value, shells);
  const isKnown = shells.some(({ path }) => path === chosen?.path);
  return (
    <select
      id={id}
      className="field w-52"
      title={chosen?.path}
      value={isKnown ? chosen?.name : value.trim()}
      disabled={disabled}
      onChange={({ target }) => {
        if (target.value === BROWSE) run(browseForShell);
        else void setDefaultShell(target.value);
      }}
    >
      <option value="">{`The system's own (${shells[0]?.name ?? "none found"})`}</option>
      {shells.map(({ name, path }) => (
        <option key={path} value={name}>
          {name}
        </option>
      ))}
      {chosen && !isKnown && <option value={value.trim()}>{chosen.name}</option>}
      <option value={BROWSE}>Another program…</option>
    </select>
  );
}

/** Not the name of any program. */
const BROWSE = "?browse";

interface TextSettingProps {
  id: string;
  name: SettingKey;
  value: string | number;
  disabled: boolean;
  change: (value: string | number) => void;
}

/** Saved when it is finished, because half a number is not what anyone wants. */
function TextSetting({ id, name, value, disabled, change }: TextSettingProps) {
  const [text, setText] = useState(String(value));
  const isNumber = typeof value === "number";
  const next = isNumber ? Number(text) : text;
  const problem = isNumber && text.trim() === "" ? "must be a number" : problemWith(name, next);
  const save = () => {
    if (!problem && next !== value) change(next);
  };
  return (
    <span className="relative">
      <input
        id={id}
        className={`field w-52 ${problem ? "border-critical" : ""}`}
        inputMode={isNumber ? "decimal" : "text"}
        spellCheck={false}
        aria-invalid={problem !== undefined}
        value={text}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => event.key === "Enter" && save()}
      />
      {problem && (
        <span
          role="alert"
          className="overlay absolute top-full right-0 z-10 px-2 py-1 text-critical"
        >
          {`It ${problem}.`}
        </span>
      )}
    </span>
  );
}
