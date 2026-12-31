import { create } from "zustand";

import { messageOf } from "../host/bridge";

export interface NotificationAction {
  label: string;
  run: () => void;
}

export interface Notification {
  id: number;
  message: string;
  kind: "error" | "info" | "success";
  /** Text to run in a terminal, shown as code. */
  code?: string;
  actions?: NotificationAction[];
}

/** Long enough to read a few words. Errors stay until they are dismissed. */
const SUCCESS_MS = 2_500;

interface NotificationState {
  items: Notification[];
  dismiss: (id: number) => void;
}

export const useNotifications = create<NotificationState>()((set) => ({
  items: [],
  dismiss: (id) => set(({ items }) => ({ items: items.filter((item) => item.id !== id) })),
}));

let lastId = 0;

function add(
  message: string,
  kind: Notification["kind"],
  more: Pick<Notification, "code" | "actions"> = {},
): number {
  lastId += 1;
  const id = lastId;
  useNotifications.setState(({ items }) => ({
    // A repeated message replaces the earlier one.
    items: [
      ...items.filter((item) => item.message !== message),
      { id, message, kind, ...more },
    ].slice(-4),
  }));
  return id;
}

/** Shows a problem until it is dismissed. */
export function notify(message: string, actions: NotificationAction[] = []) {
  add(message, "error", { actions });
}

/** Tells the user something they may want to act on. It stays until it is dismissed. */
export function inform(message: string, more: Pick<Notification, "code" | "actions"> = {}) {
  return add(message, "info", more);
}

/** Briefly confirms something the user cannot see otherwise, such as copying. */
export function confirmDone(message: string) {
  const id = add(message, "success");
  setTimeout(() => useNotifications.getState().dismiss(id), SUCCESS_MS);
}

/** Runs an action started by the user and reports a failure instead of losing it. */
export function run(action: () => Promise<unknown>) {
  action().catch((error: unknown) => notify(messageOf(error)));
}
