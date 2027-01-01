import { normalizeBrowserUrl } from "../browser/url";

export const maxManifestBytes = 64 * 1024;
type Action =
  | { type: "openBrowser"; url?: string }
  | { type: "findInFiles"; query: string }
  | { type: "openSettings"; search?: string }
  | { type: "toggleSidebar" };

export interface PluginManifest {
  apiVersion: 1;
  id: string;
  name: string;
  commands: { id: string; title: string; actions: Action[] }[];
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
  switch (object(value, ["type", "url", "query", "search"]).type) {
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
    default:
      throw new Error("Unknown plugin action type.");
  }
}

export function parseManifest(source: string): PluginManifest {
  if (new TextEncoder().encode(source).length > maxManifestBytes) {
    throw new Error("A plugin manifest can be at most 64 KiB.");
  }
  const raw: unknown = JSON.parse(source);
  const manifest = object(raw, ["apiVersion", "id", "name", "commands"]);
  if (manifest.apiVersion !== 1) throw new Error("This plugin must use API version 1.");
  const ids = new Set<string>();
  const commands = list(manifest.commands, "commands").map((value) => {
    const command = object(value, ["id", "title", "actions"]);
    const commandId = id(command.id);
    if (ids.has(commandId)) throw new Error(`Duplicate plugin command "${commandId}".`);
    ids.add(commandId);
    return {
      id: commandId,
      title: text(command.title, "title"),
      actions: list(command.actions, "actions").map(action),
    };
  });
  return { apiVersion: 1, id: id(manifest.id), name: text(manifest.name, "name"), commands };
}
