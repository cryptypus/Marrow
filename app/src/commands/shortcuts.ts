/** Finds the command for a key press, from the defaults, the chosen preset and the user's file. */
import { useEffect } from "react";
import { create } from "zustand";

import { activeCodeEditor } from "../editors/active";
import { editorKeybindings } from "../editors/internals";
import { host, isHostError, messageOf } from "../host/bridge";
import { readJson } from "../settings/file";
import { notify } from "../stores/notifications";
import { useOverlay } from "../stores/overlay";
import { isMac, useProject } from "../stores/project";
import { useSettings } from "../stores/settings";
import { join, samePath } from "../utils/paths";
import { context } from "./context";
import { KEYMAPS } from "./keymaps";
import { keysLabel, parseKeys, pressOf } from "./keys";
import { allCommands, commandById, runCommand } from "./registry";
import { evaluate } from "./when";

/** An entry of `keybindings.json`. A command that starts with `-` takes a shortcut away. */
export interface Keybinding {
  key: string;
  command: string;
  when?: string;
  args?: unknown;
}

export interface Rule extends Keybinding {
  /** Monaco handles its own shortcuts itself unless they were changed. */
  source: "editor" | "default" | "preset" | "user";
}

interface ShortcutState {
  rules: Rule[];
  user: Keybinding[];
  /** The file is damaged, so shortcuts cannot be changed on the page. */
  locked: boolean;
  /** The first of two key presses, while the second is awaited. */
  pending: string | undefined;
}

export const useShortcuts = create<ShortcutState>()(() => ({
  rules: [],
  user: [],
  locked: false,
  pending: undefined,
}));

export const keybindingsFile = () => join(useProject.getState().boot.dataDir, "keybindings.json");

/** Later rules win. Those that start with `-` remove what is above them. */
export function buildRules(lists: Rule[]): Rule[] {
  return lists.reduce<Rule[]>((rules, rule) => {
    if (!rule.command.startsWith("-")) return [...rules, rule];
    const command = rule.command.slice(1);
    return rules.filter(
      (other) => other.command !== command || (rule.key !== "" && other.key !== rule.key),
    );
  }, []);
}

function normalized(bindings: Keybinding[], source: Rule["source"]): Rule[] {
  const mac = isMac();
  return bindings.flatMap((binding) => {
    const key = binding.key === "" ? "" : parseKeys(binding.key, mac);
    return key === undefined ? [] : [{ ...binding, key, source }];
  });
}

function defaults(): Rule[] {
  const mac = isMac();
  return allCommands().flatMap(({ id, keys, mac: macKeys, when }) => {
    const chosen = (mac ? macKeys : undefined) ?? keys ?? [];
    // The last one is what menus show, so the main one goes there.
    const bindings = [chosen]
      .flat()
      .toReversed()
      .map((key) => ({ key, command: id, ...(when ? { when } : {}) }));
    return normalized(bindings, "default");
  });
}

export function rebuildShortcuts() {
  const { user } = useShortcuts.getState();
  const preset = KEYMAPS[useSettings.getState().values["marrow.keymap"]];
  const editor = editorKeybindings().map(([command, key]) => ({ command, key }));
  // A preset moves a command to its own shortcut instead of adding a second one.
  const moved = [...new Set(preset.map(({ command }) => command))];
  const removals = moved.map((command) => ({ command: `-${command}`, key: "" }));
  useShortcuts.setState({
    rules: buildRules([
      ...normalized(editor, "editor"),
      ...defaults(),
      ...normalized([...removals, ...preset], "preset"),
      ...normalized(user, "user"),
    ]),
  });
}

export async function loadShortcuts() {
  let text = "";
  try {
    text = new TextDecoder().decode(await host.read(keybindingsFile()));
  } catch (error) {
    if (!isHostError(error) || error.code !== "EntryNotFound") notify(messageOf(error));
  }
  const value = text.trim() === "" ? [] : readJson(text);
  const valid = Array.isArray(value);
  if (!valid) notify("keybindings.json is not a valid list, so your own shortcuts are not in use.");
  const user = valid ? value.filter(isKeybinding) : [];
  useShortcuts.setState({ user, locked: !valid });
  rebuildShortcuts();
}

function isKeybinding(value: unknown): value is Keybinding {
  if (typeof value !== "object" || value === null) return false;
  const { key, command, when } = value as Record<string, unknown>;
  return (
    typeof key === "string" &&
    typeof command === "string" &&
    (when === undefined || typeof when === "string")
  );
}

/** Call with files that changed on the disk. */
export function shortcutsChanged(paths: string[]) {
  if (paths.some((path) => samePath(path, keybindingsFile()))) void loadShortcuts();
}

let writing: Promise<void> = Promise.resolve();

/** Gives a command another shortcut, none with `""`, or its default again with `undefined`. */
export function changeShortcut(command: string, key: string | undefined) {
  const change = async () => {
    const { user, locked, rules } = useShortcuts.getState();
    if (locked) throw new Error("keybindings.json is damaged. Repair it first.");
    const others = user.filter((one) => one.command !== command && one.command !== `-${command}`);
    const when = rules.find((rule) => rule.command === command)?.when;
    const next = [...others];
    if (key !== undefined) next.push({ key: "", command: `-${command}` });
    if (key) next.push({ key, command, ...(when ? { when } : {}) });
    const text = `${JSON.stringify(next, null, 2)}\n`;
    const bytes = new TextEncoder().encode(text);
    await host.write(keybindingsFile(), bytes, { create: true, overwrite: true });
    useShortcuts.setState({ user: next });
    rebuildShortcuts();
  };
  writing = writing.then(change).catch((error: unknown) => notify(messageOf(error)));
  return writing;
}

/** The web view does these by itself, so no rule holds their keys. */
const BUILT_IN: Record<string, string> = {
  "editor.action.clipboardCutAction": "mod+x",
  "editor.action.clipboardCopyAction": "mod+c",
  "editor.action.clipboardPasteAction": "mod+v",
};

/**
 * The shortcut that menus show for a command. The last rule wins, as in VS Code, but Monaco lists
 * the main shortcut of its actions first.
 */
export function shortcutFor(command: string, rules: Rule[]): string | undefined {
  const own = rules.filter((rule) => rule.command === command);
  const rule = own.findLast(({ source }) => source !== "editor") ?? own[0];
  return rule?.key ?? BUILT_IN[command]?.replace("mod", isMac() ? "cmd" : "ctrl");
}

/** The shortcut of a command as menus show it. */
export function useShortcut(command: string): string | undefined {
  const keys = useShortcuts(({ rules }) => (command ? shortcutFor(command, rules) : undefined));
  return keys === undefined ? undefined : keysLabel(keys, isMac());
}

function applies(rule: Rule): boolean {
  if (rule.source === "editor") return context("editorFocus") === true;
  if (context("terminalFocus") === true && !worksInTerminal(rule)) return false;
  if (!rule.when) return true;
  try {
    return evaluate(rule.when, context);
  } catch {
    return false;
  }
}

/** Most keys belong to the shell. Cmd never does. */
function worksInTerminal({ command, key, when, source }: Rule): boolean {
  if (key.includes("cmd+") || when?.includes("terminalFocus")) return true;
  return source === "user" || commandById(command)?.inTerminal === true;
}

let recording = false;

/** While the user is choosing a new shortcut, key presses must not run commands. */
export function setRecording(active: boolean) {
  recording = active;
}

function execute({ command, args }: Rule) {
  if (commandById(command)) (runCommand as (id: string, args?: unknown) => void)(command, args);
  else activeCodeEditor()?.trigger("keyboard", command, args ?? null);
}

/** Whether the press was used up. */
export function handlePress(press: string): boolean {
  const { rules, pending } = useShortcuts.getState();
  const keys = pending ? `${pending} ${press}` : press;
  const matches = rules.filter(
    (rule) => (rule.key === keys || rule.key.startsWith(`${keys} `)) && applies(rule),
  );
  const winner = matches.at(-1);
  if (!winner) {
    if (pending) useShortcuts.setState({ pending: undefined });
    // A shortcut that was taken from the editor must not reach it.
    return pending !== undefined || (context("editorFocus") === true && wasRemoved(keys, rules));
  }
  if (winner.key !== keys) {
    useShortcuts.setState({ pending: keys });
    return true;
  }
  if (pending) useShortcuts.setState({ pending: undefined });
  // Monaco knows best when its own shortcuts apply, such as Tab in a list of suggestions.
  if (winner.source === "editor" && !pending) return false;
  // Behind an open dialog only the palette commands make sense.
  if (useOverlay.getState().overlay && !winner.command.startsWith("workbench.action.quickOpen")) {
    return winner.command.startsWith("workbench.");
  }
  execute(winner);
  return true;
}

function wasRemoved(keys: string, rules: Rule[]): boolean {
  if (rules.some((rule) => rule.key === keys && rule.source === "editor")) return false;
  return editorKeybindings().some(([, key]) => key === keys);
}

/** Browser shortcuts that must never reload, print, zoom, or navigate the web view. */
const BROWSER_SHORTCUTS = new Set([
  "ctrl+r",
  "ctrl+shift+r",
  "cmd+r",
  "cmd+shift+r",
  "f5",
  "ctrl+f5",
  "shift+f5",
  "cmd+f5",
  "ctrl+f",
  "cmd+f",
  "ctrl+g",
  "cmd+g",
  "ctrl+shift+g",
  "cmd+shift+g",
  "f3",
  "shift+f3",
  "ctrl+f3",
  "ctrl+shift+f3",
  "f7",
  "ctrl+p",
  "cmd+p",
  "ctrl+shift+p",
  "cmd+shift+p",
  "ctrl+s",
  "cmd+s",
  "ctrl+shift+s",
  "cmd+shift+s",
  "ctrl+o",
  "cmd+o",
  "ctrl+u",
  "cmd+u",
  "ctrl+h",
  "cmd+h",
  "ctrl+j",
  "cmd+j",
  "ctrl+l",
  "cmd+l",
  "ctrl+d",
  "cmd+d",
  "ctrl+e",
  "cmd+e",
  "ctrl+k",
  "cmd+k",
  "ctrl+t",
  "cmd+t",
  "ctrl+shift+t",
  "cmd+shift+t",
  "ctrl+n",
  "cmd+n",
  "ctrl+shift+n",
  "cmd+shift+n",
  "ctrl+w",
  "cmd+w",
  "ctrl+shift+w",
  "cmd+shift+w",
  "ctrl+=",
  "ctrl+-",
  "ctrl+0",
  "ctrl+numpad_add",
  "ctrl+numpad_subtract",
  "ctrl+numpad0",
  "cmd+=",
  "cmd+-",
  "cmd+0",
  "cmd+numpad_add",
  "cmd+numpad_subtract",
  "cmd+numpad0",
  "alt+left",
  "alt+right",
]);

const BROWSER_KEYS = new Set([
  "BrowserBack",
  "BrowserForward",
  "BrowserRefresh",
  "BrowserHome",
  "BrowserSearch",
]);

/** Whether the web view's own default action for this key should be suppressed. */
export function isBrowserShortcut(press: string | undefined, key: string): boolean {
  return BROWSER_KEYS.has(key) || (press !== undefined && BROWSER_SHORTCUTS.has(press));
}

/** Navigation command for mouse back/forward buttons (buttons 3 and 4) or browser nav keys. */
export function navigationCommandForMouse(
  button: number,
): "workbench.action.navigateBack" | "workbench.action.navigateForward" | undefined {
  if (button === 3) return "workbench.action.navigateBack";
  if (button === 4) return "workbench.action.navigateForward";
  return undefined;
}

export function useGlobalShortcuts() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // While a word is being composed, keys belong to the input method.
      if (recording || event.isComposing) return;
      if (event.key === "BrowserBack" || event.key === "BrowserForward") {
        event.preventDefault();
        event.stopPropagation();
        if (!useOverlay.getState().overlay) {
          runCommand(
            event.key === "BrowserBack"
              ? "workbench.action.navigateBack"
              : "workbench.action.navigateForward",
          );
        }
        return;
      }
      const press = pressOf(event);
      if (press && handlePress(press)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // Prevent browser reload, print, find, zoom, etc. without blocking Monaco or xterm.
      if (isBrowserShortcut(press, event.key)) event.preventDefault();
    };
    const onMouseDown = (event: MouseEvent) => {
      if (navigationCommandForMouse(event.button)) event.preventDefault();
    };
    const onMouseUp = (event: MouseEvent) => {
      const command = navigationCommandForMouse(event.button);
      if (!command) return;
      if (event.target instanceof Element && event.target.closest("[data-browser]")) return;
      event.preventDefault();
      event.stopPropagation();
      if (!useOverlay.getState().overlay) runCommand(command);
    };
    const onAuxClick = (event: MouseEvent) => {
      if (navigationCommandForMouse(event.button)) event.preventDefault();
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("mousedown", onMouseDown, { capture: true });
    window.addEventListener("mouseup", onMouseUp, { capture: true });
    window.addEventListener("auxclick", onAuxClick, { capture: true });
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      window.removeEventListener("mousedown", onMouseDown, { capture: true });
      window.removeEventListener("mouseup", onMouseUp, { capture: true });
      window.removeEventListener("auxclick", onAuxClick, { capture: true });
      window.removeEventListener("wheel", onWheel);
    };
  }, []);
}
