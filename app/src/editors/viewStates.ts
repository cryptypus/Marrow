/** Where the cursor was and how far a file was scrolled, per tab. Saved with the layout. */
import type { monaco } from "./monaco";

export type ViewState = monaco.editor.ICodeEditorViewState;

const states = new Map<string, ViewState>();
const key = (group: string, id: string) => `${group} ${id}`;

export const viewStateOf = (group: string, id: string) =>
  // A file opened in another group starts where it was last seen.
  states.get(key(group, id)) ?? [...states].findLast(([name]) => name.endsWith(` ${id}`))?.[1];

export function rememberViewState(group: string, id: string, state: ViewState | null) {
  if (!state) return;
  states.delete(key(group, id));
  states.set(key(group, id), state);
}

const LIMIT = 200;

export const savedViewStates = (): Record<string, ViewState> =>
  Object.fromEntries([...states].slice(-LIMIT));

export function loadViewStates(value: unknown) {
  states.clear();
  if (typeof value !== "object" || value === null) return;
  for (const [name, state] of Object.entries(value)) {
    if (typeof state === "object" && state !== null) states.set(name, state as ViewState);
  }
}
