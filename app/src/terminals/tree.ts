/**
 * Pure data and rules for terminal tabs, side-by-side split views, nested sub-terminals,
 * drag-into-view rearrangement, and tree-list projection.
 */

/** A terminal of someone else, in the live project it is shared in. */
export interface RemoteTerminalInfo {
  project: string;
  id: string;
  owner: number;
}

export interface TerminalInfo {
  id: number;
  name: string;
  /** What the program in it calls itself. */
  title: string;
  /** Set when the shell has ended by itself and its last words are still shown. */
  ended: string | undefined;
  /** Shell path so splitting or creating a sub-terminal keeps the same shell. */
  shellPath?: string;
  /** Working directory the terminal started in. */
  cwd?: string;
  /** Optional parent terminal id when created as a sub-terminal. */
  parentId?: number | undefined;
  /** What everyone in the live project calls it, while it is shared. */
  shared?: string | undefined;
  /** It is someone else's, and only shown here. */
  remote?: RemoteTerminalInfo;
}

export interface TerminalTab {
  id: number;
  /** Side-by-side panes visible together in this view (1, 2, 3, ...). */
  panes: number[];
  /** Relative flex weights summing to 1. */
  sizes: number[];
}

export interface TerminalLayoutState {
  all: Record<number, TerminalInfo>;
  tabs: TerminalTab[];
  active: number | undefined;
  /** The pane with the focus, or the last that had it. */
  pane: number | undefined;
}

export interface TerminalTreeRow {
  id: number;
  tabId: number;
  depth: number;
  kind: "single" | "split-head" | "split-child" | "sub";
  isLast: boolean;
  hasChildren: boolean;
  collapsed: boolean;
  inActiveView: boolean;
  paneCount: number;
}

function equalSizes(count: number): number[] {
  return count <= 0 ? [] : Array.from({ length: count }, () => 1 / count);
}

export function tabContaining(tabs: TerminalTab[], paneId: number): TerminalTab | undefined {
  return tabs.find(({ panes }) => panes.includes(paneId));
}

export function addTerminalTab(
  state: TerminalLayoutState,
  info: TerminalInfo,
): TerminalLayoutState {
  return {
    all: { ...state.all, [info.id]: info },
    tabs: [...state.tabs, { id: info.id, panes: [info.id], sizes: [1] }],
    active: info.id,
    pane: info.id,
  };
}

/** Inserts `info` side-by-side inside the target terminal's tab (or the active tab). */
export function splitIntoTab(
  state: TerminalLayoutState,
  info: TerminalInfo,
  targetPaneId?: number,
): TerminalLayoutState {
  const focusTarget = targetPaneId ?? state.pane;
  const tab =
    (focusTarget !== undefined ? tabContaining(state.tabs, focusTarget) : undefined) ??
    state.tabs.find(({ id }) => id === state.active);
  if (!tab) return addTerminalTab(state, info);

  const atIndex = focusTarget !== undefined ? tab.panes.indexOf(focusTarget) : -1;
  const insertAt = atIndex >= 0 ? atIndex + 1 : tab.panes.length;
  const panes = tab.panes.toSpliced(insertAt, 0, info.id);
  const sizes = equalSizes(panes.length);
  return {
    all: { ...state.all, [info.id]: info },
    tabs: state.tabs.map((one) => (one.id === tab.id ? { ...one, panes, sizes } : one)),
    active: tab.id,
    pane: info.id,
  };
}

/**
 * Adds a sub-terminal under `parentId`. When `intoView` is true, it is also shown side-by-side
 * in the parent's current tab; otherwise it gets its own tab while staying nested in the tree.
 */
export function addSubTerminalToLayout(
  state: TerminalLayoutState,
  info: TerminalInfo,
  parentId: number,
  intoView: boolean,
): TerminalLayoutState {
  const child: TerminalInfo = { ...info, parentId };
  if (intoView) return splitIntoTab(state, child, parentId);
  return addTerminalTab(state, child);
}

/**
 * Moves an existing terminal into `targetTabId` so 2, 3, or more terminals appear side-by-side
 * at the same time. Supports dropping on the left, right, or at an explicit pane index.
 */
export function moveTerminalIntoView(
  state: TerminalLayoutState,
  terminalId: number,
  targetTabId: number,
  position: "left" | "right" | number = "right",
): TerminalLayoutState {
  if (!state.all[terminalId]) return state;
  const targetTab = state.tabs.find(({ id }) => id === targetTabId);
  if (!targetTab) return state;

  // Reordering within the same tab
  if (targetTab.panes.includes(terminalId)) {
    const without = targetTab.panes.filter((id) => id !== terminalId);
    const insertAt =
      position === "left"
        ? 0
        : position === "right"
          ? without.length
          : Math.max(0, Math.min(without.length, position));
    const panes = without.toSpliced(insertAt, 0, terminalId);
    const sizes = equalSizes(panes.length);
    return {
      ...state,
      tabs: state.tabs.map((tab) => (tab.id === targetTabId ? { ...tab, panes, sizes } : tab)),
      active: targetTabId,
      pane: terminalId,
    };
  }

  // Moving from another tab into targetTab
  const nextTabs: TerminalTab[] = [];
  for (const tab of state.tabs) {
    if (tab.id === targetTabId) {
      const insertAt =
        position === "left"
          ? 0
          : position === "right"
            ? tab.panes.length
            : Math.max(0, Math.min(tab.panes.length, position));
      const panes = tab.panes.toSpliced(insertAt, 0, terminalId);
      nextTabs.push({ ...tab, panes, sizes: equalSizes(panes.length) });
    } else if (tab.panes.includes(terminalId)) {
      const panes = tab.panes.filter((id) => id !== terminalId);
      if (panes.length > 0) {
        nextTabs.push({ ...tab, panes, sizes: equalSizes(panes.length) });
      }
    } else {
      nextTabs.push(tab);
    }
  }
  return {
    ...state,
    tabs: nextTabs,
    active: targetTabId,
    pane: terminalId,
  };
}

/** Splits a terminal out of a multi-pane view into its own standalone tab. */
export function separateTerminalFromView(
  state: TerminalLayoutState,
  terminalId: number,
): TerminalLayoutState {
  const source = tabContaining(state.tabs, terminalId);
  if (!source || source.panes.length <= 1) return state;
  const remaining = source.panes.filter((id) => id !== terminalId);
  const nextTabs = state.tabs.map((tab) =>
    tab.id === source.id ? { ...tab, panes: remaining, sizes: equalSizes(remaining.length) } : tab,
  );
  nextTabs.push({ id: terminalId, panes: [terminalId], sizes: [1] });
  return {
    ...state,
    tabs: nextTabs,
    active: terminalId,
    pane: terminalId,
  };
}

/** Checks whether `candidateParent` is a descendant of `nodeId` (which would form a cycle). */
export function isDescendant(
  all: Record<number, TerminalInfo>,
  nodeId: number,
  candidateParent: number,
): boolean {
  let cursor: number | undefined = candidateParent;
  const visited = new Set<number>();
  while (cursor !== undefined) {
    if (cursor === nodeId) return true;
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    cursor = all[cursor]?.parentId;
  }
  return false;
}

/** Reparents a terminal as a sub-terminal of `parentId` (or top-level if `undefined`). */
export function reparentTerminal(
  state: TerminalLayoutState,
  terminalId: number,
  parentId: number | undefined,
): TerminalLayoutState {
  const info = state.all[terminalId];
  if (!info) return state;
  if (parentId !== undefined) {
    if (!state.all[parentId] || isDescendant(state.all, terminalId, parentId)) return state;
  }
  return {
    ...state,
    all: { ...state.all, [terminalId]: { ...info, parentId } },
  };
}

/** Removes a terminal from layout and reparents any of its sub-terminals to its parent. */
export function removeTerminalFromLayout(
  state: TerminalLayoutState,
  id: number,
): TerminalLayoutState {
  const gone = state.all[id];
  if (!gone) return state;
  const fallbackParent = gone.parentId;
  const all: Record<number, TerminalInfo> = {};
  for (const [key, item] of Object.entries(state.all)) {
    const num = Number(key);
    if (num === id) continue;
    all[num] = item.parentId === id ? { ...item, parentId: fallbackParent } : item;
  }

  const index = state.tabs.findIndex(({ panes }) => panes.includes(id));
  const tabs = state.tabs.flatMap((tab) => {
    const at = tab.panes.indexOf(id);
    if (at < 0) return [tab];
    const panes = tab.panes.toSpliced(at, 1);
    return panes.length === 0 ? [] : [{ ...tab, panes, sizes: equalSizes(panes.length) }];
  });
  const still = tabs.find((tab) => tab.id === state.active);
  const next = still ?? tabs[Math.min(index, tabs.length - 1)];
  const pane = state.pane === id ? next?.panes.at(-1) : state.pane;
  return { all, tabs, active: next?.id, pane };
}

/**
 * Projects tabs, side-by-side split panes, and nested sub-terminals into an ordered flat list of
 * tree rows for rendering the VS Code–style terminal tree view.
 */
export function buildTerminalTree(
  state: TerminalLayoutState,
  collapsed: ReadonlySet<number>,
): TerminalTreeRow[] {
  const activeTab = state.tabs.find(({ id }) => id === state.active);
  const activePanes = new Set(activeTab?.panes ?? []);

  const tabByPane = new Map<number, TerminalTab>();
  for (const tab of state.tabs) {
    for (const paneId of tab.panes) tabByPane.set(paneId, tab);
  }

  // Group explicit sub-terminals by their parentId (only when parent exists and is not already
  // represented as a sibling split in the same tab).
  const subChildren = new Map<number, number[]>();
  const isSubNode = new Set<number>();
  for (const info of Object.values(state.all)) {
    const parentId = info.parentId;
    if (parentId === undefined || !state.all[parentId]) continue;
    const parentTab = tabByPane.get(parentId);
    const ownTab = tabByPane.get(info.id);
    // If the child lives in a different tab from its parent, render it strictly under its parent
    // in the tree; if it is split inside the same tab, render it as a split child inside that tab.
    if (parentTab && ownTab && parentTab.id !== ownTab.id) {
      subChildren.set(parentId, [...(subChildren.get(parentId) ?? []), info.id]);
      isSubNode.add(info.id);
    }
  }

  const rows: TerminalTreeRow[] = [];
  const emitted = new Set<number>();
  const hidden = new Set<number>();

  const hideDescendants = (nodeId: number) => {
    const tab = tabByPane.get(nodeId);
    if (tab && tab.panes[0] === nodeId) {
      for (const paneId of tab.panes.slice(1)) {
        if (!hidden.has(paneId)) {
          hidden.add(paneId);
          hideDescendants(paneId);
        }
      }
    }
    for (const kid of subChildren.get(nodeId) ?? []) {
      if (!hidden.has(kid)) {
        hidden.add(kid);
        hideDescendants(kid);
      }
    }
  };

  const emitSubTree = (nodeId: number, depth: number, isLast: boolean) => {
    if (emitted.has(nodeId)) return;
    const tab = tabByPane.get(nodeId);
    if (!tab) return;
    emitted.add(nodeId);
    const kids = (subChildren.get(nodeId) ?? []).filter((kid) => !emitted.has(kid));
    const extraPanes = tab.panes.filter((paneId) => paneId !== nodeId && !emitted.has(paneId));
    const isCollapsed = collapsed.has(nodeId);
    rows.push({
      id: nodeId,
      tabId: tab.id,
      depth,
      kind: "sub",
      isLast,
      hasChildren: kids.length > 0 || extraPanes.length > 0,
      collapsed: isCollapsed,
      inActiveView: activePanes.has(nodeId),
      paneCount: tab.panes.length,
    });
    if (isCollapsed) {
      hideDescendants(nodeId);
      return;
    }
    for (let i = 0; i < extraPanes.length; i += 1) {
      const paneId = extraPanes[i];
      if (paneId === undefined) continue;
      emitted.add(paneId);
      const paneKids = (subChildren.get(paneId) ?? []).filter((kid) => !emitted.has(kid));
      const paneCollapsed = collapsed.has(paneId);
      rows.push({
        id: paneId,
        tabId: tab.id,
        depth: depth + 1,
        kind: "split-child",
        isLast: i === extraPanes.length - 1 && kids.length === 0,
        hasChildren: paneKids.length > 0,
        collapsed: paneCollapsed,
        inActiveView: activePanes.has(paneId),
        paneCount: tab.panes.length,
      });
      if (paneCollapsed) {
        hideDescendants(paneId);
      } else {
        paneKids.forEach((kid, idx) => emitSubTree(kid, depth + 2, idx === paneKids.length - 1));
      }
    }
    kids.forEach((kid, idx) => emitSubTree(kid, depth + 1, idx === kids.length - 1));
  };

  for (const tab of state.tabs) {
    const [head, ...rest] = tab.panes;
    if (head === undefined || emitted.has(head) || hidden.has(head) || isSubNode.has(head))
      continue;
    emitted.add(head);
    const headSubs = (subChildren.get(head) ?? []).filter((kid) => !emitted.has(kid));
    const isSplit = rest.length > 0;
    const isCollapsed = collapsed.has(head);
    rows.push({
      id: head,
      tabId: tab.id,
      depth: 0,
      kind: isSplit ? "split-head" : "single",
      isLast: !isSplit && headSubs.length === 0,
      hasChildren: isSplit || headSubs.length > 0,
      collapsed: isCollapsed,
      inActiveView: activePanes.has(head),
      paneCount: tab.panes.length,
    });
    if (isCollapsed) {
      hideDescendants(head);
      continue;
    }
    rest.forEach((paneId, index) => {
      if (emitted.has(paneId)) return;
      emitted.add(paneId);
      const paneSubs = (subChildren.get(paneId) ?? []).filter((kid) => !emitted.has(kid));
      const paneCollapsed = collapsed.has(paneId);
      rows.push({
        id: paneId,
        tabId: tab.id,
        depth: 1,
        kind: "split-child",
        isLast: index === rest.length - 1 && headSubs.length === 0,
        hasChildren: paneSubs.length > 0,
        collapsed: paneCollapsed,
        inActiveView: activePanes.has(paneId),
        paneCount: tab.panes.length,
      });
      if (paneCollapsed) {
        hideDescendants(paneId);
      } else {
        paneSubs.forEach((kid, idx) => emitSubTree(kid, 2, idx === paneSubs.length - 1));
      }
    });
    headSubs.forEach((kid, idx) => emitSubTree(kid, 1, idx === headSubs.length - 1));
  }

  // Fallback for any terminal whose parent chain was broken (never re-emit collapsed descendants)
  for (const tab of state.tabs) {
    for (const paneId of tab.panes) {
      if (!emitted.has(paneId) && !hidden.has(paneId)) {
        emitted.add(paneId);
        rows.push({
          id: paneId,
          tabId: tab.id,
          depth: 0,
          kind: "single",
          isLast: true,
          hasChildren: false,
          collapsed: false,
          inActiveView: activePanes.has(paneId),
          paneCount: tab.panes.length,
        });
      }
    }
  }

  return rows;
}

export interface SavedTerminalPane {
  key: number;
  shell?: string | undefined;
  name?: string | undefined;
  cwd?: string | undefined;
  parentKey?: number | undefined;
}

export interface SavedTerminalTab {
  panes: number[];
  sizes: number[];
}

export interface SavedTerminalLayout {
  tabs: SavedTerminalTab[];
  activeTab: number;
  activePane: number | undefined;
  entries: SavedTerminalPane[];
}

function normalizeSizes(raw: unknown, count: number): number[] {
  if (count <= 0) return [];
  if (
    !Array.isArray(raw) ||
    raw.length !== count ||
    !raw.every((n) => typeof n === "number" && Number.isFinite(n) && n > 0)
  ) {
    return equalSizes(count);
  }
  const sum = (raw as number[]).reduce((total, n) => total + n, 0);
  return sum > 0 ? (raw as number[]).map((n) => n / sum) : equalSizes(count);
}

/** Captures restorable local shell tabs, split panes, sizes, and parent links. */
export function serializeTerminalLayout(
  state: TerminalLayoutState,
): SavedTerminalLayout | undefined {
  const restorable = new Set<number>();
  for (const [rawId, info] of Object.entries(state.all)) {
    const id = Number(rawId);
    // Skip remote terminals and non-shell terminals (such as debug adapters).
    if (info.remote === undefined && info.shellPath !== undefined) restorable.add(id);
  }
  const tabs: SavedTerminalTab[] = [];
  const used = new Set<number>();
  let activeTab = 0;

  for (const tab of state.tabs) {
    const indices: number[] = [];
    tab.panes.forEach((id, index) => {
      if (restorable.has(id) && !used.has(id)) {
        indices.push(index);
        used.add(id);
      }
    });
    if (indices.length === 0) continue;
    if (tab.id === state.active) activeTab = tabs.length;
    const panes = indices.map((i) => tab.panes[i]!);
    const sizes = normalizeSizes(
      indices.map((i) => tab.sizes[i] ?? 0),
      panes.length,
    );
    tabs.push({ panes, sizes });
  }

  if (tabs.length === 0) return undefined;

  const entries: SavedTerminalPane[] = [];
  for (const id of used) {
    const info = state.all[id];
    if (!info) continue;
    entries.push({
      key: id,
      ...(info.shellPath !== undefined ? { shell: info.shellPath } : {}),
      ...(info.name !== "" ? { name: info.name } : {}),
      ...(info.cwd !== undefined ? { cwd: info.cwd } : {}),
      ...(info.parentId !== undefined && used.has(info.parentId) && info.parentId !== id
        ? { parentKey: info.parentId }
        : {}),
    });
  }

  const activePane =
    state.pane !== undefined && used.has(state.pane) ? state.pane : tabs[activeTab]?.panes[0];
  return { tabs, activeTab, activePane, entries };
}

function breaksParentCycles(entries: SavedTerminalPane[]): SavedTerminalPane[] {
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  return entries.map((entry) => {
    let cursor = entry.parentKey;
    const seen = new Set<number>([entry.key]);
    while (cursor !== undefined) {
      if (!byKey.has(cursor) || seen.has(cursor)) {
        return { ...entry, parentKey: undefined };
      }
      seen.add(cursor);
      cursor = byKey.get(cursor)?.parentKey;
    }
    return entry;
  });
}

/** Validates persisted terminal layout JSON; returns undefined when missing or invalid. */
export function parseSavedTerminalLayout(value: unknown): SavedTerminalLayout | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw["entries"]) || !Array.isArray(raw["tabs"])) return undefined;

  const entries: SavedTerminalPane[] = [];
  const known = new Set<number>();
  for (const item of raw["entries"]) {
    if (typeof item !== "object" || item === null) continue;
    const obj = item as Record<string, unknown>;
    const key = obj["key"];
    if (typeof key !== "number" || !Number.isInteger(key) || known.has(key)) continue;
    const shell = typeof obj["shell"] === "string" && obj["shell"] !== "" ? obj["shell"] : undefined;
    const name = typeof obj["name"] === "string" && obj["name"] !== "" ? obj["name"] : undefined;
    const cwd = typeof obj["cwd"] === "string" && obj["cwd"] !== "" ? obj["cwd"] : undefined;
    const parentKey =
      typeof obj["parentKey"] === "number" && Number.isInteger(obj["parentKey"])
        ? obj["parentKey"]
        : undefined;
    known.add(key);
    entries.push({
      key,
      ...(shell !== undefined ? { shell } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
      ...(parentKey !== undefined ? { parentKey } : {}),
    });
  }

  const tabs: SavedTerminalTab[] = [];
  const used = new Set<number>();
  for (const item of raw["tabs"]) {
    if (typeof item !== "object" || item === null) continue;
    const obj = item as Record<string, unknown>;
    if (!Array.isArray(obj["panes"])) continue;
    const panes: number[] = [];
    const rawSizes = Array.isArray(obj["sizes"]) ? obj["sizes"] : [];
    const pickedSizes: unknown[] = [];
    obj["panes"].forEach((paneKey, index) => {
      if (
        typeof paneKey === "number" &&
        Number.isInteger(paneKey) &&
        known.has(paneKey) &&
        !used.has(paneKey)
      ) {
        used.add(paneKey);
        panes.push(paneKey);
        pickedSizes.push(rawSizes[index]);
      }
    });
    if (panes.length === 0) continue;
    tabs.push({ panes, sizes: normalizeSizes(pickedSizes, panes.length) });
  }

  if (tabs.length === 0) return undefined;

  const filteredEntries = breaksParentCycles(entries.filter((entry) => used.has(entry.key)));
  const rawActiveTab = raw["activeTab"];
  const activeTab =
    typeof rawActiveTab === "number" && Number.isInteger(rawActiveTab)
      ? Math.max(0, Math.min(tabs.length - 1, rawActiveTab))
      : 0;
  const rawActivePane = raw["activePane"];
  const activePane =
    typeof rawActivePane === "number" && Number.isInteger(rawActivePane) && used.has(rawActivePane)
      ? rawActivePane
      : tabs[activeTab]?.panes[0];

  return { tabs, activeTab, activePane, entries: filteredEntries };
}
