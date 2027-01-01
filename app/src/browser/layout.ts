/** Side-by-side layout helpers for built-in browser tabs. */
import {
  activate,
  type EditorInput,
  type EditorLayout,
  groupOf,
  groupOrder,
  openEditor,
  splitGroup,
} from "../layout/editors";
import { normalizeBrowserUrl } from "./url";
import type { BrowserViewport } from "./viewport";

export type BrowserInput = Extract<EditorInput, { type: "browser" }>;

export function hasOpenBrowser(layout: EditorLayout): boolean {
  return Object.values(layout.groups).some(({ tabs }) =>
    tabs.some(({ input }) => input.type === "browser"),
  );
}

function nextBrowserId(layout: EditorLayout): number {
  let highest = 0;
  for (const group of Object.values(layout.groups)) {
    for (const tab of group.tabs) {
      if (tab.input.type === "browser" && tab.input.id > highest) highest = tab.input.id;
    }
  }
  return highest + 1;
}

function findBrowserTab(layout: EditorLayout): { group: string; id: string } | undefined {
  for (const group of groupOrder(layout.root)) {
    const tab = groupOf(layout, group).tabs.find(({ input }) => input.type === "browser");
    if (tab) return { group, id: tab.id };
  }
  return undefined;
}

/** Updates the address stored on one browser tab, keeping its tab identity. */
export function setBrowserUrl(
  layout: EditorLayout,
  group: string,
  id: string,
  url: string,
): EditorLayout {
  return updateBrowserTab(layout, group, id, (input) =>
    input.url === url ? input : { ...input, url },
  );
}

export function setBrowserViewport(
  layout: EditorLayout,
  group: string,
  id: string,
  viewport: BrowserViewport,
): EditorLayout {
  return updateBrowserTab(layout, group, id, (input) =>
    (input.viewport ?? "desktop") === viewport ? input : { ...input, viewport },
  );
}

function updateBrowserTab(
  layout: EditorLayout,
  group: string,
  id: string,
  update: (input: BrowserInput) => BrowserInput,
): EditorLayout {
  const current = layout.groups[group];
  if (!current) return layout;
  const index = current.tabs.findIndex((tab) => tab.id === id);
  const tab = current.tabs[index];
  if (tab?.input.type !== "browser") return layout;
  const input = update(tab.input);
  if (input === tab.input) return layout;
  return {
    ...layout,
    groups: {
      ...layout.groups,
      [group]: { ...current, tabs: current.tabs.with(index, { ...tab, input }) },
    },
  };
}

/** Opens a browser tab in the group to the right, or splits right if the active group has tabs. */
function placeToSide(layout: EditorLayout, input: BrowserInput): EditorLayout {
  const active = groupOf(layout, layout.activeGroup);
  if (active.tabs.length === 0) return openEditor(layout, input);
  const order = groupOrder(layout.root);
  const nextGroup = order[order.indexOf(layout.activeGroup) + 1];
  if (nextGroup) return openEditor(layout, input, { group: nextGroup });
  return splitGroup(layout, layout.activeGroup, "right", input);
}

/**
 * Shows the side browser. If one is open already, focuses it (and navigates if an address is
 * given); otherwise opens one beside the active editor.
 */
export function openBrowserToSide(layout: EditorLayout, rawUrl?: string): EditorLayout {
  const url = rawUrl ? (normalizeBrowserUrl(rawUrl) ?? "") : undefined;
  const existing = findBrowserTab(layout);
  if (existing) {
    const updated =
      url !== undefined ? setBrowserUrl(layout, existing.group, existing.id, url) : layout;
    return activate(updated, existing.group, existing.id);
  }
  const input: BrowserInput = {
    type: "browser",
    id: nextBrowserId(layout),
    url: url ?? "",
  };
  return placeToSide(layout, input);
}

/** Opens an additional browser tab beside the active editor, or in the current browser group. */
export function openNewBrowser(layout: EditorLayout, rawUrl?: string): EditorLayout {
  const url = rawUrl ? (normalizeBrowserUrl(rawUrl) ?? "") : "";
  const input: BrowserInput = {
    type: "browser",
    id: nextBrowserId(layout),
    url,
  };
  const existing = findBrowserTab(layout);
  if (existing) return openEditor(layout, input, { group: existing.group });
  return placeToSide(layout, input);
}
