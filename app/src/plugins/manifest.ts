import { normalizeBrowserUrl } from "../browser/url";

export const maxManifestBytes = 64 * 1024;
type Action =
  | { type: "openBrowser"; url?: string }
  | { type: "findInFiles"; query: string }
  | { type: "openSettings"; search?: string }
  | { type: "toggleSidebar" }
  | {
      type: "script";
      source: string;
      input: "none" | "selection" | "prompt";
      output: "message" | "replaceSelection";
    }
  | { type: "insertText"; text: string }
  | { type: "openPanel"; panel: string };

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
  colors?: Partial<Record<(typeof themeColors)[number], string>>;
  syntax?: Partial<Record<(typeof syntaxTokens)[number], string>>;
  uiFont?: string;
  codeFont?: string;
  codeSize?: number;
}

interface Button {
  label: string;
  command: string;
}

export interface PluginManifest {
  apiVersion: 1 | 2;
  id: string;
  name: string;
  commands: { id: string; title: string; actions: Action[] }[];
  toolbar?: Button[];
  statusBar?: Button[];
  panels?: { id: string; title: string; text: string; buttons: Button[] }[];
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

function list(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value) || !value.length || value.length > 20) {
    throw new Error(`"${field}" must contain between 1 and 20 entries.`);
  }
  return value;
}

function action(value: unknown): Action {
  switch (
    object(value, ["type", "url", "query", "search", "source", "input", "output", "text", "panel"])
      .type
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
      if (output !== "message" && output !== "replaceSelection")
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

function palette<K extends string>(value: unknown, keys: readonly K[], alpha: boolean) {
  const raw = object(value, [...keys]);
  const colors: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const color = raw[key];
    if (color === undefined) continue;
    const pattern = alpha ? /^#[\da-f]{6}(?:[\da-f]{2})?$/i : /^#[\da-f]{6}$/i;
    if (typeof color !== "string" || !pattern.test(color))
      throw new Error(`Invalid hex color for "${key}".`);
    colors[key] = color;
  }
  return colors;
}

function appearanceOf(value: unknown): PluginAppearance {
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

export function parseManifest(source: string): PluginManifest {
  if (new TextEncoder().encode(source).length > maxManifestBytes) {
    throw new Error("A plugin manifest can be at most 64 KiB.");
  }
  const raw: unknown = JSON.parse(source);
  const manifest = object(raw, [
    "apiVersion",
    "id",
    "name",
    "commands",
    "toolbar",
    "statusBar",
    "panels",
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
    commands,
  };
  function buttons(value: unknown, field: string): Button[] {
    return list(value, field).map((entry) => {
      const button = object(entry, ["label", "command"]);
      const command = id(button.command);
      if (!ids.has(command)) throw new Error(`Unknown button command "${command}".`);
      return { label: text(button.label, "label", 24), command };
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
  for (const command of commands) {
    for (const entry of command.actions) {
      if (entry.type === "openPanel" && !panelIds.has(entry.panel))
        throw new Error(`Unknown plugin panel "${entry.panel}".`);
    }
  }
  if (manifest.appearance !== undefined) result.appearance = appearanceOf(manifest.appearance);
  if (!commands.length && !result.appearance && !result.panels?.length)
    throw new Error("The plugin has no contributions.");
  return result;
}
