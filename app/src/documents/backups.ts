/** Copies of unsaved text, so that a crash loses at most the last moment of typing. */
import { host, messageOf } from "../host/bridge";
import { notify } from "../stores/notifications";
import { hash, stateFolder } from "../stores/project";
import { join } from "../utils/paths";
import type { Backup } from "./documents";

const DELAY_MS = 500;
/** Copying a very large file takes long enough to be felt, so it happens less often. */
const DELAY_PER_CHARACTER_MS = 1 / 10_000;

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const waiting = new Map<string, () => Backup | undefined>();
/** Ids with a file. One at a time per id, so that a delete never overtakes a write. */
const work = new Map<string, Promise<void>>();
const written = new Set<string>();
const failed = new Set<string>();

const folder = () => join(stateFolder(), "backups");
const fileOf = (id: string) => join(folder(), `${hash(id)}.json`);

function enqueue(id: string, action: () => Promise<void>) {
  const next = (work.get(id) ?? Promise.resolve())
    .then(action)
    .then(() => void failed.delete(id))
    .catch((error: unknown) => {
      failed.add(id);
      notify(`Unsaved text could not be backed up: ${messageOf(error)}`);
    });
  work.set(id, next);
  return next;
}

function write(id: string) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const text = waiting.get(id)?.();
  waiting.delete(id);
  if (!text) return Promise.resolve();
  const bytes = new TextEncoder().encode(JSON.stringify(text));
  written.add(id);
  return enqueue(id, () => host.write(fileOf(id), bytes, { create: true, overwrite: true }));
}

/** `text` is called when the copy is written, not now. */
export function scheduleBackup(id: string, length: number, text: () => Backup | undefined) {
  waiting.set(id, text);
  const delay = DELAY_MS + length * DELAY_PER_CHARACTER_MS;
  // Not restarted by more typing, or steady typing would never be backed up.
  if (!timers.has(id))
    timers.set(
      id,
      setTimeout(() => void write(id), delay),
    );
}

export function deleteBackup(id: string) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  waiting.delete(id);
  if (!written.delete(id)) return;
  void enqueue(id, async () => {
    await host.delete(fileOf(id), { recursive: false, toBin: false }).catch(() => undefined);
  });
}

/** Writes everything that is waiting. Resolves to whether all unsaved text is safe. */
export async function flushBackups(): Promise<boolean> {
  await Promise.all([...waiting.keys()].map(write));
  await Promise.all(work.values());
  return failed.size === 0;
}

export async function readBackups(): Promise<Backup[]> {
  const entries = await host.list(folder()).catch(() => []);
  const read = entries.map(async ([name]) => {
    try {
      const text = new TextDecoder().decode(await host.read(join(folder(), name)));
      return JSON.parse(text) as Backup;
    } catch (error) {
      notify(`A copy of unsaved text could not be read: ${messageOf(error)}`);
      return undefined;
    }
  });
  return (await Promise.all(read)).filter((backup) => backup !== undefined);
}

/** Says that a restored document already has a copy, so that saving it removes the copy. */
export function adoptBackup(id: string) {
  written.add(id);
}
