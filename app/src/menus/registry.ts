/**
 * What a right click offers, in one list. An entry names a place, a command and what the command
 * gets, so there is nothing that only a menu can do.
 */
import type { LucideIcon } from "lucide-react";

import { commandById, isEnabled, registerCommand, runMenuCommand } from "../commands/registry";
import type { MenuEntry } from "../components/Menu";
import { setting } from "../stores/settings";
import type { Places } from "./places";

export interface MenuItem<At> {
  command: string;
  /** The title of the command, if left out. */
  label?: string | ((at: At) => string);
  icon?: LucideIcon;
  /** Rarer entries are behind this word. */
  submenu?: string;
  /** Left out where it does not apply. */
  when?: (at: At) => boolean;
  /** Why it cannot be done just now. It is grey then. */
  unless?: (at: At) => string | undefined | Promise<string | undefined>;
  /** What the command gets. */
  with?: (at: At) => unknown;
  /** Makes the command, if it is only about what was clicked. It gets just that. */
  run?: (at: At) => unknown;
}

const groups = new Map<keyof Places, MenuItem<never>[][]>();

/** Adds groups of entries to a place, which a line parts from each other. */
export function defineMenu<P extends keyof Places>(place: P, ...more: MenuItem<Places[P]>[][]) {
  groups.set(place, [...(groups.get(place) ?? []), ...(more as MenuItem<never>[][])]);
  for (const { command, label, run } of more.flat()) {
    if (!run) continue;
    registerCommand(command, {
      title: typeof label === "string" ? label : command,
      hidden: true,
      menuOnly: true,
      run: run as () => unknown,
    });
  }
}

interface AiGroup {
  first: MenuItem<unknown>[];
  rest: MenuItem<unknown>[];
}
/** What AI offers depends on what the user made of it, so it is asked for each time. */
let aiGroup: (<P extends keyof Places>(place: P, at: Places[P]) => AiGroup) | undefined;
export const setAiGroup = (group: typeof aiGroup) => (aiGroup = group);

/** What enabled plugins contribute to right-click menus. */
let pluginMenuGroup:
  | (<P extends keyof Places>(place: P, at: Places[P]) => MenuItem<unknown>[])
  | undefined;
export const setPluginMenuGroup = (group: typeof pluginMenuGroup) => (pluginMenuGroup = group);

/** Every place with the commands it can offer. */
export const allMenus = () =>
  [...groups].map(([place, items]) => ({
    place,
    commands: items.flat().map(({ command }) => command),
  }));

const words = (label: string) => label.replace(/^./, (letter) => letter.toUpperCase());

function entryOf<At>(item: MenuItem<At>, at: At): MenuEntry[] {
  const { command, label, icon, when, unless, run } = item;
  const known = commandById(command);
  if (!known || when?.(at) === false || (!run && !isEnabled(command))) return [];
  const why = unless?.(at);
  const shown = typeof label === "function" ? label(at) : (label ?? known.title);
  const given = run ? at : item.with?.(at);
  return [
    {
      label: words(shown),
      command,
      ...(icon ? { icon } : {}),
      ...(why === undefined ? {} : { why }),
      // After the menu has given the focus back.
      run: () => setTimeout(() => runMenuCommand(command, given)),
    },
  ];
}

/** The menu for what was clicked. */
export function menuFor<P extends keyof Places>(place: P, at: Places[P]): MenuEntry[] {
  const hidden = setting("menus.hidden");
  const ai = aiGroup?.(place, at) ?? { first: [], rest: [] };
  const pluginItems = pluginMenuGroup?.(place, at) ?? [];
  const [usual, ...more] = (groups.get(place) ?? []) as unknown as MenuItem<Places[P]>[][];
  const sections = [ai.first, usual ?? [], ai.rest, ...more, pluginItems].map((group) => {
    const entries: MenuEntry[] = [];
    const inside = new Map<string, MenuEntry[]>();
    for (const item of group) {
      if (hidden[item.command] === true) continue;
      const entry = entryOf(item, at);
      if (entry.length === 0) continue;
      if (item.submenu === undefined) {
        entries.push(...entry);
        continue;
      }
      const known = inside.get(item.submenu);
      if (known) {
        known.push(...entry);
        continue;
      }
      inside.set(item.submenu, entry);
      entries.push({ label: item.submenu, items: entry });
    }
    return entries;
  });
  // Added by the user. What needs to know what was clicked cannot be among them.
  const added = (setting("menus.extra")[place] ?? []).flatMap((command) =>
    commandById(command)?.hidden === true ? [] : entryOf({ command }, undefined),
  );
  return [...sections, added]
    .filter((section) => section.length > 0)
    .flatMap((section, index) => (index > 0 ? ["separator" as const, ...section] : section));
}
