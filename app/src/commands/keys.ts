/** Names of key presses, written as in VS Code: `ctrl+shift+p`, and `ctrl+k ctrl+s` for two. */

const BY_CODE: Record<string, string> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  Backquote: "`",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Equal: "=",
  Minus: "-",
  Period: ".",
  Quote: "'",
  Semicolon: ";",
  Slash: "/",
  Tab: "tab",
  Enter: "enter",
  Escape: "escape",
  Space: "space",
  Backspace: "backspace",
  Delete: "delete",
  Insert: "insert",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  NumpadAdd: "numpad_add",
  NumpadSubtract: "numpad_subtract",
  NumpadMultiply: "numpad_multiply",
  NumpadDivide: "numpad_divide",
  NumpadDecimal: "numpad_decimal",
  NumpadEnter: "enter",
};

const MODIFIERS = ["ctrl", "shift", "alt", "cmd"] as const;
const SAME: Record<string, string> = {
  meta: "cmd",
  win: "cmd",
  super: "cmd",
  control: "ctrl",
  option: "alt",
  esc: "escape",
  return: "enter",
  uparrow: "up",
  downarrow: "down",
  leftarrow: "left",
  rightarrow: "right",
};

type KeyPress = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

/** `undefined` for lone modifiers and keys without a name. */
export function pressOf(event: KeyPress): string | undefined {
  const key = keyName(event);
  if (!key) return undefined;
  const held = [event.ctrlKey, event.shiftKey, event.altKey, event.metaKey];
  return [...MODIFIERS.filter((_, index) => held[index]), key].join("+");
}

function keyName({ key, code }: KeyPress): string | undefined {
  // Letters follow the keyboard layout. Everything else uses the physical key, because
  // Shift changes what a digit or symbol key types.
  if (/^[a-z]$/i.test(key)) return key.toLowerCase();
  if (/^F\d+$/.test(key)) return key.toLowerCase();
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return `numpad${code.slice(6)}`;
  if (code !== "") return BY_CODE[code];
  // On-screen keyboards, remapping tools and remote sessions send no physical key.
  if (key in BY_CODE) return BY_CODE[key];
  return /^[!-~]$/.test(key) ? key : undefined;
}

/** Brings a written shortcut into the form of `pressOf`. `undefined` if it makes no sense. */
export function parseKeys(text: string, mac: boolean): string | undefined {
  const presses = text.trim().toLowerCase().split(/\s+/);
  const parsed = presses.map((press) => {
    // The key itself can be `+`, which is typed with `=`.
    const parts = press.split("+").map((part) => (part === "mod" ? (mac ? "cmd" : "ctrl") : part));
    const names = parts.map((part) => SAME[part] ?? part);
    const key = names.pop();
    if (!key || !names.every((name) => (MODIFIERS as readonly string[]).includes(name))) return "";
    return [...MODIFIERS.filter((name) => names.includes(name)), key].join("+");
  });
  return parsed.includes("") ? undefined : parsed.join(" ");
}

const MAC_SIGNS: Record<string, string> = {
  ctrl: "⌃",
  shift: "⇧",
  alt: "⌥",
  cmd: "⌘",
  enter: "↩",
  backspace: "⌫",
  delete: "⌦",
  escape: "⎋",
  tab: "⇥",
};
const NAMES: Record<string, string> = {
  pageup: "PageUp",
  pagedown: "PageDown",
  cmd: "Win",
  left: "Left",
  right: "Right",
};
const MAC_ORDER = ["ctrl", "alt", "shift", "cmd"];

/** As menus show it: `Ctrl+Shift+P`, or `⇧⌘P` on macOS. */
export function keysLabel(keys: string, mac: boolean): string {
  return keys
    .split(" ")
    .map((press) => {
      const parts = press.split("+");
      const key = parts.pop() ?? "";
      const name = (part: string) =>
        (mac ? MAC_SIGNS[part] : undefined) ??
        NAMES[part] ??
        part.charAt(0).toUpperCase() + part.slice(1);
      if (mac) {
        return (
          MAC_ORDER.filter((part) => parts.includes(part))
            .map(name)
            .join("") + name(key)
        );
      }
      return [...parts, key].map(name).join("+");
    })
    .join(" ");
}
