import { describe, expect, it } from "vitest";

import { keysLabel, parseKeys, pressOf } from "../../src/commands/keys";
import { isBrowserShortcut, navigationCommandForMouse } from "../../src/commands/shortcuts";
import { evaluate } from "../../src/commands/when";

const press = (key: string, code: string, held: Partial<KeyboardEvent> = {}) =>
  pressOf({ key, code, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...held });

describe("pressOf", () => {
  it("names the physical key of digits and signs, because Shift changes what they type", () => {
    expect(press("!", "Digit1", { ctrlKey: true, shiftKey: true })).toBe("ctrl+shift+1");
  });

  it("follows the keyboard layout for letters", () => {
    expect(press("a", "KeyQ", { ctrlKey: true })).toBe("ctrl+a");
  });

  it("uses the place of a letter where the layout types another script", () => {
    expect(press("ы", "KeyS", { ctrlKey: true })).toBe("ctrl+s");
  });

  it("says nothing for a modifier alone", () => {
    expect(press("Control", "ControlLeft", { ctrlKey: true })).toBeUndefined();
  });
});

describe("parseKeys", () => {
  it("brings modifiers into one order and knows other names for them", () => {
    expect(parseKeys("Shift+Control+P", false)).toBe("ctrl+shift+p");
    expect(parseKeys("mod+k mod+s", false)).toBe("ctrl+k ctrl+s");
    expect(parseKeys("mod+k", true)).toBe("cmd+k");
  });

  it("refuses what is no shortcut", () => {
    expect(parseKeys("banana+p", false)).toBeUndefined();
    expect(parseKeys("ctrl+", false)).toBeUndefined();
  });
});

it("shows shortcuts as each system writes them", () => {
  expect(keysLabel("ctrl+shift+p", false)).toBe("Ctrl+Shift+P");
  expect(keysLabel("shift+cmd+p", true)).toBe("⇧⌘P");
});

describe("evaluate", () => {
  const context = (name: string) => ({ editorFocus: true, view: "search" })[name] ?? false;

  it("reads `and` before `or`", () => {
    expect(evaluate("terminalFocus && editorFocus || editorFocus", context)).toBe(true);
    expect(evaluate("terminalFocus && (editorFocus || editorFocus)", context)).toBe(false);
  });

  it("compares values and turns them round", () => {
    expect(evaluate("view == 'search' && !terminalFocus", context)).toBe(true);
    expect(evaluate("view != search", context)).toBe(false);
  });

  it("throws for a condition it cannot read", () => {
    expect(() => evaluate("editorFocus &&", context)).toThrow("ends too early");
  });
});

describe("browser shortcuts and mouse navigation", () => {
  it("identifies browser shortcuts that should be suppressed in the IDE", () => {
    expect(isBrowserShortcut("ctrl+r", "r")).toBe(true);
    expect(isBrowserShortcut("ctrl+shift+r", "R")).toBe(true);
    expect(isBrowserShortcut("cmd+r", "r")).toBe(true);
    expect(isBrowserShortcut("f5", "F5")).toBe(true);
    expect(isBrowserShortcut("ctrl+p", "p")).toBe(true);
    expect(isBrowserShortcut("ctrl+f", "f")).toBe(true);
    expect(isBrowserShortcut("f7", "F7")).toBe(true);
    expect(isBrowserShortcut(undefined, "BrowserBack")).toBe(true);
    expect(isBrowserShortcut(undefined, "BrowserForward")).toBe(true);
    expect(isBrowserShortcut(undefined, "BrowserRefresh")).toBe(true);
    expect(isBrowserShortcut("ctrl+c", "c")).toBe(false);
    expect(isBrowserShortcut("ctrl+v", "v")).toBe(false);
    expect(isBrowserShortcut("ctrl+z", "z")).toBe(false);
  });

  it("maps mouse back and forward buttons to workbench navigation commands", () => {
    expect(navigationCommandForMouse(3)).toBe("workbench.action.navigateBack");
    expect(navigationCommandForMouse(4)).toBe("workbench.action.navigateForward");
    expect(navigationCommandForMouse(0)).toBeUndefined();
    expect(navigationCommandForMouse(1)).toBeUndefined();
    expect(navigationCommandForMouse(2)).toBeUndefined();
  });
});
