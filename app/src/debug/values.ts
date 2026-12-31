/** Values of the paused program, asked for only when they are shown. */
import { create } from "zustand";

import { messageOf } from "../host/bridge";
import type { Scope, Variable } from "./dap";
import { currentSession, useDebug } from "./store";

export interface Watched {
  value?: string;
  type?: string;
  reference: number;
  error?: string;
}

interface Values {
  /** The session, pause and frame that all of it belongs to. */
  of: string;
  scopes: Scope[];
  /** What is inside, by the path of names that leads there, or why it cannot be read. */
  inside: Record<string, Variable[] | string>;
  watched: Record<number, Watched>;
  /** Opened by hand. Kept by name, so that it is still open after the next step. */
  open: ReadonlySet<string>;
  /** Scopes are open unless they were closed. */
  closed: ReadonlySet<string>;
}

const NOTHING = { scopes: [], inside: {}, watched: {} };
export const useValues = create<Values>()(() => ({
  ...NOTHING,
  of: "",
  open: new Set(),
  closed: new Set(),
}));

/** Between the names of a path. No name has it. */
const STEP = "\u0000";
export const scopePath = (name: string) => `scope${STEP}${name}`;
export const watchPath = (id: number) => `watch${STEP}${id}`;
export const below = (path: string, name: string) => `${path}${STEP}${name}`;

export const isScopeOpen = ({ closed }: Pick<Values, "closed">, scope: Scope) =>
  scope.expensive !== true && !closed.has(scopePath(scope.name));

/** Reads what is inside of something, and of what is open in there. */
async function read(path: string, reference: number, of: string): Promise<void> {
  const session = currentSession();
  if (!session || reference === 0) return;
  let found: Variable[] | string;
  try {
    found = await session.variables(reference);
  } catch (error) {
    found = messageOf(error);
  }
  if (useValues.getState().of !== of) return;
  useValues.setState(({ inside }) => ({ inside: { ...inside, [path]: found } }));
  if (typeof found === "string") return;
  const { open } = useValues.getState();
  await Promise.all(
    found
      .map((one) => ({ at: below(path, one.name), reference: one.variablesReference }))
      .filter(({ at }) => open.has(at))
      .map((one) => read(one.at, one.reference, of)),
  );
}

async function readWatches(of: string) {
  const session = currentSession();
  if (!session) return;
  const { watches } = useDebug.getState();
  await Promise.all(
    watches.map(async ({ id, text }) => {
      let watched: Watched;
      try {
        const { result, type, variablesReference } = await session.evaluate(text, "watch");
        watched = { value: result, reference: variablesReference, ...(type ? { type } : {}) };
      } catch (error) {
        watched = { reference: 0, error: messageOf(error) };
      }
      if (useValues.getState().of !== of) return;
      useValues.setState((state) => ({ watched: { ...state.watched, [id]: watched } }));
      if (useValues.getState().open.has(watchPath(id))) {
        await read(watchPath(id), watched.reference, of);
      }
    }),
  );
}

/** Which moment the values would be of. Empty while nothing is paused. */
export function moment(): string {
  const session = currentSession();
  if (session?.state !== "paused" || !session.frame) return "";
  return `${session.id}:${session.pause}:${session.frame.id}`;
}

/** Reads everything that is shown again, if the program is somewhere else now. */
export async function refreshValues() {
  const of = moment();
  if (of === useValues.getState().of) return;
  // The old ones stay until the new ones are there, so that a step does not flicker.
  if (of === "") {
    useValues.setState({ ...NOTHING, of });
    return;
  }
  useValues.setState({ of });
  const session = currentSession();
  if (!session?.frame) return;
  try {
    const scopes = await session.scopes(session.frame.id);
    if (useValues.getState().of !== of) return;
    useValues.setState({ scopes });
    const shown = scopes.filter((scope) => isScopeOpen(useValues.getState(), scope));
    await Promise.all([
      ...shown.map((scope) => read(scopePath(scope.name), scope.variablesReference, of)),
      readWatches(of),
    ]);
  } catch (error) {
    // It went on meanwhile, and then these are of no use.
    if (useValues.getState().of === of) useValues.setState({ ...NOTHING, of: "" });
    else console.debug(messageOf(error));
  }
}

/** After an expression was added or changed. */
export const refreshWatches = () => {
  const { of } = useValues.getState();
  return of === "" ? Promise.resolve() : readWatches(of);
};

export function toggleScope(scope: Scope) {
  const path = scopePath(scope.name);
  const { closed, inside, of } = useValues.getState();
  const next = new Set(closed);
  if (!next.delete(path)) next.add(path);
  useValues.setState({ closed: next });
  if (!next.has(path) && !(path in inside)) void read(path, scope.variablesReference, of);
}

export function toggleValue(path: string, reference: number) {
  const { open, of } = useValues.getState();
  const next = new Set(open);
  const isOpening = !next.delete(path);
  if (isOpening) next.add(path);
  useValues.setState({ open: next });
  if (isOpening) void read(path, reference, of);
}
