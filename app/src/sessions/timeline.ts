import { create } from "zustand";

export type TimelineKind = "edit" | "test" | "command" | "agent" | "git" | "system";

export interface TimelineEvent {
  id: number;
  timestamp: number;
  kind: TimelineKind;
  title: string;
  detail?: string | undefined;
  path?: string | undefined;
  author?: string | undefined;
}

interface TimelineState {
  events: TimelineEvent[];
  retentionMax: number;
}

let nextEventId = 1;

export const useTimeline = create<TimelineState>()(() => ({
  events: [],
  retentionMax: 500,
}));

export function recordTimelineEvent(
  event: Omit<TimelineEvent, "id" | "timestamp"> & { timestamp?: number },
): TimelineEvent {
  const entry: TimelineEvent = {
    ...event,
    id: nextEventId++,
    timestamp: event.timestamp ?? Date.now(),
  };
  useTimeline.setState((state) => {
    const next = [...state.events, entry];
    const trimmed =
      next.length > state.retentionMax ? next.slice(next.length - state.retentionMax) : next;
    return { events: trimmed };
  });
  return entry;
}

export function setTimelineRetention(max: number): void {
  const clamped = Math.max(10, Math.min(5000, Math.round(max)));
  useTimeline.setState((state) => ({
    retentionMax: clamped,
    events:
      state.events.length > clamped ? state.events.slice(state.events.length - clamped) : state.events,
  }));
}

export function clearTimeline(): void {
  useTimeline.setState({ events: [] });
}

export function searchTimeline(
  events: TimelineEvent[],
  query: string,
  kind?: TimelineKind,
): TimelineEvent[] {
  const needle = query.trim().toLowerCase();
  return events
    .filter((ev) => {
      if (kind && ev.kind !== kind) return false;
      if (!needle) return true;
      return (
        ev.title.toLowerCase().includes(needle) ||
        (ev.detail?.toLowerCase().includes(needle) ?? false) ||
        (ev.path?.toLowerCase().includes(needle) ?? false) ||
        (ev.author?.toLowerCase().includes(needle) ?? false) ||
        ev.kind.toLowerCase().includes(needle)
      );
    })
    .slice()
    .reverse();
}
