import { normalizeBrowserUrl } from "../browser/url";

export const maxManifestBytes = 256 * 1024;
export type Action =
  | { type: "openBrowser"; url?: string }
  | { type: "findInFiles"; query: string }
  | { type: "openSettings"; search?: string }
  | { type: "toggleSidebar" }
  | {
      type: "script";
      source: string;
      input: "none" | "selection" | "prompt";
      output: "message" | "replaceSelection" | "setAppearance";
    }
  | { type: "insertText"; text: string }
  | { type: "openPanel"; panel: string }
  | { type: "openWebview"; webview: string };

export const themeColors = [
  "background",
  "sidebar",
  "panel",
  "editor",
  "text-primary",
  "text-secondary",
  "accent",
  "on-accent",
  "border",
  "control-border",
  "selection",
  "hover",
  "active",
  "overlay",
  "line-number",
  "line-active",
] as const;
export type ThemeColor = (typeof themeColors)[number];

export const syntaxTokens = [
  "comment",
  "string",
  "regexp",
  "number",
  "keyword",
  "operator",
  "type",
  "class",
  "function",
  "method",
  "parameter",
  "property",
  "tag",
  "attribute.name",
  "attribute.value",
] as const;

export interface PluginAppearance {
  base?: "dark" | "mirage" | "light";
  colors?: Partial<Record<ThemeColor, string>>;
  syntax?: Partial<Record<(typeof syntaxTokens)[number], string>>;
  uiFont?: string;
  codeFont?: string;
  codeSize?: number;
}

export interface PluginButton {
  label: string;
  command: string;
}

export interface PluginKeybinding {
  command: string;
  key: string;
  mac?: string;
  when?: string;
}

export type PluginSettingValue = string | number | boolean;

export interface PluginSettingSchema {
  id: string;
  title: string;
  description?: string;
  type: "boolean" | "string" | "number" | "color" | "select";
  default: PluginSettingValue;
  options?: string[];
  /** When set on a color setting, updates this theme color live while the plugin's appearance is active. */
  themeColor?: ThemeColor;
}

export interface PluginWebview {
  id: string;
  title: string;
  html: string;
}

export interface PluginTreeItem {
  id: string;
  label: string;
  description?: string;
  command?: string;
  children?: PluginTreeItem[];
}

export interface PluginTreeView {
  id: string;
  title: string;
  items: PluginTreeItem[];
}

export interface PluginMenuEntry {
  command: string;
  label?: string;
}

export interface PluginMenus {
  editor?: PluginMenuEntry[];
}

export interface PluginSnippet {
  language: string;
  prefix: string;
  body: string;
  description?: string;
}

export interface PluginCodeLens {
  language: string;
  pattern: string;
  title: string;
  command: string;
}

export interface PluginDecoration {
  id: string;
  language: string;
  pattern: string;
  backgroundColor?: string;
  borderColor?: string;
  color?: string;
  afterText?: string;
}

export interface PluginManifest {
  apiVersion: 1 | 2;
  id: string;
  name: string;
  version?: string;
  description?: string;
  author?: string;
  readme?: string;
  commands: { id: string; title: string; actions: Action[] }[];
  keybindings?: PluginKeybinding[];
  settings?: PluginSettingSchema[];
  toolbar?: PluginButton[];
  statusBar?: PluginButton[];
  panels?: { id: string; title: string; text: string; buttons: PluginButton[] }[];
  webviews?: PluginWebview[];
  sidebarViews?: PluginWebview[];
  treeViews?: PluginTreeView[];
  menus?: PluginMenus;
  snippets?: PluginSnippet[];
  codeLens?: PluginCodeLens[];
  decorations?: PluginDecoration[];
  appearance?: PluginAppearance;
}

function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected a JSON object.");
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!fields.includes(key)) throw new Error(`Unknown plugin field "${key}".`);
  }
  return record;
}

function text(value: unknown, field: string, max = 100): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new Error(`"${field}" must contain between 1 and ${max} characters.`);
  }
  return value;
}

function id(value: unknown): string {
  const name = text(value, "id", 64);
  if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    throw new Error(
      "An ID must start with a lowercase letter and use lowercase letters, digits and hyphens.",
    );
  }
  return name;
}

function list(value: unknown, field: string, max = 20): unknown[] {
  if (!Array.isArray(value) || !value.length || value.length > max) {
    throw new Error(`"${field}" must contain between 1 and ${max} entries.`);
  }
  return value;
}

function regexPattern(value: unknown, field: string): string {
  const pattern = text(value, field, 256);
  try {
    // Validate syntax at install time so invalid regexes fail fast.
    void new RegExp(pattern, "g");
  } catch {
    throw new Error(`Invalid regular expression in "${field}".`);
  }
  return pattern;
}

function action(value: unknown): Action {
  switch (
    object(value, [
      "type",
      "url",
      "query",
      "search",
      "source",
      "input",
      "output",
      "text",
      "panel",
      "webview",
    ]).type
  ) {
    case "openBrowser": {
      const { url } = object(value, ["type", "url"]);
      if (url === undefined) return { type: "openBrowser" };
      const address = normalizeBrowserUrl(text(url, "url", 2048));
      if (!address || !/^https?:\/\//i.test(String(url))) {
        throw new Error("A plugin browser URL must begin with http:// or https://.");
      }
      return { type: "openBrowser", url: address };
    }
    case "findInFiles":
      return {
        type: "findInFiles",
        query: text(object(value, ["type", "query"]).query, "query", 2048),
      };
    case "openSettings": {
      const { search } = object(value, ["type", "search"]);
      return search === undefined
        ? { type: "openSettings" }
        : { type: "openSettings", search: text(search, "search", 2048) };
    }
    case "toggleSidebar":
      object(value, ["type"]);
      return { type: "toggleSidebar" };
    case "script": {
      const { source, input, output } = object(value, ["type", "source", "input", "output"]);
      if (input !== "none" && input !== "selection" && input !== "prompt")
        throw new Error("Invalid script input.");
      if (output !== "message" && output !== "replaceSelection" && output !== "setAppearance")
        throw new Error("Invalid script output.");
      return { type: "script", source: text(source, "source", 16000), input, output };
    }
    case "insertText":
      return {
        type: "insertText",
        text: text(object(value, ["type", "text"]).text, "text", 16000),
      };
    case "openPanel":
      return { type: "openPanel", panel: id(object(value, ["type", "panel"]).panel) };
    case "openWebview":
      return { type: "openWebview", webview: id(object(value, ["type", "webview"]).webview) };
    default:
      break;
  }
  throw new Error("Unknown plugin action type.");
}

function font(value: unknown, field: string) {
  const name = text(value, field, 64).trim();
  if (!/^[\p{L}\p{N} _-]+$/u.test(name)) throw new Error(`Invalid font family in "${field}".`);
  return name;
}

export function isValidHexColor(color: string, alpha = true): boolean {
  const pattern = alpha ? /^#[\da-f]{6}(?:[\da-f]{2})?$/i : /^#[\da-f]{6}$/i;
  return pattern.test(color);
}

function palette<K extends string>(value: unknown, keys: readonly K[], alpha: boolean) {
  const raw = object(value, [...keys]);
  const colors: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const color = raw[key];
    if (color === undefined) continue;
    if (typeof color !== "string" || !isValidHexColor(color, alpha))
      throw new Error(`Invalid hex color for "${key}".`);
    colors[key] = color;
  }
  return colors;
}

export function parseAppearance(value: unknown): PluginAppearance {
  const raw = object(value, ["base", "colors", "syntax", "uiFont", "codeFont", "codeSize"]);
  const result: PluginAppearance = {};
  if (raw.base !== undefined) {
    if (raw.base !== "light" && raw.base !== "dark" && raw.base !== "mirage") {
      throw new Error("Theme base must be light, dark or mirage.");
    }
    result.base = raw.base;
  }
  if (raw.colors !== undefined) result.colors = palette(raw.colors, themeColors, true);
  if (raw.syntax !== undefined) result.syntax = palette(raw.syntax, syntaxTokens, false);
  if (raw.uiFont !== undefined) result.uiFont = font(raw.uiFont, "uiFont");
  if (raw.codeFont !== undefined) result.codeFont = font(raw.codeFont, "codeFont");
  if (raw.codeSize !== undefined) {
    if (
      typeof raw.codeSize !== "number" ||
      !Number.isInteger(raw.codeSize) ||
      raw.codeSize < 8 ||
      raw.codeSize > 40
    ) {
      throw new Error("Code font size must be an integer from 8 to 40.");
    }
    result.codeSize = raw.codeSize;
  }
  return result;
}

function parseSetting(value: unknown): PluginSettingSchema {
  const raw = object(value, [
    "id",
    "title",
    "description",
    "type",
    "default",
    "options",
    "themeColor",
  ]);
  const settingId = id(raw.id);
  const title = text(raw.title, "title", 100);
  const description =
    raw.description === undefined ? undefined : text(raw.description, "description", 400);
  const kind = raw.type;
  if (
    kind !== "boolean" &&
    kind !== "string" &&
    kind !== "number" &&
    kind !== "color" &&
    kind !== "select"
  ) {
    throw new Error(`Invalid setting type for "${settingId}".`);
  }
  let options: string[] | undefined;
  if (kind === "select") {
    options = list(raw.options, "options", 40).map((entry) => text(entry, "option", 100));
  } else if (raw.options !== undefined) {
    throw new Error(`"options" is only valid for select settings ("${settingId}").`);
  }
  const def = raw.default;
  if (kind === "boolean" && typeof def !== "boolean")
    throw new Error(`Default for "${settingId}" must be a boolean.`);
  if (kind === "number" && (typeof def !== "number" || !Number.isFinite(def)))
    throw new Error(`Default for "${settingId}" must be a finite number.`);
  if (kind === "string" && (typeof def !== "string" || def.length > 2000))
    throw new Error(`Default for "${settingId}" must be a string.`);
  if (kind === "color" && (typeof def !== "string" || !isValidHexColor(def, true)))
    throw new Error(`Default for "${settingId}" must be a valid hex color.`);
  if (kind === "select" && (typeof def !== "string" || !options?.includes(def)))
    throw new Error(`Default for "${settingId}" must match one of its options.`);

  let themeColor: ThemeColor | undefined;
  if (raw.themeColor !== undefined) {
    if (kind !== "color")
      throw new Error(`"themeColor" is only valid for color settings ("${settingId}").`);
    if (
      typeof raw.themeColor !== "string" ||
      !(themeColors as readonly string[]).includes(raw.themeColor)
    )
      throw new Error(`Unknown themeColor "${String(raw.themeColor)}" in "${settingId}".`);
    themeColor = raw.themeColor as ThemeColor;
  }

  return {
    id: settingId,
    title,
    ...(description ? { description } : {}),
    type: kind,
    default: def as PluginSettingValue,
    ...(options ? { options } : {}),
    ...(themeColor ? { themeColor } : {}),
  };
}

function parseWebviews(value: unknown, field: string, maxHtml: number): PluginWebview[] {
  const seen = new Set<string>();
  return list(value, field, 10).map((entry) => {
    const view = object(entry, ["id", "title", "html"]);
    const viewId = id(view.id);
    if (seen.has(viewId)) throw new Error(`Duplicate plugin ${field} "${viewId}".`);
    seen.add(viewId);
    return {
      id: viewId,
      title: text(view.title, "title", 100),
      html: text(view.html, "html", maxHtml),
    };
  });
}

function parseTreeItem(
  value: unknown,
  commandIds: Set<string>,
  depth: number,
  counter: { count: number },
): PluginTreeItem {
  if (depth > 4) throw new Error("Plugin tree view nesting cannot exceed 4 levels.");
  counter.count += 1;
  if (counter.count > 100) throw new Error("A plugin tree view can have at most 100 items.");
  const raw = object(value, ["id", "label", "description", "command", "children"]);
  const command = raw.command === undefined ? undefined : id(raw.command);
  if (command !== undefined && !commandIds.has(command))
    throw new Error(`Unknown tree item command "${command}".`);
  const children =
    raw.children === undefined
      ? undefined
      : list(raw.children, "children", 50).map((child) =>
          parseTreeItem(child, commandIds, depth + 1, counter),
        );
  return {
    id: id(raw.id),
    label: text(raw.label, "label", 100),
    ...(raw.description !== undefined
      ? { description: text(raw.description, "description", 200) }
      : {}),
    ...(command !== undefined ? { command } : {}),
    ...(children !== undefined ? { children } : {}),
  };
}

export function parseManifest(source: string): PluginManifest {
  if (new TextEncoder().encode(source).length > maxManifestBytes) {
    throw new Error("A plugin manifest can be at most 256 KiB.");
  }
  const raw: unknown = JSON.parse(source);
  const manifest = object(raw, [
    "apiVersion",
    "id",
    "name",
    "version",
    "description",
    "author",
    "readme",
    "commands",
    "keybindings",
    "settings",
    "toolbar",
    "statusBar",
    "panels",
    "webviews",
    "sidebarViews",
    "treeViews",
    "menus",
    "snippets",
    "codeLens",
    "decorations",
    "appearance",
  ]);
  const version = manifest.apiVersion;
  if (version !== 1 && version !== 2) throw new Error("This plugin must use API version 1 or 2.");
  const ids = new Set<string>();
  const commands = (manifest.commands === undefined ? [] : list(manifest.commands, "commands")).map(
    (value) => {
      const command = object(value, ["id", "title", "actions"]);
      const commandId = id(command.id);
      if (ids.has(commandId)) throw new Error(`Duplicate plugin command "${commandId}".`);
      ids.add(commandId);
      return {
        id: commandId,
        title: text(command.title, "title"),
        actions: list(command.actions, "actions").map(action),
      };
    },
  );
  const result: PluginManifest = {
    apiVersion: version,
    id: id(manifest.id),
    name: text(manifest.name, "name"),
    ...(manifest.version !== undefined ? { version: text(manifest.version, "version", 32) } : {}),
    ...(manifest.description !== undefined
      ? { description: text(manifest.description, "description", 400) }
      : {}),
    ...(manifest.author !== undefined ? { author: text(manifest.author, "author", 80) } : {}),
    ...(manifest.readme !== undefined ? { readme: text(manifest.readme, "readme", 16000) } : {}),
    commands,
  };
  function buttons(value: unknown, field: string): PluginButton[] {
    return list(value, field).map((entry) => {
      const button = object(entry, ["label", "command"]);
      const command = id(button.command);
      if (!ids.has(command)) throw new Error(`Unknown button command "${command}".`);
      return { label: text(button.label, "label", 24), command };
    });
  }
  if (manifest.keybindings !== undefined) {
    result.keybindings = list(manifest.keybindings, "keybindings").map((entry) => {
      const kb = object(entry, ["command", "key", "mac", "when"]);
      const command = id(kb.command);
      if (!ids.has(command)) throw new Error(`Unknown keybinding command "${command}".`);
      return {
        command,
        key: text(kb.key, "key", 64),
        ...(kb.mac !== undefined ? { mac: text(kb.mac, "mac", 64) } : {}),
        ...(kb.when !== undefined ? { when: text(kb.when, "when", 128) } : {}),
      };
    });
  }
  if (manifest.settings !== undefined) {
    const settingIds = new Set<string>();
    result.settings = list(manifest.settings, "settings", 40).map((entry) => {
      const parsed = parseSetting(entry);
      if (settingIds.has(parsed.id)) throw new Error(`Duplicate plugin setting "${parsed.id}".`);
      settingIds.add(parsed.id);
      return parsed;
    });
  }
  if (manifest.toolbar !== undefined) result.toolbar = buttons(manifest.toolbar, "toolbar");
  if (manifest.statusBar !== undefined) result.statusBar = buttons(manifest.statusBar, "statusBar");
  const panelIds = new Set<string>();
  if (manifest.panels !== undefined)
    result.panels = list(manifest.panels, "panels").map((entry) => {
      const panel = object(entry, ["id", "title", "text", "buttons"]);
      const panelId = id(panel.id);
      if (panelIds.has(panelId)) throw new Error(`Duplicate plugin panel "${panelId}".`);
      panelIds.add(panelId);
      return {
        id: panelId,
        title: text(panel.title, "title"),
        text: text(panel.text, "text", 4000),
        buttons: panel.buttons === undefined ? [] : buttons(panel.buttons, "buttons"),
      };
    });
  const webviewIds = new Set<string>();
  if (manifest.webviews !== undefined) {
    result.webviews = parseWebviews(manifest.webviews, "webviews", 65536);
    for (const view of result.webviews) webviewIds.add(view.id);
  }
  if (manifest.sidebarViews !== undefined) {
    result.sidebarViews = parseWebviews(manifest.sidebarViews, "sidebarViews", 32768);
  }
  if (manifest.treeViews !== undefined) {
    const treeIds = new Set<string>();
    result.treeViews = list(manifest.treeViews, "treeViews", 10).map((entry) => {
      const tree = object(entry, ["id", "title", "items"]);
      const treeId = id(tree.id);
      if (treeIds.has(treeId)) throw new Error(`Duplicate plugin tree view "${treeId}".`);
      treeIds.add(treeId);
      const counter = { count: 0 };
      return {
        id: treeId,
        title: text(tree.title, "title", 100),
        items: list(tree.items, "items", 50).map((item) => parseTreeItem(item, ids, 1, counter)),
      };
    });
  }
  if (manifest.menus !== undefined) {
    const rawMenus = object(manifest.menus, ["editor"]);
    const menus: PluginMenus = {};
    if (rawMenus.editor !== undefined) {
      menus.editor = list(rawMenus.editor, "menus.editor", 20).map((entry) => {
        const item = object(entry, ["command", "label"]);
        const command = id(item.command);
        if (!ids.has(command)) throw new Error(`Unknown menu command "${command}".`);
        return {
          command,
          ...(item.label !== undefined ? { label: text(item.label, "label", 60) } : {}),
        };
      });
    }
    result.menus = menus;
  }
  if (manifest.snippets !== undefined) {
    result.snippets = list(manifest.snippets, "snippets", 50).map((entry) => {
      const s = object(entry, ["language", "prefix", "body", "description"]);
      return {
        language: text(s.language, "language", 40),
        prefix: text(s.prefix, "prefix", 40),
        body: text(s.body, "body", 4000),
        ...(s.description !== undefined
          ? { description: text(s.description, "description", 200) }
          : {}),
      };
    });
  }
  if (manifest.codeLens !== undefined) {
    result.codeLens = list(manifest.codeLens, "codeLens", 20).map((entry) => {
      const lens = object(entry, ["language", "pattern", "title", "command"]);
      const command = id(lens.command);
      if (!ids.has(command)) throw new Error(`Unknown CodeLens command "${command}".`);
      return {
        language: text(lens.language, "language", 40),
        pattern: regexPattern(lens.pattern, "pattern"),
        title: text(lens.title, "title", 60),
        command,
      };
    });
  }
  if (manifest.decorations !== undefined) {
    const decIds = new Set<string>();
    result.decorations = list(manifest.decorations, "decorations", 20).map((entry) => {
      const dec = object(entry, [
        "id",
        "language",
        "pattern",
        "backgroundColor",
        "borderColor",
        "color",
        "afterText",
      ]);
      const decId = id(dec.id);
      if (decIds.has(decId)) throw new Error(`Duplicate plugin decoration "${decId}".`);
      decIds.add(decId);
      const checkColor = (val: unknown, field: string) => {
        if (val === undefined) return undefined;
        if (typeof val !== "string" || !isValidHexColor(val, true))
          throw new Error(`Invalid hex color for "${field}".`);
        return val;
      };
      const backgroundColor = checkColor(dec.backgroundColor, "backgroundColor");
      const borderColor = checkColor(dec.borderColor, "borderColor");
      const color = checkColor(dec.color, "color");
      const afterText =
        dec.afterText === undefined ? undefined : text(dec.afterText, "afterText", 60);
      return {
        id: decId,
        language: text(dec.language, "language", 40),
        pattern: regexPattern(dec.pattern, "pattern"),
        ...(backgroundColor ? { backgroundColor } : {}),
        ...(borderColor ? { borderColor } : {}),
        ...(color ? { color } : {}),
        ...(afterText ? { afterText } : {}),
      };
    });
  }
  for (const command of commands) {
    for (const entry of command.actions) {
      if (entry.type === "openPanel" && !panelIds.has(entry.panel))
        throw new Error(`Unknown plugin panel "${entry.panel}".`);
      if (entry.type === "openWebview" && !webviewIds.has(entry.webview))
        throw new Error(`Unknown plugin webview "${entry.webview}".`);
    }
  }
  if (manifest.appearance !== undefined) result.appearance = parseAppearance(manifest.appearance);
  const hasAny =
    commands.length > 0 ||
    result.appearance !== undefined ||
    (result.panels?.length ?? 0) > 0 ||
    (result.settings?.length ?? 0) > 0 ||
    (result.webviews?.length ?? 0) > 0 ||
    (result.sidebarViews?.length ?? 0) > 0 ||
    (result.treeViews?.length ?? 0) > 0 ||
    (result.snippets?.length ?? 0) > 0 ||
    (result.codeLens?.length ?? 0) > 0 ||
    (result.decorations?.length ?? 0) > 0;
  if (!hasAny) throw new Error("The plugin has no contributions.");
  return result;
}
