import { describe, expect, it } from "vitest";

import {
  addSubTerminalToLayout,
  addTerminalTab,
  buildTerminalTree,
  moveTerminalIntoView,
  removeTerminalFromLayout,
  reparentTerminal,
  separateTerminalFromView,
  splitIntoTab,
  type TerminalInfo,
  type TerminalLayoutState,
} from "../../src/terminals/tree";

const info = (id: number, name = `shell-${id}`, parentId?: number): TerminalInfo => ({
  id,
  name,
  title: "",
  ended: undefined,
  ...(parentId !== undefined ? { parentId } : {}),
});

const empty = (): TerminalLayoutState => ({
  all: {},
  tabs: [],
  active: undefined,
  pane: undefined,
});

describe("terminal layout and tree", () => {
  it("splits into 2 and 3 terminals in the same view with equal sizes", () => {
    let state = addTerminalTab(empty(), info(1, "PowerShell"));
    state = splitIntoTab(state, info(2, "PowerShell", 1));
    state = splitIntoTab(state, info(3, "PowerShell", 2));

    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]?.panes).toEqual([1, 2, 3]);
    expect(state.tabs[0]?.sizes).toEqual([1 / 3, 1 / 3, 1 / 3]);
    expect(state.pane).toBe(3);

    const rows = buildTerminalTree(state, new Set());
    expect(rows.map(({ id, depth, kind }) => ({ id, depth, kind }))).toEqual([
      { id: 1, depth: 0, kind: "split-head" },
      { id: 2, depth: 1, kind: "split-child" },
      { id: 3, depth: 1, kind: "split-child" },
    ]);
  });

  it("drags separate terminals into one view (2 and 3 side-by-side) and separates them", () => {
    let state = addTerminalTab(empty(), info(1));
    state = addTerminalTab(state, info(2));
    state = addTerminalTab(state, info(3));
    expect(state.tabs).toHaveLength(3);

    // Drag terminal 2 to the right of tab 1, then terminal 3 to the left of tab 1
    state = moveTerminalIntoView(state, 2, 1, "right");
    state = moveTerminalIntoView(state, 3, 1, "left");

    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]?.panes).toEqual([3, 1, 2]);
    expect(state.active).toBe(1);
    expect(state.pane).toBe(3);

    // Separate terminal 1 back into its own tab
    state = separateTerminalFromView(state, 1);
    expect(state.tabs).toHaveLength(2);
    expect(state.tabs[0]?.panes).toEqual([3, 2]);
    expect(state.tabs[1]?.panes).toEqual([1]);
    expect(state.active).toBe(1);
  });

  it("nests sub-terminals in the tree and collapses/expands them cleanly", () => {
    let state = addTerminalTab(empty(), info(1, "root"));
    state = addSubTerminalToLayout(state, info(2, "sub-a"), 1, false);
    state = addSubTerminalToLayout(state, info(3, "sub-b"), 2, false);

    const expanded = buildTerminalTree(state, new Set());
    expect(expanded.map(({ id, depth, kind }) => ({ id, depth, kind }))).toEqual([
      { id: 1, depth: 0, kind: "single" },
      { id: 2, depth: 1, kind: "sub" },
      { id: 3, depth: 2, kind: "sub" },
    ]);

    const collapsed = buildTerminalTree(state, new Set([1]));
    expect(collapsed.map(({ id }) => id)).toEqual([1]);

    // Removing middle parent reparents grandchild to root
    const afterRemove = removeTerminalFromLayout(state, 2);
    expect(afterRemove.all[3]?.parentId).toBe(1);
  });

  it("prevents cyclic reparenting", () => {
    let state = addTerminalTab(empty(), info(1));
    state = addSubTerminalToLayout(state, info(2), 1, false);
    const unchanged = reparentTerminal(state, 1, 2);
    expect(unchanged.all[1]?.parentId).toBeUndefined();
  });
});
