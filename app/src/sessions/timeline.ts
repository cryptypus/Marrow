import { create } from "zustand";

export const TIMELINE_KINDS = ["edit", "test", "command", "agent", "git", "system"] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

export interface TimelineEvent {
  id: number;
  timestamp: number;
  kind: TimelineKind;
  title: string;
  detail?: string | undefined;
  path?: string | undefined;
  author?: string | undefined;
}

export interface TimelineStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface TimelineState {
  events: TimelineEvent[];
  retentionMax: number;
}

interface PersistedTimeline {
  schemaVersion: 1;
  retentionMax: number;
  events: TimelineEvent[];
}

const DEFAULT_RETENTION = 500;
const MIN_RETENTION = 10;
const MAX_RETENTION = 5000;
const STORAGE_PREFIX = "marrow.timeline:";

let nextEventId = 1;
let currentKey: string | undefined;
let activeStorage: TimelineStorage | undefined;

export const useTimeline = create<TimelineState>()(() => ({
  events: [],
  retentionMax: DEFAULT_RETENTION,
}));

const clampRetention = (value: number): number =>
  Math.max(MIN_RETENTION, Math.min(MAX_RETENTION, Math.round(value)));

const isTimelineKind = (value: unknown): value is TimelineKind =>
  typeof value === "string" && (TIMELINE_KINDS as readonly string[]).includes(value);

const isOptionalString = (value: unknown): value is string | undefined =>
  value === undefined || typeof value === "string";

function isTimelineEvent(value: unknown): value is TimelineEvent {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate["id"] === "number" &&
    Number.isFinite(candidate["id"]) &&
    typeof candidate["timestamp"] === "number" &&
    Number.isFinite(candidate["timestamp"]) &&
    isTimelineKind(candidate["kind"]) &&
    typeof candidate["title"] === "string" &&
    isOptionalString(candidate["detail"]) &&
    isOptionalString(candidate["path"]) &&
    isOptionalString(candidate["author"])
  );
}

function defaultStorage(): TimelineStorage | undefined {
  try {
    return typeof globalThis.localStorage === "undefined" ? undefined : globalThis.localStorage;
  } catch {
    // Storage may be unavailable in restricted webviews or tests.
    return undefined;
  }
}

function storageKeyFor(root: string | null): string {
  return STORAGE_PREFIX + (root ?? "__global__");
}

/** Validates and normalizes serialized timeline JSON; falls back cleanly if damaged. */
export function parseTimeline(
  raw: string | null,
  fallbackMax: number = DEFAULT_RETENTION,
): TimelineState {
  if (!raw) return { events: [], retentionMax: fallbackMax };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return { events: [], retentionMax: fallbackMax };
    }
    const data = parsed as Record<string, unknown>;
    const rawMax = data["retentionMax"];
    const retentionMax =
      typeof rawMax === "number" && Number.isFinite(rawMax) ? clampRetention(rawMax) : fallbackMax;
    const rawEvents = data["events"];
    if (!Array.isArray(rawEvents)) {
      return { events: [], retentionMax };
    }
    const valid = rawEvents.filter(isTimelineEvent);
    const events = valid.length > retentionMax ? valid.slice(valid.length - retentionMax) : valid;
    return { events, retentionMax };
  } catch {
    // A damaged cache must never block startup or lose future events.
    return { events: [], retentionMax: fallbackMax };
  }
}

/** Formats timeline state for persistence or JSON export. */
export function serializeTimeline(events: TimelineEvent[], retentionMax: number): string {
  const payload: PersistedTimeline = {
    schemaVersion: 1,
    retentionMax: clampRetention(retentionMax),
    events,
  };
  return JSON.stringify(payload, null, 2);
}

function saveTimeline(): void {
  if (currentKey === undefined || !activeStorage) return;
  const { events, retentionMax } = useTimeline.getState();
  try {
    activeStorage.setItem(currentKey, serializeTimeline(events, retentionMax));
  } catch {
    // Quota or restricted storage must never interrupt editing or commands.
  }
}

/** Loads persisted timeline events for the active project root. */
export function loadTimeline(root: string | null, storage?: TimelineStorage): void {
  currentKey = storageKeyFor(root);
  activeStorage = storage ?? defaultStorage();
  let raw: string | null = null;
  try {
    raw = activeStorage?.getItem(currentKey) ?? null;
  } catch {
    // Storage access may fail in restricted environments; start empty.
    raw = null;
  }
  const restored = parseTimeline(raw);
  const maxId = restored.events.reduce((max, ev) => Math.max(max, ev.id), 0);
  nextEventId = maxId + 1;
  useTimeline.setState(restored);
}

/** Detaches persistence (used by unit tests to reset module state). */
export function detachTimelineStorage(): void {
  currentKey = undefined;
  activeStorage = undefined;
  nextEventId = 1;
  useTimeline.setState({ events: [], retentionMax: DEFAULT_RETENTION });
}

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
  saveTimeline();
  return entry;
}

export function setTimelineRetention(max: number): void {
  const clamped = clampRetention(max);
  useTimeline.setState((state) => ({
    retentionMax: clamped,
    events:
      state.events.length > clamped ? state.events.slice(state.events.length - clamped) : state.events,
  }));
  saveTimeline();
}

export function clearTimeline(): void {
  useTimeline.setState({ events: [] });
  saveTimeline();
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
