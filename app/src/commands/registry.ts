/**
 * Every action a user can take, by name. Menus, shortcuts, buttons and the palette all run these,
 * and later an agent will too. Names are VS Code's where VS Code has the same action, so existing
 * `keybindings.json` files keep working.
 */
import type { BrowserViewport } from "../browser/viewport";
import type { Part } from "../layout/parts";
import type { CallTarget } from "../languages/calls";
import { messageOf } from "../host/bridge";
import type { Places } from "../menus/places";
import { notify } from "../stores/notifications";
import type { ViewKind } from "../viewers/kinds";
import { checkArguments } from "./arguments";

/** Commands that take an argument, and which. All others take none. */
export interface CommandArguments {
  "marrow.debug.toggleException": { sessionId: number; filter: string };
  "explorer.newFile": string | undefined;
  "explorer.drop": { paths: string[]; folder: string; copy: boolean };
  "marrow.files.openDropped": { paths: string[]; group?: string };
  "explorer.newFolder": string | undefined;
  "marrow.architecture.calls": CallTarget | undefined;
  "marrow.agents.dismiss": string;
  "vscode.open": {
    path: string;
    line?: number;
    column?: number;
    preview?: boolean;
    group?: string;
  };
  "vscode.openFolder": { path?: string; newWindow?: boolean } | undefined;
  "vscode.diff": { path: string; staged: boolean };
  "workbench.action.openSettings": { search?: string } | undefined;
  "workbench.action.quickOpen": { text?: string } | undefined;
  "workbench.action.findInFiles":
    | { query?: string; include?: string; replace?: boolean }
    | undefined;
  "workbench.action.terminal.sendSequence": { text: string };
  "workbench.action.terminal.new": { cwd?: string; shell?: string; run?: string } | undefined;
  "workbench.action.reopenWithEditor": { as: ViewKind } | undefined;
  /** Shows or hides a part of the window. */
  "marrow.ui.toggle": { part: Part };
  "marrow.viewer.goTo": { page: number } | undefined;
  /** A project that is live, and a folder for it that is there already. */
  "marrow.live.join": { project?: string; folder?: string } | undefined;
  /** A file for the next message in the chat. */
  "marrow.ai.addFile": { path: string };
  "marrow.ai.addTerminal": { terminal: number; selected?: string };
  "marrow.files.copyPath": { paths: string[] };
  "marrow.files.copyRelativePath": { paths: string[] };
  "marrow.problem.copy": { message: string };
  "marrow.debug.editWatch": Places["debug.watch"];
  "marrow.debug.setValue": Places["debug.variable"];
  "marrow.breakpoint.edit": {
    what: "condition" | "hits" | "log";
    path: string;
    line: number;
  };
  "marrow.setLanguage": { language: string } | undefined;
  "marrow.browser.open": { url?: string } | undefined;
  "simpleBrowser.show": { url?: string } | undefined;
  "marrow.browser.new": { url?: string } | undefined;
  "marrow.browser.viewport": { viewport: BrowserViewport; group: string; tab: string } | undefined;
  "marrow.plugins.open": { id: string };
  "marrow.plugins.enable": { id: string };
  "marrow.plugins.disable": { id: string };
  "marrow.plugins.editSource": { id: string };
  "marrow.plugins.resetSettings": { id: string };
  "marrow.plugins.remove": { id: string };
  "marrow.plugins.applyAppearance": { id: string | null };
  "marrow.plugins.buttons": { place: "toolbar" | "statusBar" };
}

export type CommandArgs<I extends string> = I extends keyof CommandArguments
  ? undefined extends CommandArguments[I]
    ? [args?: CommandArguments[I]]
    : [args: CommandArguments[I]]
  : [];

export interface Command {
  id: string;
  title: string;
  /** Shown before the title in the palette, as in `Git: Commit`. */
  category?: string;
  /** Default shortcuts. `mod` is Cmd on macOS and Ctrl elsewhere. */
  keys?: string | string[];
  /** Used on macOS instead of `keys`. */
  mac?: string | string[];
  /** Where the shortcut works, such as `terminalFocus`. */
  when?: string;
  /** The shortcut works in a terminal too, instead of going to the shell. */
  inTerminal?: boolean;
  /** Whether the command applies right now. It is not offered otherwise. */
  enabled?: () => boolean;
  /** Whether a toggle command is currently on (shown with a tick in menus). */
  checked?: () => boolean;
  /** Not in the palette, because it needs an argument or makes sense only in its place. */
  hidden?: boolean;
  menuOnly?: boolean;
  run: (args?: unknown) => unknown;
}

type Definition<I extends string> = Omit<Command, "id" | "run"> & {
  run: (...args: CommandArgs<I>) => unknown;
};

const commands = new Map<string, Command>();

export function registerCommand<I extends string>(id: I, definition: Definition<I>) {
  if (commands.has(id)) throw new Error(`The command ${id} is registered twice`);
  commands.set(id, { ...definition, id, run: definition.run as Command["run"] });
}

/** For commands that the user made and took away again. */
export const forgetCommand = (id: string) => void commands.delete(id);

/** Registers several commands of one kind. */
export function registerCommands(
  category: string | undefined,
  definitions: Record<string, Omit<Command, "id">>,
) {
  for (const [id, definition] of Object.entries(definitions)) {
    registerCommand(id, { ...(category ? { category } : {}), ...definition });
  }
}

export const allCommands = (): Command[] => [...commands.values()];
export const commandById = (id: string): Command | undefined => commands.get(id);
export const isEnabled = (id: string) => commands.get(id)?.enabled?.() !== false;

/** Runs a command and gives its result. It fails if the command does. */
async function dispatch(id: string, args: unknown, fromMenu: boolean): Promise<unknown> {
  const command = commands.get(id);
  if (!command) throw new Error(`There is no command ${id}`);
  if (command.menuOnly && !fromMenu) throw new Error(`Command "${id}" needs a menu selection.`);
  checkArguments(id, args, fromMenu);
  if (command.enabled?.() === false) return undefined;
  return await command.run(args);
}

export function executeCommand<I extends string>(id: I, ...[args]: CommandArgs<I>) {
  return dispatch(id, args, false);
}

/** Only menu builders can supply a live selection, such as a terminal or editor. */
export function runMenuCommand(id: string, selection: unknown) {
  dispatch(id, selection, true).catch((error: unknown) => notify(messageOf(error)));
}

/** Runs a command for the user, who is told if it fails. */
export function runCommand<I extends string>(id: I, ...args: CommandArgs<I>) {
  executeCommand(id, ...args).catch((error: unknown) => notify(messageOf(error)));
}
