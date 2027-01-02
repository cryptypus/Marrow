import type { ActionSetting } from "../agents/actionList";
import type { RoleSetting } from "../agents/roles";
import type { Model, ToolServer } from "../host/agents";

/**
 * Every setting Marrow has. The names are VS Code's where VS Code has the same setting, so files
 * and habits carry over. The settings page and `settings.json` are two views of these.
 */
interface Base {
  title: string;
  description: string;
  group: string;
  /** Only the user's own file counts: the value can start a program, or send something away. */
  ownOnly?: boolean;
}

export type Definition = Base &
  (
    | { type: "boolean"; default: boolean }
    | { type: "number"; default: number; min: number; max: number }
    | { type: "string"; default: string }
    /** The name of a shell that was found, or the path of any program. */
    | { type: "shell"; default: string }
    | { type: "choice"; default: string; options: Record<string, string> }
    | { type: "patterns"; default: Record<string, boolean> }
    | { type: "servers"; default: Record<string, ServerSetting> }
    /** Models by the name the user gives them. */
    | { type: "models"; default: Record<string, ModelSetting> }
    /** The name of one of them, or nothing. */
    | { type: "model"; default: string }
    | { type: "tools"; default: Record<string, ToolServer> }
    | { type: "actions"; default: Record<string, ActionSetting> }
    | { type: "roles"; default: Record<string, RoleSetting> }
    | { type: "texts"; default: Record<string, string> }
    /** Commands added to a place with a menu. */
    | { type: "lists"; default: Record<string, string[]> }
  );

export type ModelSetting = Omit<Model, "name">;

/** One entry of `marrow.languageServers`. `false` turns a built-in one off. */
export type ServerSetting =
  | false
  | { command: string; args?: string[]; languages: string[]; roots?: string[] };

const on = (...patterns: string[]) =>
  Object.fromEntries(patterns.map((pattern) => [pattern, true] as const));

export const SETTINGS = {
  "workbench.colorTheme": {
    group: "Appearance",
    title: "Theme",
    description: "Colours of the whole window.",
    type: "choice",
    default: "system",
    options: {
      system: "Like the system",
      dark: "Ayu dark",
      mirage: "Ayu mirage",
      light: "Ayu light",
      "high-contrast-dark": "High contrast dark",
      "high-contrast-light": "High contrast light",
    },
  },
  "window.zoomLevel": {
    group: "Appearance",
    title: "Zoom",
    description: "Size of everything in the window. Each step is 20%.",
    type: "number",
    default: 0,
    min: -4,
    max: 6,
  },
  "workbench.hiddenParts": {
    group: "Appearance",
    title: "Layout",
    description: "What the window shows. A right click on a bar changes the same.",
    type: "patterns",
    default: {},
    ownOnly: true,
  },
  "editor.lineNumbers": {
    group: "Editor",
    title: "Line numbers",
    description: "Beside the text.",
    type: "choice",
    default: "on",
    options: { on: "On", relative: "Relative to the cursor", off: "Off" },
  },
  "editor.fontFamily": {
    group: "Editor",
    title: "Code font",
    description: "Leave empty for JetBrains Mono, which comes with Marrow.",
    type: "string",
    default: "",
  },
  "editor.fontSize": {
    group: "Editor",
    title: "Code size",
    description: "In pixels.",
    type: "number",
    default: 13,
    min: 6,
    max: 60,
  },
  "editor.lineHeight": {
    group: "Editor",
    title: "Line height",
    description: "In pixels. 0 follows the size.",
    type: "number",
    default: 0,
    min: 0,
    max: 120,
  },
  "editor.fontLigatures": {
    group: "Editor",
    title: "Ligatures",
    description: "Joins letters such as => where the font can.",
    type: "boolean",
    default: false,
  },
  "editor.tabSize": {
    group: "Editor",
    title: "Tab size",
    description: "Width of a tab, where the file does not show its own.",
    type: "number",
    default: 4,
    min: 1,
    max: 16,
  },
  "editor.insertSpaces": {
    group: "Editor",
    title: "Indent with spaces",
    description: "Where the file does not show its own.",
    type: "boolean",
    default: true,
  },
  "editor.detectIndentation": {
    group: "Editor",
    title: "Detect indentation",
    description: "Take tabs or spaces, and their width, from the file.",
    type: "boolean",
    default: true,
  },
  "editor.wordWrap": {
    group: "Editor",
    title: "Wrap long lines",
    description: "Continue long lines on the next row.",
    type: "choice",
    default: "off",
    options: { off: "Off", on: "On" },
  },
  "editor.minimap.enabled": {
    group: "Editor",
    title: "Minimap",
    description: "A small picture of the file beside it.",
    type: "boolean",
    default: true,
  },
  "editor.stickyScroll.enabled": {
    group: "Editor",
    title: "Sticky scroll",
    description: "Keep the start of the current block in sight.",
    type: "boolean",
    default: true,
  },
  "editor.renderWhitespace": {
    group: "Editor",
    title: "Show spaces",
    description: "Marks spaces and tabs.",
    type: "choice",
    default: "selection",
    options: { none: "Never", selection: "In the selection", all: "Always" },
  },
  "editor.formatOnSave": {
    group: "Editor",
    title: "Format on save",
    description: "Uses the language server of the file.",
    type: "boolean",
    default: false,
  },
  "breadcrumbs.enabled": {
    group: "Editor",
    title: "Breadcrumbs",
    description: "The place in the project, above the text.",
    type: "boolean",
    default: true,
  },
  "files.autoSave": {
    group: "Files",
    title: "Autosave",
    description: "When unsaved changes are written to the file.",
    type: "choice",
    default: "off",
    options: {
      off: "Off",
      afterDelay: "After a delay",
      onFocusChange: "When the editor loses the focus",
      onWindowChange: "When the window loses the focus",
    },
  },
  "files.autoSaveDelay": {
    group: "Files",
    title: "Autosave delay",
    description: "In milliseconds.",
    type: "number",
    default: 1000,
    min: 100,
    max: 600_000,
  },
  "files.trimTrailingWhitespace": {
    group: "Files",
    title: "Remove spaces at line ends",
    description: "When saving.",
    type: "boolean",
    default: false,
  },
  "files.insertFinalNewline": {
    group: "Files",
    title: "End with a line break",
    description: "When saving.",
    type: "boolean",
    default: false,
  },
  "files.exclude": {
    group: "Files",
    title: "Hidden files",
    description: "Patterns left out of the explorer and the search.",
    type: "patterns",
    default: on("**/.git", "**/.svn", "**/.hg", "**/.DS_Store", "**/Thumbs.db"),
  },
  "files.watcherExclude": {
    group: "Files",
    title: "Folders not watched",
    description: "Changes made there by other programs are not noticed.",
    type: "patterns",
    default: on(
      "**/.git/objects/**",
      "**/node_modules/*/**",
      "**/target/debug/**",
      "**/target/release/**",
    ),
  },
  "search.exclude": {
    group: "Files",
    title: "Left out of searches",
    description: "Besides the hidden files and what .gitignore leaves out.",
    type: "patterns",
    default: on("**/node_modules", "**/bower_components"),
  },
  "search.useIgnoreFiles": {
    group: "Files",
    title: "Follow .gitignore",
    description: "In searches and when finding files.",
    type: "boolean",
    default: true,
  },
  "terminal.integrated.shell": {
    group: "Terminal",
    title: "Default shell",
    description: "What a new terminal runs, such as PowerShell, Command Prompt or Bash.",
    type: "shell",
    default: "",
    ownOnly: true,
  },
  "terminal.integrated.fontSize": {
    group: "Terminal",
    title: "Terminal size",
    description: "In pixels.",
    type: "number",
    default: 13,
    min: 6,
    max: 60,
  },
  "terminal.integrated.scrollback": {
    group: "Terminal",
    title: "Lines kept",
    description: "How far back a terminal can be scrolled.",
    type: "number",
    default: 5000,
    min: 0,
    max: 200_000,
  },
  "terminal.integrated.enablePersistentSessions": {
    group: "Terminal",
    title: "Restore terminal tabs and splits",
    description:
      "Reopen saved terminal tabs, splits and sub-terminals in their directories after restarting. Running processes and output are not restored.",
    type: "boolean",
    default: true,
  },
  "git.enabled": {
    group: "Git",
    title: "Source control",
    description: "Show changes, branches and commits with Git.",
    type: "boolean",
    default: true,
  },
  "marrow.keymap": {
    group: "Keys",
    title: "Shortcuts",
    description: "Whose shortcuts to start from. Your own changes stay on top.",
    type: "choice",
    default: "vscode",
    options: { vscode: "VS Code", jetbrains: "JetBrains", sublime: "Sublime Text" },
  },
  "marrow.updates.mode": {
    group: "Updates",
    title: "Updates",
    description:
      "Automatic downloads signed updates and asks you to restart. Notify asks before downloading. Manual only checks when you ask.",
    type: "choice",
    default: "auto",
    options: {
      auto: "Automatic",
      notify: "Notify",
      manual: "Manual",
    },
    ownOnly: true,
  },
  "marrow.updates.checkOnStartup": {
    group: "Updates",
    title: "Check on startup",
    description: "Check for a newer release shortly after Marrow opens, unless updates are manual.",
    type: "boolean",
    default: true,
    ownOnly: true,
  },
  "marrow.languageServers": {
    group: "Languages",
    title: "Language servers",
    description: "Adds, replaces or turns off a server.",
    type: "servers",
    default: {},
    ownOnly: true,
  },
  "marrow.debuggers": {
    group: "Languages",
    title: "Debuggers",
    description: "Another program for lldb or go, or a folder or file for python or node.",
    type: "texts",
    default: {},
    ownOnly: true,
  },
  "live.folder": {
    group: "Live projects",
    title: "Folder for joined projects",
    description:
      "A project you join gets a folder of its own in here. Empty means Marrow in your home folder.",
    type: "string",
    default: "",
    ownOnly: true,
  },
  "live.saveCopies": {
    group: "Live projects",
    title: "Save joined projects",
    description: "What is chosen at first when you join. Unsaved copies go when you leave.",
    type: "boolean",
    default: true,
    ownOnly: true,
  },
  "live.keepRunning": {
    group: "Live projects",
    title: "Stay live without a window",
    description:
      "Projects you host stay live after the last window is closed. An icon beside the clock shows it, and stops it.",
    type: "boolean",
    default: true,
    ownOnly: true,
  },
  "live.discovery": {
    group: "Live projects",
    title: "Look for live projects",
    description:
      "Asks the devices on your Tailscale network whether they have a project live. Turned off, it happens only when you ask for it.",
    type: "boolean",
    default: true,
    ownOnly: true,
  },
  "live.hiddenPointers": {
    group: "Live projects",
    title: "People whose mouse is hidden",
    description: "Only on your screen. By their Tailscale name.",
    type: "patterns",
    default: {},
    ownOnly: true,
  },
  "live.hiddenLabels": {
    group: "Live projects",
    title: "People whose name is hidden in files",
    description: "Only on your screen. By their Tailscale name.",
    type: "patterns",
    default: {},
    ownOnly: true,
  },
  "marrow.backups.enabled": {
    group: "Backups",
    title: "Automatic snapshots",
    description: "Create local safety snapshots on a schedule while a project is open.",
    type: "boolean",
    default: true,
  },
  "marrow.backups.intervalMinutes": {
    group: "Backups",
    title: "Snapshot interval (minutes)",
    description: "How often automatic snapshots run.",
    type: "number",
    default: 30,
    min: 5,
    max: 1440,
  },
  "marrow.backups.retentionDays": {
    group: "Backups",
    title: "Keep backups (days)",
    description: "Older snapshots are pruned automatically, keeping at least the newest.",
    type: "number",
    default: 30,
    min: 1,
    max: 365,
  },
  "marrow.backups.maxSpaceMb": {
    group: "Backups",
    title: "Maximum backup space (MB)",
    description: "Oldest snapshots are removed when local backups exceed this size.",
    type: "number",
    default: 2048,
    min: 64,
    max: 102_400,
  },
  "marrow.backups.excludeSecrets": {
    group: "Backups",
    title: "Exclude likely secrets",
    description: "Leave .env files, private keys, and credentials out of off-device backups.",
    type: "boolean",
    default: true,
  },
  "ai.enabled": {
    group: "AI",
    title: "Agents and AI",
    description: "Agents, chat and completions. While this is off, none of it runs or shows.",
    type: "boolean",
    default: false,
    ownOnly: true,
  },
  "ai.models": {
    group: "AI",
    title: "Models",
    description: "The models you can use. Their keys are in the keychain of your system.",
    type: "models",
    default: {},
    ownOnly: true,
  },
  "ai.model.chat": {
    group: "AI",
    title: "Model for the chat",
    description: "Answers questions. The others below use it too while they are empty.",
    type: "model",
    default: "",
    ownOnly: true,
  },
  "ai.model.agent": {
    group: "AI",
    title: "Model for agents",
    description: "Plans, changes files and runs commands.",
    type: "model",
    default: "",
    ownOnly: true,
  },
  "ai.model.edit": {
    group: "AI",
    title: "Model for Edit with AI",
    description: "Changes what you select. A quick one is best.",
    type: "model",
    default: "",
    ownOnly: true,
  },
  "ai.model.completions": {
    group: "AI",
    title: "Model for completions",
    description: "Suggests text while you type. While this is empty, there are no completions.",
    type: "model",
    default: "",
    ownOnly: true,
  },
  "ai.model.meaning": {
    group: "AI",
    title: "Model for search by meaning",
    description:
      "An embedding model. It is sent the text of the project's files, without secret and ignored ones. While this is empty, there is no search by meaning.",
    type: "model",
    default: "",
    ownOnly: true,
  },
  "ai.limits.steps": {
    group: "AI",
    title: "Longest turn, in steps",
    description: "Marrow's own agents pause after this many answers of the model.",
    type: "number",
    default: 100,
    min: 1,
    max: 1000,
    ownOnly: true,
  },
  "ai.limits.minutes": {
    group: "AI",
    title: "Longest turn, in minutes",
    description: "Marrow's own agents pause after this time.",
    type: "number",
    default: 60,
    min: 1,
    max: 1440,
    ownOnly: true,
  },
  "ai.limits.tokens": {
    group: "AI",
    title: "Longest turn, in tokens",
    description: "Marrow's own agents pause after reading and writing this much.",
    type: "number",
    default: 2_000_000,
    min: 1_000,
    max: 1_000_000_000,
    ownOnly: true,
  },
  "ai.servers": {
    group: "AI",
    title: "Other MCP servers",
    description: "Their tools can be used by Marrow's own agents, which ask first.",
    type: "tools",
    default: {},
    ownOnly: true,
  },
  "ai.actions": {
    group: "AI",
    title: "AI actions",
    description: "Your own AI actions, and changes to the ones that are there.",
    type: "actions",
    default: {},
    ownOnly: true,
  },
  "ai.roles": {
    group: "AI",
    title: "Roles",
    description: "Your own roles for teams of agents, and changes to the ones that are there.",
    type: "roles",
    default: {},
    ownOnly: true,
  },
  "ai.workflows": {
    group: "AI",
    title: "Workflows",
    description: "Which roles work together, by the name of the workflow.",
    type: "lists",
    default: {},
    ownOnly: true,
  },
  "ai.notifications.mentions": {
    group: "AI",
    title: "Notify on mentions",
    description: "In group chat when someone mentions you or one of your agents with @.",
    type: "boolean",
    default: true,
    ownOnly: true,
  },
  "ai.notifications.messages": {
    group: "AI",
    title: "Notify on all chat messages",
    description: "In group chat when someone writes a message, even without mentioning you.",
    type: "boolean",
    default: false,
    ownOnly: true,
  },
  "ai.notifications.tasks": {
    group: "AI",
    title: "Notify on task completion",
    description: "When a task on the shared board is marked done.",
    type: "boolean",
    default: true,
    ownOnly: true,
  },
  "ai.notifications.work": {
    group: "AI",
    title: "Notify on finished agent work",
    description: "When one of your agents submits work for review.",
    type: "boolean",
    default: true,
    ownOnly: true,
  },
  "ai.notifications.style": {
    group: "AI",
    title: "Chat notification style",
    description: "How AI chat and task notifications appear.",
    type: "choice",
    default: "toast",
    options: {
      toast: "Notification",
      quiet: "Quiet (status bar)",
      off: "Off",
    },
    ownOnly: true,
  },
  "menus.hidden": {
    group: "Menus",
    title: "Hidden menu entries",
    description: "Commands that no right-click menu shows.",
    type: "patterns",
    default: {},
  },
  "menus.extra": {
    group: "Menus",
    title: "More menu entries",
    description: "Commands added to a place, such as explorer.file.",
    type: "lists",
    default: {},
    ownOnly: true,
  },
} as const satisfies Record<string, Definition>;

export type SettingKey = keyof typeof SETTINGS;

type ValueOf<D> = D extends { type: "boolean" }
  ? boolean
  : D extends { type: "number" }
    ? number
    : D extends { type: "choice"; options: infer O }
      ? keyof O & string
      : D extends { type: "patterns" }
        ? Record<string, boolean>
        : D extends { type: "servers" }
          ? Record<string, ServerSetting>
          : D extends { type: "models" }
            ? Record<string, ModelSetting>
            : D extends { type: "tools" }
              ? Record<string, ToolServer>
              : D extends { type: "texts" }
                ? Record<string, string>
                : D extends { type: "actions" }
                  ? Record<string, ActionSetting>
                  : D extends { type: "roles" }
                    ? Record<string, RoleSetting>
                    : D extends { type: "lists" }
                      ? Record<string, string[]>
                      : string;

export type Settings = { [K in SettingKey]: ValueOf<(typeof SETTINGS)[K]> };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What is wrong with a value, or nothing. */
export function problemWith(key: SettingKey, value: unknown): string | undefined {
  const definition: Definition = SETTINGS[key];
  switch (definition.type) {
    case "boolean":
      return typeof value === "boolean" ? undefined : "must be true or false";
    case "number": {
      const { min, max } = definition;
      const fits = typeof value === "number" && value >= min && value <= max;
      return fits ? undefined : `must be a number from ${min} to ${max}`;
    }
    case "string":
    case "model":
    case "shell":
      return typeof value === "string" ? undefined : "must be text";
    case "choice": {
      const names = Object.keys(definition.options);
      return names.includes(value as string) ? undefined : `must be one of ${names.join(", ")}`;
    }
    case "patterns":
      return isObject(value) && Object.values(value).every((flag) => typeof flag === "boolean")
        ? undefined
        : "must list patterns with true or false";
    case "servers":
      return isObject(value) && Object.values(value).every(isServer)
        ? undefined
        : "each server needs a command and languages, or false";
    case "models":
      return isObject(value) && Object.values(value).every(isModel)
        ? undefined
        : "each model needs a provider, anthropic or openai, and a model";
    case "tools":
      return isObject(value) && Object.values(value).every(isToolServer)
        ? undefined
        : "each server needs a command or a url";
    case "texts":
      return isObject(value) && Object.values(value).every((text) => typeof text === "string")
        ? undefined
        : "each entry must be text";
    case "actions":
      return isObject(value) && Object.values(value).every(isAction)
        ? undefined
        : "each action needs a name, a wish and where it is, or what to change";
    case "roles":
      return isObject(value) && Object.values(value).every(isRole)
        ? undefined
        : "each role needs a job: plan, build, test or review, or what to change";
    case "lists":
      return isObject(value) && Object.values(value).every(areTexts)
        ? undefined
        : "each entry needs a list of names";
  }
}

const areTexts = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const isMaybe = (value: unknown, type: "string" | "number") =>
  value === undefined || typeof value === type;

function isRole(value: unknown): boolean {
  if (!isObject(value)) return false;
  const { job, instructions, model, mode } = value;
  return (
    (job === undefined || ["plan", "build", "test", "review"].includes(job as string)) &&
    (mode === undefined || ["read", "ask", "free"].includes(mode as string)) &&
    isMaybe(instructions, "string") &&
    isMaybe(model, "string")
  );
}

function isAction(value: unknown): boolean {
  if (!isObject(value)) return false;
  const { name, wish, does, model, isHidden, isTop, order } = value;
  const isFlag = (flag: unknown) => flag === undefined || typeof flag === "boolean";
  return (
    [name, wish, model].every((text) => isMaybe(text, "string")) &&
    (value["on"] === undefined || areTexts(value["on"])) &&
    (does === undefined || ["ask", "edit", "agent"].includes(does as string)) &&
    isFlag(isHidden) &&
    isFlag(isTop) &&
    isMaybe(order, "number")
  );
}

function isModel(value: unknown): boolean {
  return (
    isObject(value) &&
    ["anthropic", "openai"].includes(value["provider"] as string) &&
    typeof value["model"] === "string" &&
    isMaybe(value["url"], "string") &&
    isMaybe(value["effort"], "string") &&
    isMaybe(value["maxTokens"], "number") &&
    isMaybe(value["context"], "number")
  );
}

function isToolServer(value: unknown): boolean {
  if (!isObject(value)) return false;
  const { command, args, env, url } = value;
  return (
    (typeof command === "string" || typeof url === "string") &&
    (args === undefined || areTexts(args)) &&
    (env === undefined ||
      (isObject(env) && Object.values(env).every((one) => typeof one === "string")))
  );
}

function isServer(value: unknown): boolean {
  if (value === false) return true;
  if (!isObject(value) || typeof value["command"] !== "string") return false;
  return (
    areTexts(value["languages"]) &&
    (value["args"] === undefined || areTexts(value["args"])) &&
    (value["roots"] === undefined || areTexts(value["roots"]))
  );
}

export const DEFAULTS = Object.fromEntries(
  Object.entries(SETTINGS).map(([key, definition]) => [key, definition.default]),
) as Settings;

export interface Merged {
  settings: Settings;
  /** Values that were not used, and why. */
  problems: { key: string; message: string }[];
}

/** The project's values over the user's over the defaults. A wrong value counts as absent. */
export function merge(user: Record<string, unknown>, project: Record<string, unknown>): Merged {
  const settings: Record<string, unknown> = { ...DEFAULTS };
  const problems: Merged["problems"] = [];
  const apply = (values: Record<string, unknown>, isProject: boolean) => {
    for (const [key, value] of Object.entries(values)) {
      // Settings of VS Code that Marrow does not have are left alone, without complaint.
      if (!(key in SETTINGS)) continue;
      const known = key as SettingKey;
      const definition: Definition = SETTINGS[known];
      const problem =
        isProject && definition.ownOnly
          ? "only counts in your own settings"
          : problemWith(known, value);
      if (problem) problems.push({ key, message: `${key} ${problem}` });
      else if (definition.type === "patterns")
        settings[key] = { ...(settings[key] as object), ...(value as object) };
      else settings[key] = value;
    }
  };
  apply(user, false);
  apply(project, true);
  return { settings: settings as Settings, problems };
}
