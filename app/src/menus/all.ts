/** Fills the list. Called once, after the commands are there. */
import { defineAiMenus } from "./aiMenus";
import { defineDebugMenus } from "./debugMenus";
import { defineEditorMenus } from "./editorMenus";
import { defineFileMenus } from "./fileMenus";
import { defineGitMenus } from "./gitMenus";
import { definePeopleMenus } from "./peopleMenus";
import { defineTerminalMenus } from "./terminalMenus";

export function defineMenus() {
  defineEditorMenus();
  defineDebugMenus();
  defineFileMenus();
  defineTerminalMenus();
  defineGitMenus();
  definePeopleMenus();
  defineAiMenus();
}
