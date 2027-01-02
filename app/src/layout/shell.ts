export const VIEWS = [
  "explorer",
  "search",
  "git",
  "debug",
  "testing",
  "workflows",
  "addons",
  "plugins",
  "live",
  "agents",
  "backups",
  "compilers",
] as const;
export type ViewId = (typeof VIEWS)[number];

export const PANELS = ["problems", "output", "console", "terminal", "shared"] as const;
export type PanelId = (typeof PANELS)[number];

/** Everything around the editors. */
export interface ShellLayout {
  sidebar: { visible: boolean; width: number; view: ViewId };
  panel: { visible: boolean; height: number; view: PanelId; maximized: boolean };
  /** On the right. */
  chat: { visible: boolean; width: number };
}

export const SIDEBAR_WIDTH = { min: 170, max: 900 };
export const CHAT_WIDTH = { min: 260, max: 1000 };
export const PANEL_HEIGHT = { min: 100, max: 1200 };

export const DEFAULT_SHELL: ShellLayout = {
  sidebar: { visible: true, width: 270, view: "explorer" },
  panel: { visible: false, height: 260, view: "terminal", maximized: false },
  chat: { visible: false, width: 340 },
};

export function clamp(value: number, { min, max }: { min: number; max: number }): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}
