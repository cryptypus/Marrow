/** Reading a saved layout back, trusting none of it. */
import {
  type EditorInput,
  type EditorLayout,
  editorId,
  type Group,
  groupOrder,
  type LayoutNode,
  type Tab,
} from "./editors";
import { normalizeBrowserUrl } from "../browser/url";
import { isBrowserViewport } from "../browser/viewport";
import { VIEW_KINDS } from "../viewers/kinds";
import {
  CHAT_WIDTH,
  clamp,
  DEFAULT_SHELL,
  PANEL_HEIGHT,
  type PanelId,
  PANELS,
  type ShellLayout,
  SIDEBAR_WIDTH,
  type ViewId,
  VIEWS,
} from "./shell";

/** Increase when an older version could not read the saved form. */
export const VERSION = 1;

export interface SavedLayout {
  editors: EditorLayout;
  shell: ShellLayout;
}

/**
 * Returns `undefined` if any part is not what this version writes, because a partly valid
 * layout could leave editors that cannot be reached.
 */
export function parseLayout(value: unknown): SavedLayout | undefined {
  try {
    const { version, editors, shell } = object(value);
    if (version !== VERSION) return undefined;
    return { editors: parseEditors(editors), shell: parseShell(shell) };
  } catch (error) {
    if (error instanceof LayoutError) return undefined;
    throw error;
  }
}

class LayoutError extends Error {}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new LayoutError();
  return value as Record<string, unknown>;
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new LayoutError();
  return value;
}

function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new LayoutError();
  return value;
}

function string(value: unknown): string {
  if (typeof value !== "string") throw new LayoutError();
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  const match = allowed.find((candidate) => candidate === value);
  if (match === undefined) throw new LayoutError();
  return match;
}

function parseEditors(value: unknown): EditorLayout {
  const saved = object(value);
  const groups: Record<string, Group> = {};
  for (const [id, group] of Object.entries(object(saved["groups"]))) {
    if (!/^\d+$/.test(id)) throw new LayoutError();
    groups[id] = parseGroup(group);
  }
  const root = parseNode(saved["root"]);
  const shown = groupOrder(root);
  const activeGroup = string(saved["activeGroup"]);
  const complete =
    shown.length === Object.keys(groups).length &&
    new Set(shown).size === shown.length &&
    shown.every((id) => id in groups) &&
    activeGroup in groups;
  if (!complete) throw new LayoutError();
  return { groups, root, activeGroup };
}

function parseGroup(value: unknown): Group {
  const saved = object(value);
  const tabs: Tab[] = [];
  let active: string | undefined;
  for (const item of array(saved["tabs"])) {
    const tab = object(item);
    // What these showed may be gone by the next start.
    if (
      [
        "snapshotDiff",
        "versions",
        "work",
        "ai",
        "calls",
        "imports",
        "atlas",
        "plugin",
        "pluginWebview",
      ].includes(string(object(tab["input"])["type"]))
    )
      continue;
    const input = parseInput(tab["input"]);
    const id = editorId(input);
    if (tab["id"] === saved["active"]) active = id;
    if (!tabs.some((other) => other.id === id)) {
      tabs.push({ id, input, pinned: tab["pinned"] === true, preview: tab["preview"] === true });
    }
  }
  return { tabs, active: active ?? tabs[0]?.id ?? null };
}

function parseInput(value: unknown): EditorInput {
  const input = object(value);
  switch (input["type"]) {
    case "file": {
      const as = input["as"] === undefined ? {} : { as: oneOf(input["as"], VIEW_KINDS) };
      return { type: "file", path: string(input["path"]), ...as };
    }
    case "compare":
      return { type: "compare", path: string(input["path"]) };
    case "diff":
      return { type: "diff", path: string(input["path"]), staged: input["staged"] === true };
    case "untitled":
      return { type: "untitled", number: number(input["number"]) };
    case "browser": {
      const id = number(input["id"]);
      if (!Number.isInteger(id) || id < 1) throw new LayoutError();
      const rawUrl = string(input["url"]);
      const url = rawUrl === "" ? "" : normalizeBrowserUrl(rawUrl);
      if (url === undefined) throw new LayoutError();
      const viewport = input["viewport"];
      return { type: "browser", id, url, ...(isBrowserViewport(viewport) ? { viewport } : {}) };
    }
    default:
      return { type: oneOf(input["type"], ["welcome", "setup", "settings", "shortcuts"]) };
  }
}

function parseNode(value: unknown): LayoutNode {
  const node = object(value);
  if ("group" in node) return { group: string(node["group"]) };
  const children = array(node["children"]).map(parseNode);
  const sizes = array(node["sizes"]).map(number);
  if (children.length < 2 || sizes.length !== children.length || sizes.some((size) => size <= 0)) {
    throw new LayoutError();
  }
  return { direction: oneOf(node["direction"], ["row", "column"]), children, sizes };
}

function parseShell(value: unknown): ShellLayout {
  const saved = object(value);
  const sidebar = object(saved["sidebar"]);
  const panel = object(saved["panel"]);
  // Layouts from before there was a chat have none.
  const chat = saved["chat"] === undefined ? DEFAULT_SHELL.chat : object(saved["chat"]);
  return {
    sidebar: {
      visible: sidebar["visible"] === true,
      width: clamp(number(sidebar["width"]), SIDEBAR_WIDTH),
      // What it was called before live projects.
      view: sidebar["view"] === "collab" ? "live" : oneOf<ViewId>(sidebar["view"], VIEWS),
    },
    panel: {
      visible: panel["visible"] === true,
      height: clamp(number(panel["height"]), PANEL_HEIGHT),
      view: oneOf<PanelId>(panel["view"], PANELS),
      maximized: panel["maximized"] === true,
    },
    chat: {
      visible: chat["visible"] === true,
      width: clamp(number(chat["width"]), CHAT_WIDTH),
    },
  };
}
