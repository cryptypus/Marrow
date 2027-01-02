/** The menu bar at the top of the screen, which macOS expects instead of menus in the window. */
import {
  CheckMenuItem,
  Menu,
  MenuItem as NativeItem,
  PredefinedMenuItem,
  Submenu,
} from "@tauri-apps/api/menu";

import { commandById, runCommand } from "../commands/registry";
import { shortcutFor, useShortcuts } from "../commands/shortcuts";
import { run } from "../stores/notifications";
import { useSettings } from "../stores/settings";
import { type MenuItem, MENUS } from "./menus";

const KEYS: Record<string, string> = { cmd: "Cmd", ctrl: "Ctrl", alt: "Alt", shift: "Shift" };

/** Tauri's form. Shortcuts of two presses cannot be shown there. */
function accelerator(id: string): string | undefined {
  const keys = shortcutFor(id, useShortcuts.getState().rules);
  if (!keys || keys.includes(" ")) return undefined;
  return keys
    .split("+")
    .map((part) => KEYS[part] ?? part.toUpperCase())
    .join("+");
}

/** These act on whatever has the focus, also in fields, which only the system can do. */
const NATIVE: Record<string, "Cut" | "Copy" | "Paste" | "SelectAll"> = {
  "editor.action.clipboardCutAction": "Cut",
  "editor.action.clipboardCopyAction": "Copy",
  "editor.action.clipboardPasteAction": "Paste",
  "editor.action.selectAll": "SelectAll",
};

async function build(
  item: MenuItem,
): Promise<CheckMenuItem | NativeItem | PredefinedMenuItem | Submenu> {
  if (item === "-") return PredefinedMenuItem.new({ item: "Separator" });
  if (typeof item !== "string") {
    return Submenu.new({ text: item.title, items: await Promise.all(item.items.map(build)) });
  }
  const native = NATIVE[item];
  if (native) return PredefinedMenuItem.new({ item: native });
  const command = commandById(item);
  const keys = accelerator(item);
  if (command?.checked) {
    return CheckMenuItem.new({
      text: command.title,
      checked: command.checked(),
      action: () => runCommand(item),
      ...(keys ? { accelerator: keys } : {}),
    });
  }
  return NativeItem.new({
    text: command?.title ?? item,
    action: () => runCommand(item),
    ...(keys ? { accelerator: keys } : {}),
  });
}

async function show() {
  const own = await Submenu.new({
    text: "Marrow",
    items: await Promise.all([
      build("workbench.action.showAboutDialog"),
      build("-"),
      build("workbench.action.openSettings"),
      build("-"),
      PredefinedMenuItem.new({ item: "Hide" }),
      PredefinedMenuItem.new({ item: "HideOthers" }),
      PredefinedMenuItem.new({ item: "ShowAll" }),
      build("-"),
      PredefinedMenuItem.new({ item: "Quit" }),
    ]),
  });
  const menus = await Promise.all(
    MENUS.map(async ({ title, items }) =>
      Submenu.new({
        text: title,
        // About belongs in the application menu on macOS.
        items: await Promise.all(
          items.filter((item) => item !== "workbench.action.showAboutDialog").map(build),
        ),
      }),
    ),
  );
  await (await Menu.new({ items: [own, ...menus] })).setAsAppMenu();
}

export function startMacMenu() {
  run(show);
  useShortcuts.subscribe(({ rules }, before) => {
    if (rules !== before.rules) run(show);
  });
  useSettings.subscribe(({ values }, before) => {
    if (values["files.autoSave"] !== before.values["files.autoSave"]) run(show);
  });
}
