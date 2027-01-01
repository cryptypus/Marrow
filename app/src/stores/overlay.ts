import { create } from "zustand";

import type { Icon } from "../utils/fileIcons";

export interface PickItem {
  label: string;
  detail?: string;
  /** Shown at the right, such as a shortcut. */
  hint?: string;
  icon?: Icon;
  run: () => void;
}

export interface Choice {
  id: string;
  label: string;
  primary?: boolean;
}

export type Overlay =
  /** Files, or commands after `>`, lines after `:` and symbols after `@`. */
  | { kind: "palette"; text: string }
  | { kind: "pick"; placeholder: string; items: PickItem[]; done: () => void }
  | {
      kind: "plugin";
      title: string;
      text: string;
      buttons: string[];
      done: (index: number | undefined) => void;
    }
  | {
      kind: "text";
      title: string;
      value: string;
      /** Not shown while it is typed. */
      secret?: boolean;
      description?: string;
      placeholder?: string;
      action: string;
      /** Says what is wrong with the text, if anything. */
      check?: (text: string) => string | undefined;
      done: (text: string | undefined) => void;
    }
  | {
      kind: "ask";
      title: string;
      message: string;
      choices: Choice[];
      done: (choice: string | undefined) => void;
    };

interface OverlayState {
  overlay: Overlay | undefined;
  show: (overlay: Overlay) => void;
  /** Closes what is shown. Whoever asked gets `undefined`. */
  close: () => void;
}

export const useOverlay = create<OverlayState>()((set, get) => {
  const dismiss = () => {
    const { overlay } = get();
    set({ overlay: undefined });
    if (overlay?.kind === "text" || overlay?.kind === "ask" || overlay?.kind === "plugin")
      overlay.done(undefined);
    else if (overlay?.kind === "pick") overlay.done();
  };
  return {
    overlay: undefined,
    show: (overlay) => {
      dismiss();
      set({ overlay });
    },
    close: dismiss,
  };
});

const finish =
  <T>(resolve: (value: T) => void) =>
  (value: T) => {
    useOverlay.setState({ overlay: undefined });
    resolve(value);
  };

/** Asks the user to choose. `undefined` means they cancelled. */
export function ask<I extends string>(
  title: string,
  message: string,
  choices: (Choice & { id: I })[],
): Promise<I | undefined> {
  return new Promise((resolve) => {
    const done = finish(resolve) as (choice: string | undefined) => void;
    useOverlay.getState().show({ kind: "ask", title, message, choices, done });
  });
}

type TextOptions = Omit<Extract<Overlay, { kind: "text" }>, "kind" | "done">;

/** Asks for a line of text. */
export function askText(options: TextOptions): Promise<string | undefined> {
  return new Promise((resolve) => {
    useOverlay.getState().show({ kind: "text", ...options, done: finish(resolve) });
  });
}

export function showPluginPanel(
  title: string,
  text: string,
  buttons: string[],
): Promise<number | undefined> {
  return new Promise((resolve) => {
    useOverlay.getState().show({ kind: "plugin", title, text, buttons, done: finish(resolve) });
  });
}

/** Shows a list to pick from. The chosen item runs. */
export function pick(placeholder: string, items: PickItem[]) {
  useOverlay.getState().show({ kind: "pick", placeholder, items, done: () => undefined });
}
