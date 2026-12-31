/**
 * Ayu's colours of code and of the terminal, from https://github.com/ayu-theme/ayu-colors 9.1.0.
 * The colours of the window come from there too and are in theme.css.
 *
 * MIT License. Copyright (c) Konstantin Pschera <me@kons.ch> (kons.ch)
 */
export interface Palette {
  syntax: Record<
    | "tag"
    | "func"
    | "entity"
    | "string"
    | "regexp"
    | "markup"
    | "keyword"
    | "special"
    | "comment"
    | "constant"
    | "operator",
    string
  >;
  terminal: Record<Shade | `bright${Capitalize<Shade>}`, string>;
  find: { active: string; others: string };
}

type Shade = "black" | "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "white";

export const AYU: Record<"dark" | "mirage" | "light", Palette> = {
  dark: {
    syntax: {
      tag: "#39bae6",
      func: "#ffb454",
      entity: "#59c2ff",
      string: "#aad94c",
      regexp: "#95e6cb",
      markup: "#f07178",
      keyword: "#ff8f40",
      special: "#e6c08a",
      comment: "#5a6673",
      constant: "#d2a6ff",
      operator: "#f29668",
    },
    terminal: {
      black: "#0a0000",
      white: "#ffffff",
      brightBlack: "#0a0000",
      brightWhite: "#ffffff",
      red: "#e6495a",
      green: "#97c142",
      yellow: "#e89d37",
      blue: "#17acf2",
      magenta: "#c385fe",
      cyan: "#84ceb5",
      brightRed: "#f07178",
      brightGreen: "#aad94c",
      brightYellow: "#ffb454",
      brightBlue: "#59c2ff",
      brightMagenta: "#d2a6ff",
      brightCyan: "#95e6cb",
    },
    find: { active: "#4c4126", others: "#4c412680" },
  },
  mirage: {
    syntax: {
      tag: "#5ccfe6",
      func: "#ffcd66",
      entity: "#73d0ff",
      string: "#d5ff80",
      regexp: "#95e6cb",
      markup: "#f28779",
      keyword: "#ffa659",
      special: "#d9be98",
      comment: "#6e7c8f",
      constant: "#dfbfff",
      operator: "#f29e74",
    },
    terminal: {
      black: "#0a0000",
      brightBlack: "#0a0000",
      red: "#f06b5c",
      green: "#bfe76d",
      yellow: "#e6b752",
      blue: "#3bbbf4",
      magenta: "#d09ffd",
      cyan: "#84ceb5",
      white: "#d2d6dc",
      brightRed: "#f39184",
      brightGreen: "#d5ff80",
      brightYellow: "#ffcd66",
      brightBlue: "#73d0ff",
      brightMagenta: "#dfbfff",
      brightCyan: "#95e6cb",
      brightWhite: "#e3e6ea",
    },
    find: { active: "#736950", others: "#73695066" },
  },
  light: {
    syntax: {
      tag: "#55b4d4",
      func: "#eba400",
      entity: "#22a4e6",
      string: "#86b300",
      regexp: "#4cbf99",
      markup: "#f07171",
      keyword: "#fa8532",
      special: "#e59645",
      comment: "#adaeb1",
      constant: "#a37acc",
      operator: "#f2a191",
    },
    terminal: {
      black: "#86878c",
      red: "#f07171",
      green: "#86b300",
      yellow: "#eba400",
      blue: "#22a4e6",
      magenta: "#a37acc",
      cyan: "#4cbf99",
      white: "#adaeb1",
      brightBlack: "#939498",
      brightRed: "#f07171",
      brightGreen: "#86b300",
      brightYellow: "#eba400",
      brightBlue: "#22a4e6",
      brightMagenta: "#a37acc",
      brightCyan: "#4cbf99",
      brightWhite: "#c5c5c8",
    },
    find: { active: "#ffe294", others: "#ffe29480" },
  },
};

/** The palette of the window's theme, or nothing in high contrast. */
export function ayuPalette(): Palette | undefined {
  const theme = document.documentElement.dataset["theme"] ?? "dark";
  return theme in AYU ? AYU[theme as keyof typeof AYU] : undefined;
}

/** Monaco's names for the parts of code, both its own and those of language servers. */
export function codeRules({ syntax }: Palette): { token: string; foreground: string }[] {
  const parts: [string, string][] = [
    ["comment", syntax.comment],
    ["string", syntax.string],
    ["string.escape", syntax.regexp],
    ["regexp", syntax.regexp],
    ["number", syntax.constant],
    ["constant", syntax.constant],
    ["enumMember", syntax.constant],
    ["keyword", syntax.keyword],
    ["operator", syntax.operator],
    ["delimiter", syntax.operator],
    ["type", syntax.entity],
    ["class", syntax.entity],
    ["struct", syntax.entity],
    ["enum", syntax.entity],
    ["interface", syntax.entity],
    ["namespace", syntax.entity],
    ["function", syntax.func],
    ["method", syntax.func],
    ["macro", syntax.func],
    ["predefined", syntax.func],
    ["annotation", syntax.special],
    ["decorator", syntax.special],
    ["metatag", syntax.special],
    ["parameter", syntax.constant],
    ["property", syntax.markup],
    ["tag", syntax.tag],
    ["attribute.name", syntax.func],
    ["attribute.value", syntax.string],
    ["string.key.json", syntax.tag],
    ["string.value.json", syntax.string],
  ];
  return parts.map(([token, color]) => ({ token, foreground: color.slice(1) }));
}
