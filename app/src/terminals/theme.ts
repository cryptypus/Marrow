import type { ITheme } from "@xterm/xterm";

import { ayuPalette } from "../themes/ayu";

/** For the high-contrast themes; the others have Ayu's. */
const DARK: ITheme = {
  black: "#2a3037",
  red: "#f0716b",
  green: "#4ccf83",
  yellow: "#dcb256",
  blue: "#5ea4f2",
  magenta: "#c08af0",
  cyan: "#4cc4c4",
  white: "#d5dae0",
  brightBlack: "#7b8591",
  brightRed: "#ff938d",
  brightGreen: "#76e3a2",
  brightYellow: "#efcb7a",
  brightBlue: "#8abefa",
  brightMagenta: "#d4acf7",
  brightCyan: "#7bdada",
  brightWhite: "#ffffff",
};

const LIGHT: ITheme = {
  black: "#1a1f24",
  red: "#b42323",
  green: "#1d7a43",
  yellow: "#806000",
  blue: "#1d5fd0",
  magenta: "#8a3ab9",
  cyan: "#0f6f78",
  white: "#6b747d",
  brightBlack: "#56606a",
  brightRed: "#cf3a3a",
  brightGreen: "#238f4f",
  brightYellow: "#947000",
  brightBlue: "#3673e0",
  brightMagenta: "#9d50cb",
  brightCyan: "#17818b",
  brightWhite: "#3c444c",
};

/** The colours of the window's theme. */
export function terminalTheme(): ITheme {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const color = (name: string) => style.getPropertyValue(name).trim();
  const light = root.dataset["theme"]?.endsWith("light") === true;
  return {
    ...(ayuPalette()?.terminal ?? (light ? LIGHT : DARK)),
    background: color("--editor"),
    foreground: color("--text-primary"),
    cursor: color("--accent"),
    cursorAccent: color("--editor"),
    selectionBackground: color("--selection"),
    // As strong as VS Code's.
    scrollbarSliderBackground: `${color("--text-secondary")}66`,
    scrollbarSliderHoverBackground: `${color("--text-secondary")}99`,
    scrollbarSliderActiveBackground: `${color("--text-secondary")}b3`,
  };
}
