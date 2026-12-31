import { create } from "zustand";
import { useSyncExternalStore } from "react";

import type { AgentTask, AgentWork } from "../host/agents";

export const useFolded = create<Record<string, boolean>>(() => ({}));

export function taskFlow(tasks: AgentTask[]) {
  const visible = new Set(tasks.map(t => t.number));
  const rows = tasks.toSorted((a, b) => a.number - b.number).map(task => ({ task, parents: task.after.filter(n => visible.has(n)) }));
  // A task can have several parents. Draw it once, below the last one.
  const depth = new Map<number, number>();
  for (const {task, parents} of rows) {
    depth.set(task.number, parents.reduce((level, n) => Math.max(level, (depth.get(n) ?? 0) + 1), 0));
  }
  return rows.toSorted((a,b) => depth.get(a.task.number)! - depth.get(b.task.number)!);
}

export const taskKey = (t: AgentTask) => JSON.stringify(["task", t.number, t.changed, t.stage]);
export const workKey = (w: AgentWork) => JSON.stringify(["work", w.id, w.at, w.verdict]);

const changed = new EventTarget();
function subscribe(update: () => void) {
  changed.addEventListener("change", update);
  window.addEventListener("storage", update);
  return () => {
    changed.removeEventListener("change", update);
    window.removeEventListener("storage", update);
  };
}

const storageKey = (root: string) => "marrow.dismissed:" + root;
function snapshot(root: string | null) {
  try {
    return root && localStorage.getItem(storageKey(root));
  } catch {
    return null;
  }
}
function parse(value: string | null): Set<string> {
  try {
    const keys: unknown = JSON.parse(value ?? "[]");
    if (Array.isArray(keys)) return new Set(keys.filter(k => typeof k === "string"));
  } catch {
    // A damaged preference should leave all work visible.
  }
  return new Set();
}

export function useDismissed(root: string | null) {
  return parse(useSyncExternalStore(subscribe, () => snapshot(root)));
}

export function setDismissed(root: string | null, key?: string) {
  if (!root) return;
  if (key) {
    const keys = parse(snapshot(root));
    keys.add(key);
    localStorage.setItem(storageKey(root), JSON.stringify([...keys]));
  } else {
    localStorage.removeItem(storageKey(root));
  }
  changed.dispatchEvent(new Event("change"));
}
