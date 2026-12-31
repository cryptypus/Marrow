import { describe, expect, it } from "vitest";

import {
  activeTab,
  allTabs,
  closeTabs,
  type EditorInput,
  type EditorLayout,
  groupOf,
  groupOrder,
  moveTab,
  openEditor,
  singleGroup,
  splitGroup,
  togglePin,
} from "../../src/layout/editors";
import { parseLayout, VERSION } from "../../src/layout/saved";
import { DEFAULT_SHELL } from "../../src/layout/shell";

const file = (name: string): EditorInput => ({ type: "file", path: `/work/${name}` });
const names = (layout: EditorLayout, group = layout.activeGroup) =>
  groupOf(layout, group).tabs.map(({ input }) => ("path" in input ? input.path.slice(6) : ""));

describe("tabs", () => {
  it("replaces a tab that was only looked at", () => {
    let layout = openEditor(singleGroup(), file("a"), { preview: true });
    layout = openEditor(layout, file("b"), { preview: true });
    expect(names(layout)).toEqual(["b"]);
    layout = openEditor(layout, file("b"));
    layout = openEditor(layout, file("c"), { preview: true });
    expect(names(layout)).toEqual(["b", "c"]);
  });

  it("shows the neighbour after closing the shown one", () => {
    const layout = [file("a"), file("b"), file("c")].reduce(
      (current, input) => openEditor(current, input),
      singleGroup(),
    );
    const id = activeTab(layout)?.id;
    const next = closeTabs(layout, layout.activeGroup, (tab) => tab.id === id);
    expect(names(next)).toEqual(["a", "b"]);
    expect(activeTab(next)?.input).toEqual(file("b"));
  });

  it("keeps pinned tabs in front", () => {
    let layout = singleGroup(file("a"), file("b"), file("c"));
    const last = groupOf(layout, layout.activeGroup).tabs[2]?.id ?? "";
    layout = togglePin(layout, layout.activeGroup, last);
    expect(names(layout)).toEqual(["c", "a", "b"]);
  });
});

describe("groups", () => {
  it("goes away with its last tab", () => {
    const one = singleGroup(file("a"));
    const two = splitGroup(one, one.activeGroup, "right", file("b"));
    expect(groupOrder(two.root)).toHaveLength(2);
    const [first = "", second = ""] = groupOrder(two.root);
    const tab = groupOf(two, second).tabs[0]?.id ?? "";
    const back = moveTab(two, second, tab, first, 0);
    expect(groupOrder(back.root)).toEqual([first]);
    expect(names(back)).toEqual(["b", "a"]);
    expect(allTabs(back)).toHaveLength(2);
  });
});

describe("saved layouts", () => {
  const editors = splitGroup(singleGroup(file("a")), "1", "bottom", file("b"));

  it("come back as they were", () => {
    const saved = JSON.parse(JSON.stringify({ version: VERSION, editors, shell: DEFAULT_SHELL }));
    expect(parseLayout(saved)).toEqual({ editors, shell: DEFAULT_SHELL });
  });

  it("are left out as a whole if any part is wrong", () => {
    const broken = { ...editors, activeGroup: "9" };
    expect(
      parseLayout({ version: VERSION, editors: broken, shell: DEFAULT_SHELL }),
    ).toBeUndefined();
    expect(parseLayout({ version: 999, editors, shell: DEFAULT_SHELL })).toBeUndefined();
    expect(parseLayout("nonsense")).toBeUndefined();
  });
});
