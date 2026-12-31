/** What the viewer of each group shows and can do, for commands, the status bar and tests. */
import { useEffect, useLayoutEffect, useRef } from "react";
import { create } from "zustand";

import { useEditors } from "../stores/editors";

export interface ViewerActions {
  zoomIn?: () => void;
  zoomOut?: () => void;
  /** One pixel of the picture is one of the screen. */
  actualSize?: () => void;
  fit?: () => void;
  /** Pages of a PDF, or parts of a large file. */
  goTo?: (page: number) => void;
  find?: () => void;
}

export interface Viewer {
  /** Shown in the status bar, such as the size of a picture. */
  facts: string[];
  page?: number | undefined;
  pages?: number | undefined;
  actions: ViewerActions;
}

export const useViewers = create<Record<string, Viewer>>()(() => ({}));

export const activeViewer = (): Viewer | undefined =>
  useViewers.getState()[useEditors.getState().layout.activeGroup];

/** Tells the rest of the window about the viewer in a group, for as long as it is there. */
export function useViewer(
  group: string,
  facts: (string | undefined)[],
  actions: ViewerActions = {},
  place: { page: number; pages: number } | undefined = undefined,
) {
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  });
  const names = Object.keys(actions).join();
  const words = facts.filter((fact) => fact !== undefined).join("\n");
  const { page, pages } = place ?? {};
  useEffect(() => {
    // Through `latest`, so that a new function on every drawing is not a new viewer.
    const steady: ViewerActions = Object.fromEntries(
      names
        .split(",")
        .filter((name) => name !== "")
        .map((name) => [
          name,
          (value: number) =>
            (
              latest.current[name as keyof ViewerActions] as ((value: number) => void) | undefined
            )?.(value),
        ]),
    );
    const viewer = { facts: words === "" ? [] : words.split("\n"), page, pages, actions: steady };
    useViewers.setState({ [group]: viewer });
    return () => {
      if (useViewers.getState()[group] !== viewer) return;
      const { [group]: _gone, ...others } = useViewers.getState();
      useViewers.setState(others, true);
    };
  }, [group, names, words, page, pages]);
}
