import { describe, expect, it } from "vitest";

import {
  hasOpenBrowser,
  openBrowserToSide,
  openNewBrowser,
  setBrowserUrl,
  setBrowserViewport,
} from "../../src/browser/layout";
import { browserTitle, normalizeBrowserUrl } from "../../src/browser/url";
import {
  activeTab,
  type EditorInput,
  editorId,
  editorTitle,
  groupOf,
  groupOrder,
  singleGroup,
  splitGroup,
} from "../../src/layout/editors";
import { parseLayout, VERSION } from "../../src/layout/saved";
import { DEFAULT_SHELL } from "../../src/layout/shell";

const file = (name: string): EditorInput => ({ type: "file", path: `/work/${name}` });

describe("browser URL normalisation", () => {
  it("normalises local and web addresses", () => {
    expect(normalizeBrowserUrl(":5193")).toBe("http://localhost:5193/");
    expect(normalizeBrowserUrl(":5193/app?a=1")).toBe("http://localhost:5193/app?a=1");
    expect(normalizeBrowserUrl("localhost:5193")).toBe("http://localhost:5193/");
    expect(normalizeBrowserUrl("127.0.0.1:5219/tests/look/chat.html?board")).toBe(
      "http://127.0.0.1:5219/tests/look/chat.html?board",
    );
    expect(normalizeBrowserUrl("example.com")).toBe("https://example.com/");
    expect(normalizeBrowserUrl("https://docs.rs/tauri")).toBe("https://docs.rs/tauri");
    expect(normalizeBrowserUrl("  http://localhost:3000/test  ")).toBe(
      "http://localhost:3000/test",
    );
  });

  it("rejects empty, malformed and non-http(s) addresses", () => {
    expect(normalizeBrowserUrl("")).toBeUndefined();
    expect(normalizeBrowserUrl("   ")).toBeUndefined();
    expect(normalizeBrowserUrl("hello world")).toBeUndefined();
    expect(normalizeBrowserUrl("localhost")).toBe("http://localhost/");
    expect(normalizeBrowserUrl("notahost")).toBeUndefined();
    expect(normalizeBrowserUrl("javascript:alert(1)")).toBeUndefined();
    expect(normalizeBrowserUrl("file:///C:/Windows/win.ini")).toBeUndefined();
    expect(normalizeBrowserUrl("data:text/html,<h1>x</h1>")).toBeUndefined();
    expect(normalizeBrowserUrl("tauri://localhost")).toBeUndefined();
    expect(normalizeBrowserUrl("ipc://localhost")).toBeUndefined();
    expect(normalizeBrowserUrl("http://tauri.localhost/")).toBeUndefined();
    expect(normalizeBrowserUrl("http://asset.localhost/etc/passwd")).toBeUndefined();
    expect(normalizeBrowserUrl("http://ipc.localhost/")).toBeUndefined();
    expect(normalizeBrowserUrl("https://user:pass@example.com/")).toBeUndefined();
    expect(normalizeBrowserUrl("http:80")).toBeUndefined();
    expect(normalizeBrowserUrl("https:443")).toBeUndefined();
  });

  it("formats short tab titles", () => {
    expect(browserTitle("")).toBe("Browser");
    expect(browserTitle("http://localhost:5193/app")).toBe("localhost:5193");
    expect(browserTitle("https://example.com/docs")).toBe("example.com");
    expect(editorTitle({ type: "browser", id: 1, url: "http://127.0.0.1:5219/" })).toBe(
      "127.0.0.1:5219",
    );
  });
});

describe("side browser placement", () => {
  it("opens in the empty group when no file is open", () => {
    const layout = openBrowserToSide(singleGroup(), "localhost:5193");
    expect(groupOrder(layout.root)).toHaveLength(1);
    expect(activeTab(layout)?.input).toEqual({
      type: "browser",
      id: 1,
      url: "http://localhost:5193/",
    });
    expect(hasOpenBrowser(layout)).toBe(true);
  });

  it("splits to the right when an editor is open", () => {
    const layout = openBrowserToSide(singleGroup(file("main.ts")), "localhost:5193");
    const groups = groupOrder(layout.root);
    expect(groups).toHaveLength(2);
    expect(layout.activeGroup).toBe(groups[1]);
    expect(activeTab(layout)?.input).toEqual({
      type: "browser",
      id: 1,
      url: "http://localhost:5193/",
    });
  });

  it("reuses an existing group to the right instead of making a third column", () => {
    const two = splitGroup(singleGroup(file("a.ts")), "1", "right", file("b.ts"));
    const leftFirst = { ...two, activeGroup: "1" };
    const next = openBrowserToSide(leftFirst, "example.com");
    const groups = groupOrder(next.root);
    expect(groups).toHaveLength(2);
    expect(next.activeGroup).toBe(groups[1]);
    expect(activeTab(next)?.input).toEqual({
      type: "browser",
      id: 1,
      url: "https://example.com/",
    });
  });

  it("focuses and navigates an already open browser tab", () => {
    let layout = openBrowserToSide(singleGroup(file("a.ts")), "localhost:5193");
    const [left = ""] = groupOrder(layout.root);
    layout = { ...layout, activeGroup: left };
    layout = openBrowserToSide(layout, "localhost:3000");
    expect(groupOrder(layout.root)).toHaveLength(2);
    expect(activeTab(layout)?.input).toEqual({
      type: "browser",
      id: 1,
      url: "http://localhost:3000/",
    });
  });

  it("opens an additional browser tab in the browser group", () => {
    let layout = openBrowserToSide(singleGroup(file("a.ts")), "localhost:5193");
    layout = openNewBrowser(layout, "example.com");
    const [, right = ""] = groupOrder(layout.root);
    expect(groupOf(layout, right).tabs.map((tab) => tab.id)).toEqual(["browser:1", "browser:2"]);
  });

  it("updates a browser tab URL in place", () => {
    const layout = openBrowserToSide(singleGroup(), "localhost:5193");
    const tab = activeTab(layout)!;
    const next = setBrowserUrl(layout, layout.activeGroup, editorId(tab.input), "https://example.com/");
    expect(activeTab(next)?.id).toBe("browser:1");
    expect(activeTab(next)?.input).toEqual({
      type: "browser",
      id: 1,
      url: "https://example.com/",
    });
  });
});

describe("saved layouts with browser tabs", () => {
  it("remembers a tab's viewport through navigation and a layout reload", () => {
    const initial = openBrowserToSide(singleGroup(), "localhost:3000");
    const { activeGroup } = initial;
    const phone = setBrowserViewport(initial, activeGroup, "browser:1", "phone");
    const editors = setBrowserUrl(phone, activeGroup, "browser:1", "http://localhost:3000/about");
    const saved = JSON.parse(JSON.stringify({ version: VERSION, editors, shell: DEFAULT_SHELL }));

    expect(activeTab(parseLayout(saved)!.editors)?.input).toMatchObject({
      url: "http://localhost:3000/about",
      viewport: "phone",
    });
    expect(activeTab(openNewBrowser(editors))?.input).not.toHaveProperty("viewport");
  });

  it("restores valid browser tabs and rejects unsafe addresses", () => {
    const editors = openBrowserToSide(singleGroup(file("a.ts")), "http://localhost:5193/");
    const saved = JSON.parse(JSON.stringify({ version: VERSION, editors, shell: DEFAULT_SHELL }));
    expect(parseLayout(saved)).toEqual({ editors, shell: DEFAULT_SHELL });

    const unsafe = JSON.parse(JSON.stringify({ version: VERSION, editors, shell: DEFAULT_SHELL }));
    unsafe.editors.groups["2"].tabs[0].input.url = "javascript:alert(1)";
    expect(parseLayout(unsafe)).toBeUndefined();
  });
});
